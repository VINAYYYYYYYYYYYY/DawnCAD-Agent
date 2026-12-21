//! Exact `ConstructionScript` compiler.
//!
//! This is a port of `src/dawn_cad_agent/studio/design/compile_ocp.py`. The
//! semantics are pinned by `docs/construction-semantics.md`:
//!
//! * `XY` maps `(u, v)` to `(u, v, 0)` with normal `+Z`;
//! * `XZ` maps `(u, v)` to `(u, 0, v)` with normal `-Y`;
//! * `YZ` maps `(u, v)` to `(0, u, v)` with normal `+X`;
//! * an extrusion follows the plane normal, or the opposite direction when
//!   `reversed` is set;
//! * a pocket always cuts along the canonical normal, independent of whether
//!   the preceding extrusion was reversed;
//! * a circle `revolve` is deliberately lowered to an extrusion whose length is
//!   the supplied length or the circle diameter;
//! * a rectangle or polygon `revolve` on `XY` or `YZ` turns about the
//!   component's Y axis; on `XZ` it turns about the component's Z axis (the
//!   sketch's own vertical axis), so an upright turned part is sketched on
//!   `XZ` with `x` as the radius and `y` as the height;
//! * a `pocket` sketched on the plane of the sketch that made the solid cuts
//!   along that plane's normal; a pocket sketched on another plane is a cross
//!   hole and cuts straight through the whole solid in both directions.
//!
//! Everything outside the v1 subset is refused before any geometry is built.
//! A step is never skipped and an invalid shape is never healed into a
//! different accepted result.

#![allow(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

use dawn_cad_contracts::{
    AnalysisScript, AssemblyStep, ComponentScript, ComponentStep, ConstructionScript, EditStep,
};

use crate::error::{CompileError, KernelError};
use crate::native::ffi::{self, FfiError};
use crate::native::measure;
use crate::native::shape::Shape;

use crate::{
    DEFAULT_COMPILE_TIMEOUT_SECONDS, SUPPORTED_ASSEMBLY_OPS, SUPPORTED_COMPONENT_OPS,
    THROUGH_ALL_MARGIN_MM, UNSUPPORTED_PREFIX,
};

const ZERO_MM: f64 = 1e-9;
const ZERO_VOLUME_MM3: f64 = 1e-9;

/// Optional inputs whose only v1 behaviour is an explicit refusal, plus the
/// wall-clock budget. These exist so a caller can prove `analysis`, `edits` and
/// `fillets` are refused rather than silently dropped.
#[derive(Clone, Copy)]
pub struct CompileOptions<'a> {
    /// An analysis script; any step is refused by name.
    pub analysis: Option<&'a AnalysisScript>,
    /// Tool edits; the first edit is refused by name.
    pub edits: &'a [EditStep],
    /// Requested fillets; any non-empty map is refused as `fillet`.
    pub fillets: Option<&'a BTreeMap<String, f64>>,
    /// Wall-clock compile budget in seconds.
    pub timeout_seconds: f64,
    /// Optional cooperative cancellation hook wired into OCCT's `UserBreak()`.
    pub cancel: Option<&'a dyn crate::CancelCheck>,
}

impl std::fmt::Debug for CompileOptions<'_> {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("CompileOptions")
            .field("analysis", &self.analysis)
            .field("edits", &self.edits)
            .field("fillets", &self.fillets)
            .field("timeout_seconds", &self.timeout_seconds)
            .field("cancel", &self.cancel.is_some())
            .finish()
    }
}

impl Default for CompileOptions<'_> {
    fn default() -> Self {
        Self {
            analysis: None,
            edits: &[],
            fillets: None,
            timeout_seconds: DEFAULT_COMPILE_TIMEOUT_SECONDS,
            cancel: None,
        }
    }
}

/// One component's local and placed exact shape.
#[derive(Debug)]
pub struct CompiledComponent {
    /// The component name from the script.
    pub name: String,
    /// The shape in component-local coordinates.
    pub local_shape: Shape,
    /// The same shape translated by the `place` step (or the local shape when
    /// the placement is zero).
    pub placed_shape: Shape,
    /// The placement translation in millimetres.
    pub placement_mm: [f64; 3],
}

/// The components and the single placed-or-fused assembly shape.
#[derive(Debug)]
pub struct CompilationResult {
    /// Components in script order.
    pub components: Vec<CompiledComponent>,
    /// The shape a caller measures or exports.
    pub assembly_shape: Shape,
    /// The named fused result, when the assembly contains a fuse.
    pub fused_parts: Vec<(String, Shape)>,
    /// Whether at least one `fuse` step participated.
    pub fused: bool,
    /// Non-fatal, honest warnings (a pocket that removed no material).
    pub warnings: Vec<String>,
}

impl CompilationResult {
    /// Return the assembly shape (the shape a caller measures or exports).
    pub fn shape(&self) -> &Shape {
        &self.assembly_shape
    }

    /// Return a compiled component by name.
    pub fn component(&self, name: &str) -> Option<&CompiledComponent> {
        self.components
            .iter()
            .find(|component| component.name == name)
    }
}

/// Compile `script` with the default five-second budget.
pub fn compile_script(script: &ConstructionScript) -> Result<CompilationResult, CompileError> {
    compile_script_with_options(script, &CompileOptions::default())
}

/// Compile `script` with explicit optional refusals and a wall-clock budget.
pub fn compile_script_with_options(
    script: &ConstructionScript,
    options: &CompileOptions<'_>,
) -> Result<CompilationResult, CompileError> {
    if !options.timeout_seconds.is_finite() || options.timeout_seconds < 0.0 {
        return Err(CompileError::invariant(
            "the compile budget must be a non-negative finite number",
        ));
    }
    ffi::with_cancel_check(options.cancel, || compile_script_inner(script, options))
}

fn compile_script_inner(
    script: &ConstructionScript,
    options: &CompileOptions<'_>,
) -> Result<CompilationResult, CompileError> {
    let started = Instant::now();
    check_budget(started, options.timeout_seconds, options.cancel)?;
    refuse_unsupported(script, options)?;

    let placements = placements(script.assembly())?;
    let mut compiled = Vec::with_capacity(script.components().len());
    let mut warnings = Vec::new();
    for component in script.components() {
        check_budget(started, options.timeout_seconds, options.cancel)?;
        let (local_shape, component_warnings) =
            build_component(component, started, options.timeout_seconds, options.cancel)?;
        require_publishable(&local_shape, &format!("component '{}'", component.name()))?;
        let (placement, rotation) = placements
            .get(component.name())
            .copied()
            .unwrap_or(((0.0, 0.0, 0.0), [0.0; 3]));
        let placed_shape = if is_zero_translation(placement) && rotation == [0.0; 3] {
            local_shape
                .try_clone_shape()
                .map_err(|error| CompileError::kernel(error.class_name()))?
        } else {
            let placed = if rotation == [0.0; 3] {
                translated(&local_shape, placement)?
            } else {
                placed_rotated(&local_shape, placement, rotation)?
            };
            require_publishable(&placed, &format!("placed component '{}'", component.name()))?;
            placed
        };
        compiled.push(CompiledComponent {
            name: component.name().to_owned(),
            local_shape,
            placed_shape,
            placement_mm: [placement.0, placement.1, placement.2],
        });
        warnings.extend(component_warnings);
    }

    check_budget(started, options.timeout_seconds, options.cancel)?;
    let (assembly_shape, fused_part) = assemble(script, &compiled)?;
    let fused = fused_part.is_some();
    let groups: Vec<_> = script
        .assembly()
        .iter()
        .filter(|step| step.op() == "fuse")
        .collect();
    let fused_parts = if groups.len() <= 1 {
        fused_part.into_iter().collect()
    } else {
        let mut parts = Vec::new();
        for group in groups {
            let components: Vec<_> = compiled
                .iter()
                .filter(|component| group.components().contains(&component.name))
                .collect();
            let Some(first) = components.first() else {
                return Err(CompileError::invariant("a fuse step named no components"));
            };
            let mut shape = first
                .placed_shape
                .try_clone_shape()
                .map_err(|error| CompileError::kernel(error.class_name()))?;
            for component in components.iter().skip(1) {
                check_budget(started, options.timeout_seconds, options.cancel)?;
                shape = fuse(&shape, &component.placed_shape, "assembly")?;
            }
            parts.push((
                components
                    .iter()
                    .map(|component| component.name.as_str())
                    .collect::<Vec<_>>()
                    .join(" + "),
                shape,
            ));
        }
        parts
    };
    require_publishable(&assembly_shape, "assembly")?;
    check_budget(started, options.timeout_seconds, options.cancel)?;

    Ok(CompilationResult {
        components: compiled,
        assembly_shape,
        fused_parts,
        fused,
        warnings,
    })
}

/// Validate
/// [`dawn_cad_contracts::load_construction_json_str`] and compile the result.
pub fn compile_json_str(
    text: &str,
    options: &CompileOptions<'_>,
) -> Result<CompilationResult, CompileError> {
    let script = dawn_cad_contracts::load_construction_json_str(text)
        .map_err(|error| CompileError::contract(error.message()))?;
    compile_script_with_options(&script, options)
}

/// Validate construction JSON bytes and compile the result.
pub fn compile_json_bytes(
    bytes: &[u8],
    options: &CompileOptions<'_>,
) -> Result<CompilationResult, CompileError> {
    let script = dawn_cad_contracts::load_construction_json_bytes(bytes)
        .map_err(|error| CompileError::contract(error.message()))?;
    compile_script_with_options(&script, options)
}

// --------------------------------------------------------------------- operations

/// Intersect two exact shapes and return the common volume.
#[allow(dead_code)]
pub fn boolean_common(left: &Shape, right: &Shape, label: &str) -> Result<Shape, CompileError> {
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: both shapes are live; the out-pointers are valid.
    let status = unsafe {
        ffi::dawn_cad_boolean_common(left.as_ptr(), right.as_ptr(), &mut raw, &mut error)
    };
    match status {
        ffi::OK => owned_shape(raw, status, &error),
        ffi::NOT_DONE => Err(CompileError::invariant(format!(
            "the geometry kernel could not compute the common of {label}"
        ))),
        ffi::NULL_RESULT => Err(CompileError::invariant(format!(
            "the geometry kernel produced an empty common for {label}"
        ))),
        status => Err(status_error(status, &error)),
    }
}

/// Kernel volume shared by two solids; an empty compound measures zero.
pub fn common_volume(left: &Shape, right: &Shape) -> Result<f64, CompileError> {
    let common = boolean_common(left, right, "the selected designs")?;
    let volume = measure::volume(&common).map_err(wrap_kernel)?;
    if !volume.is_finite() || volume < 0.0 {
        return Err(CompileError::invariant(
            "the common volume is not finite and nonnegative",
        ));
    }
    Ok(volume)
}

/// Shortest distance between two shapes; caller must account for containment or overlap.
pub fn shape_distance(left: &Shape, right: &Shape) -> Result<f64, CompileError> {
    let mut value = 0.0;
    let mut error = FfiError::default();
    // SAFETY: both shapes are live and the output pointers remain valid for the call.
    let status = unsafe {
        ffi::dawn_cad_shape_distance(left.as_ptr(), right.as_ptr(), &mut value, &mut error)
    };
    if status != ffi::OK || !value.is_finite() || value < 0.0 {
        return Err(CompileError::invariant(
            "the geometry kernel could not determine a minimum distance",
        ));
    }
    Ok(value)
}

/// Round every edge of `shape` with the same radius.
pub fn fillet_all_edges(shape: &Shape, radius: f64, label: &str) -> Result<Shape, CompileError> {
    if !radius.is_finite() || radius <= 0.0 {
        return Err(CompileError::invariant(
            "the fillet radius must be a positive finite number",
        ));
    }
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: shape is live; the radius is finite; the out-pointers are valid.
    let status =
        unsafe { ffi::dawn_cad_fillet_all_edges(shape.as_ptr(), radius, &mut raw, &mut error) };
    match status {
        ffi::OK => owned_shape(raw, status, &error),
        ffi::NOT_DONE => Err(CompileError::invariant(format!(
            "the geometry kernel could not fillet {label}"
        ))),
        ffi::NULL_RESULT => Err(CompileError::invariant(format!(
            "the geometry kernel produced an empty fillet for {label}"
        ))),
        status => Err(status_error(status, &error)),
    }
}

/// Bevel every edge of `shape` with the same symmetric distance.
pub fn chamfer_all_edges(shape: &Shape, distance: f64, label: &str) -> Result<Shape, CompileError> {
    if !distance.is_finite() || distance <= 0.0 {
        return Err(CompileError::invariant(
            "the chamfer distance must be a positive finite number",
        ));
    }
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: shape is live; the distance is finite; the out-pointers are valid.
    let status =
        unsafe { ffi::dawn_cad_chamfer_all_edges(shape.as_ptr(), distance, &mut raw, &mut error) };
    match status {
        ffi::OK => owned_shape(raw, status, &error),
        ffi::NOT_DONE => Err(CompileError::invariant(format!(
            "the geometry kernel could not chamfer {label}"
        ))),
        ffi::NULL_RESULT => Err(CompileError::invariant(format!(
            "the geometry kernel produced an empty chamfer for {label}"
        ))),
        status => Err(status_error(status, &error)),
    }
}

/// Report every pair of placed components whose exact common volume is positive.
#[allow(dead_code)]
pub fn detect_assembly_clashes(placed: &[(String, Shape)]) -> Result<Vec<String>, CompileError> {
    let mut clashes = Vec::new();
    for i in 0..placed.len() {
        for j in (i + 1)..placed.len() {
            let label = format!("components '{}' and '{}'", placed[i].0, placed[j].0);
            let common = boolean_common(&placed[i].1, &placed[j].1, &label)?;
            let volume = measure::volume(&common).map_err(wrap_kernel)?;
            if volume > ZERO_VOLUME_MM3 {
                clashes.push(format!(
                    "assembly clash: components '{}' and '{}' intersect (overlap volume {:.3} mm^3)",
                    placed[i].0, placed[j].0, volume
                ));
            }
        }
    }
    Ok(clashes)
}

/// A through-all cut depth for `shape` on `plane`.
#[allow(dead_code)]
pub fn cut_depth_for(shape: &Shape, plane: &str) -> Result<f64, CompileError> {
    let normal = plane_normal(plane)?;
    let Some(bounds) = measure::optimal_box(shape).map_err(wrap_kernel)? else {
        return Err(CompileError::invariant(
            "the pocket cannot measure the current solid",
        ));
    };
    let minimum = bounds.min_mm;
    let maximum = bounds.max_mm;
    let extents = [
        (maximum[0] - minimum[0]).abs(),
        (maximum[1] - minimum[1]).abs(),
        (maximum[2] - minimum[2]).abs(),
    ];
    let max_extent = extents[0].max(extents[1]).max(extents[2]);
    let mut axis = 0;
    for candidate in 1..3 {
        if normal[candidate].abs() > normal[axis].abs() {
            axis = candidate;
        }
    }
    let span = extents[axis];
    Ok(span.max(max_extent) * 4.0 + 4.0)
}

// --------------------------------------------------------------------- refusals

fn refuse_unsupported(
    script: &ConstructionScript,
    options: &CompileOptions<'_>,
) -> Result<(), CompileError> {
    if let Some(analysis) = options.analysis {
        if let Some(step) = analysis.steps().first() {
            return Err(CompileError::unsupported(step.op()));
        }
    }
    if let Some(edit) = options.edits.first() {
        return Err(CompileError::unsupported(edit.op()));
    }
    if options.fillets.is_some_and(|fillets| !fillets.is_empty()) {
        return Err(CompileError::unsupported("fillet"));
    }
    for component in script.components() {
        for step in component.steps() {
            if !SUPPORTED_COMPONENT_OPS.contains(&step.op()) {
                return Err(CompileError::unsupported(step.op()));
            }
        }
    }
    for step in script.assembly() {
        if !SUPPORTED_ASSEMBLY_OPS.contains(&step.op()) {
            return Err(CompileError::unsupported(step.op()));
        }
    }
    Ok(())
}

/// Each placed component's translation and its rotation in degrees.
type PlacementMap = BTreeMap<String, ((f64, f64, f64), [f64; 3])>;

fn placements(assembly: &[AssemblyStep]) -> Result<PlacementMap, CompileError> {
    let mut placements = BTreeMap::new();
    for step in assembly {
        if step.op() != "place" {
            continue;
        }
        let Some(name) = step.component() else {
            return Err(CompileError::invariant(
                "a place operation must name a component",
            ));
        };
        if placements.contains_key(name) {
            return Err(CompileError::invariant(format!(
                "component '{name}' is placed more than once"
            )));
        }
        placements.insert(
            name.to_owned(),
            ((step.x(), step.y(), step.z()), step.rotation()),
        );
    }
    Ok(placements)
}

// --------------------------------------------------------------------- components

fn build_component(
    component: &ComponentScript,
    started: Instant,
    timeout_seconds: f64,
    cancel: Option<&dyn crate::CancelCheck>,
) -> Result<(Shape, Vec<String>), CompileError> {
    let mut shape: Option<Shape> = None;
    let mut pending: Option<&ComponentStep> = None;
    let mut last_solid_plane: Option<&str> = None;
    let mut warnings = Vec::new();

    for (index, step) in component.steps().iter().enumerate() {
        check_budget(started, timeout_seconds, cancel)?;
        match step.op() {
            "sketch" => {
                pending = Some(step);
            }
            "extrude" | "revolve" => {
                let Some(sketch) = pending else {
                    return Err(CompileError::invariant(format!(
                        "{} in component '{}' has no sketch",
                        step.op(),
                        component.name()
                    )));
                };
                let solid = additive_solid(step, sketch, component.name())?;
                shape = Some(match shape {
                    None => solid,
                    Some(current) => fuse(&current, &solid, component.name())?,
                });
                last_solid_plane = Some(sketch.plane());
                pending = None;
            }
            "helix" => {
                if pending.is_some() {
                    return Err(CompileError::invariant(format!(
                        "helix in component '{}' follows an unused sketch",
                        component.name()
                    )));
                }
                let (Some(diameter), Some(pitch), Some(length)) =
                    (step.diameter(), step.pitch(), step.length())
                else {
                    return Err(CompileError::invariant(format!(
                        "helix in component '{}' requires diameter, pitch and length",
                        component.name()
                    )));
                };
                let solid = helix_thread(diameter, pitch, length, component.name())?;
                shape = Some(match shape {
                    None => solid,
                    Some(current) => fuse(&current, &solid, component.name())?,
                });
                last_solid_plane.get_or_insert("XY");
            }
            "coil" => {
                if pending.is_some() {
                    return Err(CompileError::invariant(format!(
                        "coil in component '{}' follows an unused sketch",
                        component.name()
                    )));
                }
                let (Some(diameter), Some(width), Some(pitch), Some(length)) =
                    (step.diameter(), step.width(), step.pitch(), step.length())
                else {
                    return Err(CompileError::invariant(format!(
                        "coil in component '{}' requires diameter, width, pitch and length",
                        component.name()
                    )));
                };
                let solid = coil_spring(diameter, width, pitch, length, component.name())?;
                shape = Some(match shape {
                    None => solid,
                    Some(current) => fuse(&current, &solid, component.name())?,
                });
                last_solid_plane.get_or_insert("XY");
            }
            "pocket" => {
                let Some(sketch) = pending else {
                    return Err(CompileError::invariant(format!(
                        "pocket in component '{}' has no preceding solid and sketch",
                        component.name()
                    )));
                };
                let Some(current) = shape.as_ref() else {
                    return Err(CompileError::invariant(format!(
                        "pocket in component '{}' has no preceding solid and sketch",
                        component.name()
                    )));
                };
                let cross = Some(sketch.plane()) != last_solid_plane;
                if cross && step.length().is_some() {
                    return Err(CompileError::unsupported_detail(format!(
                        "{UNSUPPORTED_PREFIX}a cross hole (pocket on {} over a {} solid) with a length; \
                         a cross hole always cuts straight through",
                        sketch.plane(),
                        last_solid_plane.unwrap_or("missing")
                    )));
                }
                let (result, removed) = if cross {
                    cross_cut(current, sketch, component.name())?
                } else {
                    cut(current, sketch, step, component.name())?
                };
                if !removed {
                    warnings.push(format!(
                        "component '{}': pocket at step index {} on {} removed no material",
                        component.name(),
                        index,
                        sketch.plane()
                    ));
                }
                shape = Some(result);
                pending = None;
            }
            "fillet" => {
                if pending.is_some() {
                    return Err(CompileError::invariant(format!(
                        "fillet in component '{}' follows an unused sketch",
                        component.name()
                    )));
                }
                let Some(current) = shape.as_ref() else {
                    return Err(CompileError::invariant(format!(
                        "fillet in component '{}' has no preceding solid",
                        component.name()
                    )));
                };
                let Some(radius) = step.length() else {
                    return Err(CompileError::invariant(format!(
                        "fillet in component '{}' requires a length",
                        component.name()
                    )));
                };
                shape = Some(fillet_all_edges(current, radius, component.name())?);
            }
            "chamfer" => {
                if pending.is_some() {
                    return Err(CompileError::invariant(format!(
                        "chamfer in component '{}' follows an unused sketch",
                        component.name()
                    )));
                }
                let Some(current) = shape.as_ref() else {
                    return Err(CompileError::invariant(format!(
                        "chamfer in component '{}' has no preceding solid",
                        component.name()
                    )));
                };
                let Some(distance) = step.length() else {
                    return Err(CompileError::invariant(format!(
                        "chamfer in component '{}' requires a length",
                        component.name()
                    )));
                };
                shape = Some(chamfer_all_edges(current, distance, component.name())?);
            }
            "counterbore" => {
                if pending.is_some() {
                    return Err(CompileError::invariant(format!(
                        "counterbore in component '{}' follows an unused sketch",
                        component.name()
                    )));
                }
                let Some(current) = shape.as_ref() else {
                    return Err(CompileError::invariant(format!(
                        "counterbore in component '{}' has no preceding solid",
                        component.name()
                    )));
                };
                let (result, removed) = counterbore_cut(current, step, component.name())?;
                if !removed {
                    warnings.push(format!(
                        "component '{}': counterbore at step index {} on {} removed no material",
                        component.name(),
                        index,
                        step.plane()
                    ));
                }
                shape = Some(result);
            }
            "slot" => {
                if pending.is_some() {
                    return Err(CompileError::invariant(format!(
                        "slot in component '{}' follows an unused sketch",
                        component.name()
                    )));
                }
                let Some(current) = shape.as_ref() else {
                    return Err(CompileError::invariant(format!(
                        "slot in component '{}' has no preceding solid",
                        component.name()
                    )));
                };
                let (result, removed) = slot_cut(current, step, component.name())?;
                if !removed {
                    warnings.push(format!(
                        "component '{}': slot at step index {} on {} removed no material",
                        component.name(),
                        index,
                        step.plane()
                    ));
                }
                shape = Some(result);
            }
            other => return Err(CompileError::unsupported(other)),
        }
    }

    let Some(shape) = shape else {
        return Err(CompileError::invariant(format!(
            "component '{}' produced no solid",
            component.name()
        )));
    };
    if pending.is_some() {
        return Err(CompileError::invariant(format!(
            "component '{}' ends with an unused sketch",
            component.name()
        )));
    }
    Ok((shape, warnings))
}

fn additive_solid(
    step: &ComponentStep,
    sketch: &ComponentStep,
    component_name: &str,
) -> Result<Shape, CompileError> {
    if profile_is(sketch, "circle") && step.op() == "revolve" {
        // The measured FreeCAD lowering: a circle revolve is an extrusion whose
        // length is the supplied length or the circle diameter.
        let length = step.length().or(sketch.diameter());
        let Some(length) = length else {
            return Err(CompileError::invariant(format!(
                "component '{component_name}' has a circle revolve without a size"
            )));
        };
        let face = profile_face(sketch)?;
        return prism(&face, plane_normal(sketch.plane())?, length);
    }

    let face = profile_face(sketch)?;
    if step.op() == "extrude" {
        let Some(length) = step.length() else {
            return Err(CompileError::invariant(format!(
                "component '{component_name}' extrudes without a length"
            )));
        };
        let mut direction = plane_normal(sketch.plane())?;
        if step.reversed() {
            direction = negated(direction);
        }
        return prism(&face, direction, length);
    }

    let angle = step.angle().unwrap_or(360.0);
    if sketch.plane() == "XZ" {
        // The sketch's vertical axis is the component Z axis: the profile's x
        // is the radius and must stay on one side of it.
        let (low, high) = profile_u_range(sketch)?;
        if low < -ZERO_MM && high > ZERO_MM {
            return Err(CompileError::unsupported_detail(format!(
                "{UNSUPPORTED_PREFIX}revolve on XZ of a profile that crosses the Z axis \
                 (its x runs from {low} to {high}; keep x >= 0, x is the radius)"
            )));
        }
        return revolve_about(&face, angle.to_radians(), component_name, Axis::Z);
    }
    revolve_about(&face, angle.to_radians(), component_name, Axis::Y)
}

fn cut(
    shape: &Shape,
    sketch: &ComponentStep,
    cut: &ComponentStep,
    component_name: &str,
) -> Result<(Shape, bool), CompileError> {
    let depth = cut_depth(shape, sketch, cut)?;
    let cutter = prism(&profile_face(sketch)?, plane_normal(sketch.plane())?, depth)?;
    let before = measure::volume(shape).map_err(wrap_kernel)?;
    let result = boolean_cut(shape, &cutter, component_name)?;
    let after = measure::volume(&result).map_err(wrap_kernel)?;
    if after <= ZERO_VOLUME_MM3 {
        return Err(CompileError::invariant(format!(
            "the cut in component '{component_name}' removed the whole solid"
        )));
    }
    let removed = before - after > (ZERO_VOLUME_MM3).max(before * 1e-12);
    require_publishable(&result, &format!("cut component '{component_name}'"))?;
    Ok((result, removed))
}

/// Cut a cross hole: the profile straight through the whole solid, both ways.
fn cross_cut(
    shape: &Shape,
    sketch: &ComponentStep,
    component_name: &str,
) -> Result<(Shape, bool), CompileError> {
    let normal = plane_normal(sketch.plane())?;
    let Some(bounds) = measure::optimal_box(shape).map_err(wrap_kernel)? else {
        return Err(CompileError::invariant(
            "the cross hole cannot measure the current solid",
        ));
    };
    // The sketch plane passes through the component origin: reach past the
    // farthest corner of the solid on either side of it.
    let mut reach: f64 = 0.0;
    for x in [bounds.min_mm[0], bounds.max_mm[0]] {
        for y in [bounds.min_mm[1], bounds.max_mm[1]] {
            for z in [bounds.min_mm[2], bounds.max_mm[2]] {
                reach = reach.max((x * normal[0] + y * normal[1] + z * normal[2]).abs());
            }
        }
    }
    let depth = reach + THROUGH_ALL_MARGIN_MM;
    let start = translated(
        &profile_face(sketch)?,
        (-normal[0] * depth, -normal[1] * depth, -normal[2] * depth),
    )?;
    let cutter = prism(&start, normal, depth * 2.0)?;
    let before = measure::volume(shape).map_err(wrap_kernel)?;
    let result = boolean_cut(shape, &cutter, component_name)?;
    let after = measure::volume(&result).map_err(wrap_kernel)?;
    if after <= ZERO_VOLUME_MM3 {
        return Err(CompileError::invariant(format!(
            "the cut in component '{component_name}' removed the whole solid"
        )));
    }
    let removed = before - after > (ZERO_VOLUME_MM3).max(before * 1e-12);
    require_publishable(&result, &format!("cut component '{component_name}'"))?;
    Ok((result, removed))
}

/// The range of the current solid projected onto the plane normal.
fn normal_extents(
    shape: &Shape,
    normal: [f64; 3],
    label: &str,
) -> Result<(f64, f64), CompileError> {
    let Some(bounds) = measure::optimal_box(shape).map_err(wrap_kernel)? else {
        return Err(CompileError::invariant(format!(
            "the {label} cannot measure the current solid"
        )));
    };
    let minimum = bounds.min_mm;
    let maximum = bounds.max_mm;
    let mut low = f64::INFINITY;
    let mut high = f64::NEG_INFINITY;
    for x in [minimum[0], maximum[0]] {
        for y in [minimum[1], maximum[1]] {
            for z in [minimum[2], maximum[2]] {
                let projected = x * normal[0] + y * normal[1] + z * normal[2];
                low = low.min(projected);
                high = high.max(projected);
            }
        }
    }
    Ok((low, high))
}

/// A point in the sketch plane shifted along the plane normal.
fn shifted_world(
    plane: &str,
    u: f64,
    v: f64,
    offset: f64,
    normal: [f64; 3],
) -> Result<[f64; 3], CompileError> {
    let point = to_world(plane, u, v)?;
    Ok([
        point[0] + normal[0] * offset,
        point[1] + normal[1] * offset,
        point[2] + normal[2] * offset,
    ])
}

fn shifted_circle_face(
    plane: &str,
    u: f64,
    v: f64,
    radius: f64,
    offset: f64,
    normal: [f64; 3],
) -> Result<Shape, CompileError> {
    let centre = shifted_world(plane, u, v, offset, normal)?;
    circle_face(centre, normal, radius)
}

fn shifted_polygon_face(
    plane: &str,
    vertices: &[[f64; 2]],
    offset: f64,
    normal: [f64; 3],
) -> Result<Shape, CompileError> {
    let mut points = Vec::with_capacity(vertices.len());
    for [u, v] in vertices {
        points.push(shifted_world(plane, *u, *v, offset, normal)?);
    }
    polygon_face(&points)
}

fn subtract_tool(shape: &Shape, tool: &Shape, component_name: &str) -> Result<Shape, CompileError> {
    let result = boolean_cut(shape, tool, component_name)?;
    let after = measure::volume(&result).map_err(wrap_kernel)?;
    if after <= ZERO_VOLUME_MM3 {
        return Err(CompileError::invariant(format!(
            "the cut in component '{component_name}' removed the whole solid"
        )));
    }
    require_publishable(&result, &format!("cut component '{component_name}'"))?;
    Ok(result)
}

/// Cut a stepped counterbore from the plane's positive-normal top face.
fn counterbore_cut(
    shape: &Shape,
    step: &ComponentStep,
    component_name: &str,
) -> Result<(Shape, bool), CompileError> {
    let (Some(diameter), Some(width), Some(height)) =
        (step.diameter(), step.width(), step.height())
    else {
        return Err(CompileError::invariant(format!(
            "counterbore in component '{component_name}' requires diameter, width and height"
        )));
    };
    if width <= diameter {
        return Err(CompileError::invariant(format!(
            "counterbore in component '{component_name}' requires a width larger than its diameter"
        )));
    }
    if let Some(length) = step.length() {
        if length <= height {
            return Err(CompileError::invariant(format!(
                "counterbore in component '{component_name}' requires a pilot length larger than its height"
            )));
        }
    }
    let plane = step.plane();
    let normal = plane_normal(plane)?;
    let (minimum, maximum) = normal_extents(shape, normal, "counterbore")?;
    let overhang = 0.5;
    let before = measure::volume(shape).map_err(wrap_kernel)?;

    let head_face = shifted_circle_face(
        plane,
        step.x(),
        step.y(),
        width / 2.0,
        maximum - height,
        normal,
    )?;
    let head_cutter = prism(&head_face, normal, height + overhang)?;
    let result = subtract_tool(shape, &head_cutter, component_name)?;

    let result = if let Some(length) = step.length() {
        let face = shifted_circle_face(
            plane,
            step.x(),
            step.y(),
            diameter / 2.0,
            maximum - length,
            normal,
        )?;
        let cutter = prism(&face, normal, length + overhang)?;
        subtract_tool(&result, &cutter, component_name)?
    } else {
        let start = minimum - THROUGH_ALL_MARGIN_MM;
        let end = maximum + THROUGH_ALL_MARGIN_MM;
        let face = shifted_circle_face(plane, step.x(), step.y(), diameter / 2.0, start, normal)?;
        let cutter = prism(&face, normal, end - start)?;
        subtract_tool(&result, &cutter, component_name)?
    };

    let after = measure::volume(&result).map_err(wrap_kernel)?;
    let removed = before - after > ZERO_VOLUME_MM3.max(before * 1e-12);
    Ok((result, removed))
}

/// Cut a rounded-end slot from the plane's positive-normal top face.
fn slot_cut(
    shape: &Shape,
    step: &ComponentStep,
    component_name: &str,
) -> Result<(Shape, bool), CompileError> {
    let (Some(width), Some(length)) = (step.width(), step.length()) else {
        return Err(CompileError::invariant(format!(
            "slot in component '{component_name}' requires width and length"
        )));
    };
    if length <= width {
        return Err(CompileError::invariant(format!(
            "slot in component '{component_name}' requires a length larger than its width"
        )));
    }
    let angle = step.angle().unwrap_or(0.0);
    if angle > 360.0 {
        return Err(CompileError::invariant(format!(
            "slot in component '{component_name}' requires an angle in (0, 360]"
        )));
    }
    let plane = step.plane();
    let normal = plane_normal(plane)?;
    let (minimum, maximum) = normal_extents(shape, normal, "slot")?;
    let overhang = 0.5;
    let (start, span) = if let Some(height) = step.height() {
        (maximum - height, height + overhang)
    } else {
        let start = minimum - THROUGH_ALL_MARGIN_MM;
        let end = maximum + THROUGH_ALL_MARGIN_MM;
        (start, end - start)
    };

    let half_span = (length - width) / 2.0;
    let radians = angle.to_radians();
    let (sin_a, cos_a) = radians.sin_cos();
    let axis = [cos_a, sin_a];
    let across = [-sin_a, cos_a];
    let centre = [step.x(), step.y()];
    let half_width = width / 2.0;
    let corners = [
        [
            centre[0] + half_span * axis[0] + half_width * across[0],
            centre[1] + half_span * axis[1] + half_width * across[1],
        ],
        [
            centre[0] - half_span * axis[0] + half_width * across[0],
            centre[1] - half_span * axis[1] + half_width * across[1],
        ],
        [
            centre[0] - half_span * axis[0] - half_width * across[0],
            centre[1] - half_span * axis[1] - half_width * across[1],
        ],
        [
            centre[0] + half_span * axis[0] - half_width * across[0],
            centre[1] + half_span * axis[1] - half_width * across[1],
        ],
    ];
    let rectangle_face = shifted_polygon_face(plane, &corners, start, normal)?;
    let rectangle_solid = prism(&rectangle_face, normal, span)?;

    let first_centre = [
        centre[0] - half_span * axis[0],
        centre[1] - half_span * axis[1],
    ];
    let second_centre = [
        centre[0] + half_span * axis[0],
        centre[1] + half_span * axis[1],
    ];
    let first_face = shifted_circle_face(
        plane,
        first_centre[0],
        first_centre[1],
        half_width,
        start,
        normal,
    )?;
    let first_solid = prism(&first_face, normal, span)?;
    let second_face = shifted_circle_face(
        plane,
        second_centre[0],
        second_centre[1],
        half_width,
        start,
        normal,
    )?;
    let second_solid = prism(&second_face, normal, span)?;

    let tool = fuse(
        &fuse(&rectangle_solid, &first_solid, component_name)?,
        &second_solid,
        component_name,
    )?;
    let before = measure::volume(shape).map_err(wrap_kernel)?;
    let result = subtract_tool(shape, &tool, component_name)?;
    let after = measure::volume(&result).map_err(wrap_kernel)?;
    let removed = before - after > ZERO_VOLUME_MM3.max(before * 1e-12);
    Ok((result, removed))
}

/// The range of a profile's sketch `x` (u) coordinate.
fn profile_u_range(sketch: &ComponentStep) -> Result<(f64, f64), CompileError> {
    if profile_is(sketch, "rectangle") {
        let width = sketch.width().unwrap_or(0.0);
        return Ok((sketch.x(), sketch.x() + width));
    }
    if profile_is(sketch, "polygon") {
        let Some(points) = sketch.points() else {
            return Err(CompileError::invariant("a polygon sketch requires points"));
        };
        let low = points.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
        let high = points
            .iter()
            .map(|p| p[0])
            .fold(f64::NEG_INFINITY, f64::max);
        return Ok((sketch.x() + low, sketch.x() + high));
    }
    let radius = sketch.diameter().unwrap_or(0.0) / 2.0;
    Ok((sketch.x() - radius, sketch.x() + radius))
}

fn cut_depth(
    shape: &Shape,
    sketch: &ComponentStep,
    cut: &ComponentStep,
) -> Result<f64, CompileError> {
    if let Some(length) = cut.length() {
        return Ok(length);
    }
    let normal = plane_normal(sketch.plane())?;
    let Some(bounds) = measure::optimal_box(shape).map_err(wrap_kernel)? else {
        return Err(CompileError::invariant(
            "the pocket cannot measure the current solid",
        ));
    };
    let minimum = bounds.min_mm;
    let maximum = bounds.max_mm;
    let corners = [
        (minimum[0], minimum[1], minimum[2]),
        (minimum[0], minimum[1], maximum[2]),
        (minimum[0], maximum[1], minimum[2]),
        (minimum[0], maximum[1], maximum[2]),
        (maximum[0], minimum[1], minimum[2]),
        (maximum[0], minimum[1], maximum[2]),
        (maximum[0], maximum[1], minimum[2]),
        (maximum[0], maximum[1], maximum[2]),
    ];
    let highest = corners
        .iter()
        .map(|(x, y, z)| x * normal[0] + y * normal[1] + z * normal[2])
        .fold(f64::NEG_INFINITY, f64::max);
    // The sketch plane passes through the component-local origin. Cutting a
    // little past the body is safe; cutting short leaves a membrane.
    Ok(highest.max(0.0) + THROUGH_ALL_MARGIN_MM)
}

// --------------------------------------------------------------------- assembly

fn assemble(
    script: &ConstructionScript,
    compiled: &[CompiledComponent],
) -> Result<(Shape, Option<(String, Shape)>), CompileError> {
    let placed: BTreeMap<&str, &Shape> = compiled
        .iter()
        .map(|component| (component.name.as_str(), &component.placed_shape))
        .collect();
    let ordered: Vec<&str> = compiled
        .iter()
        .map(|component| component.name.as_str())
        .collect();
    let mut fuse_names: BTreeSet<&str> = BTreeSet::new();
    for step in script.assembly() {
        if step.op() == "fuse" {
            fuse_names.extend(step.components().iter().map(String::as_str));
        }
    }
    if fuse_names.is_empty() {
        let shapes: Vec<&Shape> = ordered.iter().map(|name| placed[name]).collect();
        return Ok((compound(&shapes)?, None));
    }

    let fused_names: Vec<&str> = ordered
        .iter()
        .copied()
        .filter(|name| fuse_names.contains(name))
        .collect();
    let Some(first) = fused_names.first().copied() else {
        return Err(CompileError::invariant("a fuse step named no components"));
    };
    let mut fused_shape = placed[first]
        .try_clone_shape()
        .map_err(|error| CompileError::kernel(error.class_name()))?;
    for name in fused_names.iter().skip(1) {
        fused_shape = fuse(&fused_shape, placed[name], "assembly")?;
    }
    let remaining: Vec<&Shape> = ordered
        .iter()
        .filter(|name| !fuse_names.contains(*name))
        .map(|name| placed[name])
        .collect();
    let fused_name = fused_names.join(" + ");
    if remaining.is_empty() {
        let assembly = fused_shape
            .try_clone_shape()
            .map_err(|error| CompileError::kernel(error.class_name()))?;
        return Ok((assembly, Some((fused_name, fused_shape))));
    }
    let mut shapes = Vec::with_capacity(remaining.len() + 1);
    shapes.push(&fused_shape);
    shapes.extend(remaining);
    let assembly = compound(&shapes)?;
    Ok((assembly, Some((fused_name, fused_shape))))
}

// --------------------------------------------------------------------- geometry

fn profile_face(sketch: &ComponentStep) -> Result<Shape, CompileError> {
    if profile_is(sketch, "rectangle") {
        let (Some(width), Some(height)) = (sketch.width(), sketch.height()) else {
            return Err(CompileError::invariant(
                "a rectangle sketch requires width and height",
            ));
        };
        let u0 = sketch.x();
        let v0 = sketch.y();
        let u1 = u0 + width;
        let v1 = v0 + height;
        let points = [
            to_world(sketch.plane(), u0, v0)?,
            to_world(sketch.plane(), u1, v0)?,
            to_world(sketch.plane(), u1, v1)?,
            to_world(sketch.plane(), u0, v1)?,
        ];
        return polygon_face(&points);
    }

    if profile_is(sketch, "polygon") {
        let Some(vertices) = sketch.points() else {
            return Err(CompileError::invariant("a polygon sketch requires points"));
        };
        let mut points = Vec::with_capacity(vertices.len());
        for [u, v] in vertices {
            points.push(to_world(sketch.plane(), sketch.x() + u, sketch.y() + v)?);
        }
        return polygon_face(&points);
    }

    if profile_is(sketch, "circle") {
        let Some(diameter) = sketch.diameter() else {
            return Err(CompileError::invariant(
                "a circle sketch requires a diameter",
            ));
        };
        let centre = to_world(sketch.plane(), sketch.x(), sketch.y())?;
        let normal = plane_normal(sketch.plane())?;
        return circle_face(centre, normal, diameter / 2.0);
    }

    let profile = sketch
        .profile()
        .map_or_else(|| "None".to_owned(), |text| format!("'{text}'"));
    Err(CompileError::unsupported_detail(format!(
        "{UNSUPPORTED_PREFIX}sketch profile {profile}"
    )))
}

fn profile_is(step: &ComponentStep, expected: &str) -> bool {
    step.profile()
        .is_some_and(|profile| profile.casefold_eq_ascii(expected))
}

fn to_world(plane: &str, u: f64, v: f64) -> Result<[f64; 3], CompileError> {
    match plane {
        "XY" => Ok([u, v, 0.0]),
        "XZ" => Ok([u, 0.0, v]),
        "YZ" => Ok([0.0, u, v]),
        other => Err(CompileError::invariant(format!(
            "unknown sketch plane '{other}'"
        ))),
    }
}

fn plane_normal(plane: &str) -> Result<[f64; 3], CompileError> {
    match plane {
        "XY" => Ok([0.0, 0.0, 1.0]),
        "XZ" => Ok([0.0, -1.0, 0.0]),
        "YZ" => Ok([1.0, 0.0, 0.0]),
        other => Err(CompileError::invariant(format!(
            "unknown sketch plane '{other}'"
        ))),
    }
}

fn negated(vector: [f64; 3]) -> [f64; 3] {
    [-vector[0], -vector[1], -vector[2]]
}

fn is_zero_translation(translation: (f64, f64, f64)) -> bool {
    [translation.0, translation.1, translation.2]
        .iter()
        .all(|value| value.abs() <= ZERO_MM)
}

// --------------------------------------------------------------------- FFI wrappers

fn wrap_kernel(error: KernelError) -> CompileError {
    CompileError::kernel(error.class_name())
}

fn status_error(status: i32, error: &FfiError) -> CompileError {
    if status == ffi::CANCELLED {
        return CompileError::cancelled();
    }
    CompileError::kernel(&ffi::exception_class(status, error))
}

fn helix_thread(
    diameter: f64,
    pitch: f64,
    length: f64,
    component_name: &str,
) -> Result<Shape, CompileError> {
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: parameters are validated finite numbers; out-pointers are valid.
    let status =
        unsafe { ffi::dawn_cad_helix_thread(diameter, pitch, length, &mut raw, &mut error) };
    match status {
        ffi::OK => owned_shape(raw, status, &error),
        ffi::CANCELLED => Err(CompileError::cancelled()),
        ffi::INVALID_ARGUMENT => Err(CompileError::invariant(format!(
            "the helix parameters in component '{component_name}' are invalid: {}",
            error.text()
        ))),
        ffi::NOT_DONE | ffi::NULL_RESULT => Err(CompileError::invariant(format!(
            "the geometry kernel could not build the helix in component '{component_name}'"
        ))),
        status => Err(status_error(status, &error)),
    }
}

fn coil_spring(
    diameter: f64,
    width: f64,
    pitch: f64,
    length: f64,
    component_name: &str,
) -> Result<Shape, CompileError> {
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: parameters are validated finite numbers; out-pointers are valid.
    let status =
        unsafe { ffi::dawn_cad_coil_spring(diameter, width, pitch, length, &mut raw, &mut error) };
    match status {
        ffi::OK => owned_shape(raw, status, &error),
        ffi::CANCELLED => Err(CompileError::cancelled()),
        ffi::INVALID_ARGUMENT => Err(CompileError::invariant(format!(
            "the coil parameters in component '{component_name}' are invalid: {}",
            error.text()
        ))),
        ffi::NOT_DONE | ffi::NULL_RESULT => Err(CompileError::invariant(format!(
            "the geometry kernel could not build the coil spring in component '{component_name}'"
        ))),
        status => Err(status_error(status, &error)),
    }
}

fn owned_shape(
    raw: *mut std::ffi::c_void,
    status: i32,
    error: &FfiError,
) -> Result<Shape, CompileError> {
    if status != ffi::OK || raw.is_null() {
        return Err(status_error(status, error));
    }
    Shape::from_owned_raw(raw).map_err(|failure| CompileError::kernel(failure.class_name()))
}

fn polygon_face(points: &[[f64; 3]]) -> Result<Shape, CompileError> {
    let flat: Vec<f64> = points
        .iter()
        .flat_map(|point| point.iter().copied())
        .collect();
    let count = i32::try_from(points.len())
        .map_err(|_| CompileError::invariant("a polygon has too many points"))?;
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: the point array holds 3 * count valid doubles; the out-pointers
    // are valid.
    let status = unsafe { ffi::dawn_cad_polygon_face(flat.as_ptr(), count, &mut raw, &mut error) };
    match status {
        ffi::OK => owned_shape(raw, status, &error),
        ffi::NOT_DONE => Err(CompileError::invariant(
            "the geometry kernel could not close the rectangle",
        )),
        ffi::NULL_RESULT => Err(CompileError::invariant(
            "the geometry kernel could not build the rectangle face",
        )),
        status => Err(status_error(status, &error)),
    }
}

fn circle_face(centre: [f64; 3], normal: [f64; 3], radius: f64) -> Result<Shape, CompileError> {
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: all scalar arguments are finite; the out-pointers are valid.
    let status = unsafe {
        ffi::dawn_cad_circle_face(
            centre[0], centre[1], centre[2], normal[0], normal[1], normal[2], radius, &mut raw,
            &mut error,
        )
    };
    match status {
        ffi::OK => owned_shape(raw, status, &error),
        ffi::NOT_DONE => Err(CompileError::invariant(
            "the geometry kernel could not build the circle edge",
        )),
        ffi::NULL_RESULT => Err(CompileError::invariant(
            "the geometry kernel could not build the circle wire",
        )),
        ffi::NO_TRIANGLES => Err(CompileError::invariant(
            "the geometry kernel could not build the circle face",
        )),
        status => Err(status_error(status, &error)),
    }
}

fn prism(face: &Shape, direction: [f64; 3], length: f64) -> Result<Shape, CompileError> {
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: face is live; the vector is finite; the out-pointers are valid.
    let status = unsafe {
        ffi::dawn_cad_prism(
            face.as_ptr(),
            direction[0] * length,
            direction[1] * length,
            direction[2] * length,
            &mut raw,
            &mut error,
        )
    };
    match status {
        ffi::OK => owned_shape(raw, status, &error),
        ffi::NOT_DONE => Err(CompileError::invariant(
            "the geometry kernel could not extrude the profile",
        )),
        ffi::NULL_RESULT => Err(CompileError::invariant(
            "the geometry kernel returned an empty extrusion",
        )),
        status => Err(status_error(status, &error)),
    }
}

/// The component axis a revolve turns about.
#[derive(Clone, Copy)]
enum Axis {
    Y,
    Z,
}

fn revolve_about(
    face: &Shape,
    radians: f64,
    component_name: &str,
    axis: Axis,
) -> Result<Shape, CompileError> {
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: face is live; the angle is finite; the out-pointers are valid.
    let status = unsafe {
        match axis {
            Axis::Y => ffi::dawn_cad_revolve_y(face.as_ptr(), radians, &mut raw, &mut error),
            Axis::Z => ffi::dawn_cad_revolve_z(face.as_ptr(), radians, &mut raw, &mut error),
        }
    };
    match status {
        ffi::OK => {
            if raw.is_null() {
                // The source does not check a revolved null shape here; the
                // publishability check names the component instead.
                Shape::null().map_err(|failure| CompileError::kernel(failure.class_name()))
            } else {
                Shape::from_owned_raw(raw)
                    .map_err(|failure| CompileError::kernel(failure.class_name()))
            }
        }
        ffi::NOT_DONE => Err(CompileError::invariant(format!(
            "the geometry kernel could not revolve component '{component_name}'"
        ))),
        status => Err(status_error(status, &error)),
    }
}

fn boolean_cut(left: &Shape, right: &Shape, component_name: &str) -> Result<Shape, CompileError> {
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: both shapes are live; the out-pointers are valid.
    let status =
        unsafe { ffi::dawn_cad_boolean_cut(left.as_ptr(), right.as_ptr(), &mut raw, &mut error) };
    match status {
        ffi::OK => owned_shape(raw, status, &error),
        ffi::NOT_DONE => Err(CompileError::invariant(format!(
            "the geometry kernel could not cut component '{component_name}'"
        ))),
        ffi::NULL_RESULT => Err(CompileError::invariant(format!(
            "the geometry kernel produced an empty cut in component '{component_name}'"
        ))),
        status => Err(status_error(status, &error)),
    }
}

/// Compute material in `left` that is absent from `right`.
pub fn difference_shape(left: &Shape, right: &Shape) -> Result<Shape, CompileError> {
    boolean_cut(left, right, "the selected solids")
}

fn fuse(left: &Shape, right: &Shape, label: &str) -> Result<Shape, CompileError> {
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: both shapes are live; the out-pointers are valid.
    let status =
        unsafe { ffi::dawn_cad_boolean_fuse(left.as_ptr(), right.as_ptr(), &mut raw, &mut error) };
    match status {
        ffi::OK => owned_shape(raw, status, &error),
        ffi::NOT_DONE => Err(CompileError::invariant(format!(
            "the geometry kernel could not fuse {label}"
        ))),
        ffi::NULL_RESULT => Err(CompileError::invariant(format!(
            "the geometry kernel produced an empty fuse for {label}"
        ))),
        status => Err(status_error(status, &error)),
    }
}

fn compound(shapes: &[&Shape]) -> Result<Shape, CompileError> {
    if let [only] = shapes {
        return only
            .try_clone_shape()
            .map_err(|error| CompileError::kernel(error.class_name()));
    }
    let pointers: Vec<*const std::ffi::c_void> =
        shapes.iter().map(|shape| shape.as_ptr()).collect();
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: every pointer in the slice refers to a live shape for the call;
    // the out-pointers are valid.
    let status =
        unsafe { ffi::dawn_cad_compound(pointers.as_ptr(), pointers.len(), &mut raw, &mut error) };
    if status != ffi::OK {
        return Err(status_error(status, &error));
    }
    Shape::from_owned_raw(raw).map_err(|failure| CompileError::kernel(failure.class_name()))
}

fn translated(shape: &Shape, translation: (f64, f64, f64)) -> Result<Shape, CompileError> {
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: shape is live; the translation is finite; out-pointers are valid.
    let status = unsafe {
        ffi::dawn_cad_translate(
            shape.as_ptr(),
            translation.0,
            translation.1,
            translation.2,
            &mut raw,
            &mut error,
        )
    };
    match status {
        ffi::OK => owned_shape(raw, status, &error),
        ffi::NOT_DONE => Err(CompileError::invariant(
            "the geometry kernel could not place a component",
        )),
        status => Err(status_error(status, &error)),
    }
}

fn placed_rotated(
    shape: &Shape,
    translation: (f64, f64, f64),
    rotation: [f64; 3],
) -> Result<Shape, CompileError> {
    let mut raw = std::ptr::null_mut();
    let mut error = FfiError::default();
    // SAFETY: shape is live; every value is finite (validated by the
    // contract); out-pointers are valid.
    let status = unsafe {
        ffi::dawn_cad_place(
            shape.as_ptr(),
            translation.0,
            translation.1,
            translation.2,
            rotation[0],
            rotation[1],
            rotation[2],
            &mut raw,
            &mut error,
        )
    };
    match status {
        ffi::OK => owned_shape(raw, status, &error),
        ffi::NOT_DONE => Err(CompileError::invariant(
            "the geometry kernel could not place a component",
        )),
        status => Err(status_error(status, &error)),
    }
}

// --------------------------------------------------------------------- checks

fn require_publishable(shape: &Shape, label: &str) -> Result<(), CompileError> {
    if shape.is_null() {
        return Err(CompileError::invariant(format!("{label} is a null shape")));
    }
    let state = measure::publish_state(shape).map_err(wrap_kernel)?;
    if state.is_null {
        return Err(CompileError::invariant(format!("{label} is a null shape")));
    }
    if state.solid_count < 1 {
        return Err(CompileError::invariant(format!(
            "{label} contains no solid"
        )));
    }
    if state.volume <= ZERO_VOLUME_MM3 {
        return Err(CompileError::invariant(format!("{label} has zero volume")));
    }
    if !state.valid {
        return Err(CompileError::invariant(format!(
            "{label} failed the B-Rep validity check"
        )));
    }
    Ok(())
}

fn check_budget(
    started: Instant,
    timeout_seconds: f64,
    cancel: Option<&dyn crate::CancelCheck>,
) -> Result<(), CompileError> {
    if cancel.is_some_and(crate::CancelCheck::is_cancelled) {
        return Err(CompileError::cancelled());
    }
    if started.elapsed().as_secs_f64() > timeout_seconds {
        return Err(CompileError::budget(timeout_seconds));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn box_shape(minimum: [f64; 3], maximum: [f64; 3]) -> Shape {
        let points = [
            [minimum[0], minimum[1], minimum[2]],
            [maximum[0], minimum[1], minimum[2]],
            [maximum[0], maximum[1], minimum[2]],
            [minimum[0], maximum[1], minimum[2]],
        ];
        let face = polygon_face(&points).expect("the kernel should build the box base");
        prism(&face, [0.0, 0.0, 1.0], maximum[2] - minimum[2])
            .expect("the kernel should extrude the box")
    }

    fn placed(name: &str, minimum: [f64; 3], maximum: [f64; 3]) -> (String, Shape) {
        (name.to_owned(), box_shape(minimum, maximum))
    }

    #[test]
    fn boolean_common_returns_the_overlap_volume() {
        let left = box_shape([0.0, 0.0, 0.0], [10.0, 10.0, 10.0]);
        let right = box_shape([5.0, 0.0, 0.0], [15.0, 10.0, 10.0]);

        let common = boolean_common(&left, &right, "boxes").expect("the boxes should intersect");
        let volume = measure::volume(&common).expect("the common should measure");

        assert!(common.is_valid().expect("the common should validate"));
        assert!(
            (volume - 500.0).abs() < 1e-6,
            "expected an overlap volume of 500 mm^3, got {volume}"
        );
    }

    #[test]
    fn common_volume_handles_separate_and_touching_boxes() {
        let left = box_shape([0.0, 0.0, 0.0], [10.0, 10.0, 10.0]);
        for x in [10.0, 20.0] {
            let right = box_shape([x, 0.0, 0.0], [x + 10.0, 10.0, 10.0]);
            assert!(
                common_volume(&left, &right)
                    .expect("boolean should succeed")
                    .abs()
                    < 1e-7
            );
        }
    }

    #[test]
    fn exact_shape_distance_handles_separation_and_contact() {
        let left = box_shape([0.0, 0.0, 0.0], [10.0, 10.0, 10.0]);
        let touching = box_shape([10.0, 0.0, 0.0], [20.0, 10.0, 10.0]);
        let separate = box_shape([13.0, 0.0, 0.0], [23.0, 10.0, 10.0]);
        assert!(shape_distance(&left, &touching).unwrap().abs() < 1e-7);
        assert!((shape_distance(&left, &separate).unwrap() - 3.0).abs() < 1e-7);
    }

    #[test]
    fn feature_measurement_uses_exact_face_area_and_edge_length() {
        let block = box_shape([0.0, 0.0, 0.0], [10.0, 20.0, 30.0]);
        let found = measure::feature_at_point(&block, [5.0, 10.0, 30.0]).unwrap();
        assert_eq!(found.face_kind, "plane");
        assert!((found.face_area_mm2 - 200.0).abs() < 1e-7);
        assert_eq!(found.edge_kind, "line");
        assert!((found.edge_distance_mm - 5.0).abs() < 1e-7);
        assert!((found.edge_length_mm - 20.0).abs() < 1e-7);
    }

    #[test]
    fn cylinder_screen_uses_actual_surface_diameter() {
        let face = circle_face([0.0, 0.0, 0.0], [0.0, 0.0, 1.0], 3.0).unwrap();
        let solid = prism(&face, [0.0, 0.0, 1.0], 10.0).unwrap();
        let (total, below, minimum) = measure::cylinder_summary(&solid, 7.0).unwrap();
        assert_eq!((total, below), (1, 1));
        assert!((minimum.unwrap() - 6.0).abs() < 1e-7);
        assert_eq!(measure::cylinder_summary(&solid, 6.0).unwrap().1, 0);
        assert!(measure::cylinder_summary(&solid, f64::NAN).is_err());
        let feature = measure::feature_at_point(&solid, [3.0, 0.0, 5.0]).unwrap();
        assert_eq!(feature.face_kind, "cylinder");
        assert!((feature.face_radius_mm.unwrap() - 3.0).abs() < 1e-7);
    }

    #[test]
    fn fillet_all_edges_rounds_every_edge() {
        let shape = box_shape([0.0, 0.0, 0.0], [10.0, 10.0, 10.0]);
        let before = measure::volume(&shape).expect("the box should measure");

        let filleted = fillet_all_edges(&shape, 1.0, "box").expect("the box should fillet");
        let after = measure::volume(&filleted).expect("the fillet should measure");

        assert!(filleted.is_valid().expect("the fillet should validate"));
        assert!(after > 0.0, "the fillet should keep material");
        assert!(
            after < before,
            "the fillet volume {after} should be below the box volume {before}"
        );
    }

    #[test]
    fn detect_assembly_clashes_reports_overlapping_components() {
        let shapes = vec![
            placed("base", [0.0, 0.0, 0.0], [10.0, 10.0, 10.0]),
            placed("boss", [5.0, 0.0, 0.0], [15.0, 10.0, 10.0]),
        ];

        let clashes = detect_assembly_clashes(&shapes).expect("the shapes should compare");

        assert_eq!(clashes.len(), 1);
        assert_eq!(
            clashes[0],
            "assembly clash: components 'base' and 'boss' intersect (overlap volume 500.000 mm^3)"
        );
    }

    #[test]
    fn detect_assembly_clashes_ignores_touching_and_disjoint_components() {
        let touching = vec![
            placed("left", [0.0, 0.0, 0.0], [10.0, 10.0, 10.0]),
            placed("right", [10.0, 0.0, 0.0], [20.0, 10.0, 10.0]),
        ];
        let disjoint = vec![
            placed("left", [0.0, 0.0, 0.0], [10.0, 10.0, 10.0]),
            placed("right", [20.0, 0.0, 0.0], [30.0, 10.0, 10.0]),
        ];

        assert!(
            detect_assembly_clashes(&touching)
                .expect("touching shapes should compare")
                .is_empty()
        );
        assert!(
            detect_assembly_clashes(&disjoint)
                .expect("disjoint shapes should compare")
                .is_empty()
        );
    }

    #[test]
    fn cut_depth_for_covers_every_plane() {
        let shape = box_shape([0.0, 0.0, 0.0], [10.0, 20.0, 30.0]);

        for plane in ["XY", "XZ", "YZ"] {
            let depth = cut_depth_for(&shape, plane).expect("the box should measure");
            assert!(
                (depth - 124.0).abs() < 1e-9,
                "expected 124 mm on {plane}, got {depth}"
            );
        }
    }

    #[test]
    fn native_occt_compiles_helix_thread_and_coil_spring_and_honors_cancel() {
        let helix_script = r#"{
            "summary": "threaded stud",
            "components": [{
                "name": "stud",
                "steps": [
                    {"op": "sketch", "plane": "XY", "profile": "circle", "diameter": 12.0},
                    {"op": "extrude", "length": 20.0},
                    {"op": "helix", "diameter": 12.0, "pitch": 3.0, "length": 12.0}
                ]
            }],
            "assembly": []
        }"#;
        let compiled = compile_json_str(helix_script, &CompileOptions::default())
            .expect("helix thread should compile in native OCCT");
        let measured = measure::measure_shape(compiled.shape()).expect("measure helix");
        assert!(measured.valid, "helix shape must be B-Rep valid");
        let bare_cylinder = std::f64::consts::PI * 6.0_f64.powi(2) * 20.0;
        assert!(
            measured.volume_mm3 > bare_cylinder,
            "thread must add material above bare cylinder ({} > {})",
            measured.volume_mm3,
            bare_cylinder
        );
        // Outer radius = 6.0 + max(1.0, 12.0 * 0.08) = 7.0 mm.
        assert!(
            (measured.bounds.max_mm[0] - 7.0).abs() < 0.05,
            "{:?}",
            measured.bounds
        );

        let coil_script = r#"{
            "summary": "compression spring",
            "components": [{
                "name": "spring",
                "steps": [
                    {"op": "coil", "diameter": 40.0, "width": 6.0, "pitch": 14.0, "length": 60.0}
                ]
            }],
            "assembly": []
        }"#;
        let compiled = compile_json_str(coil_script, &CompileOptions::default())
            .expect("coil spring should compile in native OCCT");
        let measured = measure::measure_shape(compiled.shape()).expect("measure coil");
        assert!(measured.valid, "coil spring must be B-Rep valid");
        assert_eq!(measured.solid_count, 1);
        assert!(
            measured.bounds.min_mm[2].abs() < 0.05,
            "{:?}",
            measured.bounds
        );
        assert!(
            (measured.bounds.max_mm[2] - 60.0).abs() < 0.05,
            "{:?}",
            measured.bounds
        );
        assert!(
            (measured.bounds.max_mm[0] - 23.0).abs() < 0.05,
            "{:?}",
            measured.bounds
        );

        // Cooperative cancellation aborts immediately.
        let cancelled = std::sync::atomic::AtomicBool::new(true);
        let err = compile_json_str(
            coil_script,
            &CompileOptions {
                cancel: Some(&cancelled),
                ..CompileOptions::default()
            },
        )
        .expect_err("cancelled compile must abort");
        assert_eq!(err.kind(), crate::CompileErrorKind::Cancelled);
    }

    fn plate_script(extra_step: &str) -> String {
        format!(
            r#"{{
                "summary": "geometry plate",
                "components": [{{
                    "name": "plate",
                    "steps": [
                        {{"op": "sketch", "profile": "rectangle", "plane": "XY", "width": 40.0, "height": 40.0}},
                        {{"op": "extrude", "length": 10.0}}
                        {extra_step}
                    ]
                }}],
                "assembly": []
            }}"#
        )
    }

    #[test]
    fn fillet_and_chamfer_steps_compile_on_a_plate() {
        let fillet = compile_json_str(
            &plate_script(r#", {"op": "fillet", "length": 1.0}"#),
            &CompileOptions::default(),
        )
        .expect("fillet should compile");
        let measured = measure::measure_shape(fillet.shape()).expect("measure fillet");
        assert!(measured.valid, "fillet shape must be B-Rep valid");
        assert_eq!(measured.solid_count, 1);
        assert!(measured.volume_mm3 < 16_000.0);

        let chamfer = compile_json_str(
            &plate_script(r#", {"op": "chamfer", "length": 1.0}"#),
            &CompileOptions::default(),
        )
        .expect("chamfer should compile");
        let measured = measure::measure_shape(chamfer.shape()).expect("measure chamfer");
        assert!(measured.valid, "chamfer shape must be B-Rep valid");
        assert_eq!(measured.solid_count, 1);
        assert!(measured.volume_mm3 < 16_000.0);
    }

    #[test]
    fn counterbore_step_removes_the_exact_stepped_volume() {
        let compiled = compile_json_str(
            &plate_script(
                r#", {"op": "counterbore", "diameter": 4.0, "width": 8.0, "height": 3.0, "x": 20.0, "y": 20.0}"#,
            ),
            &CompileOptions::default(),
        )
        .expect("counterbore should compile");
        let measured = measure::measure_shape(compiled.shape()).expect("measure counterbore");
        assert!(measured.valid, "counterbore shape must be B-Rep valid");
        assert_eq!(measured.solid_count, 1);
        let plain_hole = 16_000.0 - std::f64::consts::PI * 2.0_f64.powi(2) * 10.0;
        assert!(
            measured.volume_mm3 < plain_hole,
            "counterbore {} must remove more than the plain through hole {}",
            measured.volume_mm3,
            plain_hole
        );
        let expected = 16_000.0
            - (std::f64::consts::PI * 2.0_f64.powi(2) * 10.0
                + std::f64::consts::PI * (4.0_f64.powi(2) - 2.0_f64.powi(2)) * 3.0);
        assert!(
            (measured.volume_mm3 - expected).abs() < 1e-3,
            "expected {expected}, got {}",
            measured.volume_mm3
        );
    }

    #[test]
    fn slot_steps_remove_the_exact_stadium_volume_at_zero_and_ninety_degrees() {
        let width = 6.0_f64;
        let length = 16.0_f64;
        let thickness = 10.0_f64;
        let area = (length - width) * width + std::f64::consts::PI * (width / 2.0).powi(2);
        let expected = 16_000.0 - area * thickness;
        for extra in [
            r#", {"op": "slot", "width": 6.0, "length": 16.0, "x": 20.0, "y": 20.0}"#,
            r#", {"op": "slot", "width": 6.0, "length": 16.0, "angle": 90.0, "x": 20.0, "y": 20.0}"#,
        ] {
            let compiled = compile_json_str(&plate_script(extra), &CompileOptions::default())
                .expect("slot should compile");
            let measured = measure::measure_shape(compiled.shape()).expect("measure slot");
            assert!(measured.valid, "slot shape must be B-Rep valid");
            assert_eq!(measured.solid_count, 1);
            assert!(
                (measured.volume_mm3 - expected).abs() < 1e-3,
                "expected {expected}, got {} for {extra}",
                measured.volume_mm3
            );
        }
    }
}
