//! Persistent bill of materials, part freeze lifecycle, per-part material
//! mass roll-up and deterministic semantic mate checks.
//!
//! The BOM is derived from the same construction script and design result
//! the workspace stages. Default interface datums come from the analytic
//! part boxes in [`crate::assembly`] and the declared placement steps; they
//! are never substituted for kernel measurements.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::calc::{CalcRequest, evaluate as evaluate_calc};

/// Position tolerance for datum alignment checks, in millimetres.
const POSITION_TOLERANCE_MM: f64 = 1e-3;
/// Direction tolerance for parallel axis and plane normals.
const AXIS_TOLERANCE: f64 = 1e-6;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PartStatus {
    Planned,
    Drafting,
    Review,
    Frozen,
    Stale,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct InterfaceDatum {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub origin_mm: [f64; 3],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub axis: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diameter_mm: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BomPart {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub material: Option<String>,
    pub status: PartStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub design_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spec_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume_mm3: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mass_g: Option<f64>,
    #[serde(default)]
    pub interfaces: Vec<InterfaceDatum>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stale_reason: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MateKind {
    Coaxial,
    Coincident,
    BoltAlign,
    Clearance,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MateConstraint {
    pub id: String,
    pub kind: MateKind,
    pub part_a: String,
    pub datum_a: String,
    pub part_b: String,
    pub datum_b: String,
    #[serde(default)]
    pub offset_mm: f64,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct AssemblyBom {
    #[serde(default)]
    pub parts: Vec<BomPart>,
    #[serde(default)]
    pub mates: Vec<MateConstraint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_part: Option<String>,
}

fn script_components(script: &Value) -> Option<&Vec<Value>> {
    script
        .get("components")
        .and_then(Value::as_array)
        .or_else(|| {
            script
                .get("script")
                .and_then(|inner| inner.get("components"))
                .and_then(Value::as_array)
        })
}

fn script_root(script: &Value) -> &Value {
    let top_has_components = script.get("components").and_then(Value::as_array).is_some();
    let nested_has_components = script
        .get("script")
        .and_then(|inner| inner.get("components"))
        .and_then(Value::as_array)
        .is_some();
    if !top_has_components && nested_has_components {
        if let Some(inner) = script.get("script") {
            return inner;
        }
    }
    script
}

#[derive(Clone, Copy, Debug, Default)]
struct Placement {
    translation: [f64; 3],
    rotation: [f64; 3],
}

impl Placement {
    fn point(self, point: [f64; 3]) -> [f64; 3] {
        let turned = crate::assembly::rotate_point(point, self.rotation);
        [
            turned[0] + self.translation[0],
            turned[1] + self.translation[1],
            turned[2] + self.translation[2],
        ]
    }

    fn direction(self, direction: [f64; 3]) -> [f64; 3] {
        let turned = crate::assembly::rotate_point(direction, self.rotation);
        unit(turned).unwrap_or(turned)
    }
}

fn placement_for(assembly: Option<&Value>, name: &str) -> Placement {
    let Some(steps) = assembly.and_then(Value::as_array) else {
        return Placement::default();
    };
    for step in steps {
        if step.get("op").and_then(Value::as_str) != Some("place")
            || step.get("component").and_then(Value::as_str) != Some(name)
        {
            continue;
        }
        let coordinate = |key: &str| {
            step.get(key)
                .and_then(Value::as_f64)
                .filter(|value| value.is_finite())
                .unwrap_or(0.0)
        };
        return Placement {
            translation: [coordinate("x"), coordinate("y"), coordinate("z")],
            rotation: [coordinate("rx"), coordinate("ry"), coordinate("rz")],
        };
    }
    Placement::default()
}

fn normalized_component(component: &Value) -> Value {
    let mut normalized = component.clone();
    if let Some(steps) = normalized.get_mut("steps").and_then(Value::as_array_mut) {
        for step in steps {
            let is_sketch = step.get("op").and_then(Value::as_str) == Some("sketch");
            if !is_sketch {
                continue;
            }
            if let Some(map) = step.as_object_mut() {
                let has_profile = map.contains_key("profile");
                let has_size = map.contains_key("width") && map.contains_key("height");
                if !has_profile && has_size {
                    map.insert(
                        "profile".to_owned(),
                        Value::String("rectangle".to_owned()),
                    );
                }
            }
        }
    }
    normalized
}

fn default_interfaces(component: &Value, placement: Placement) -> Vec<InterfaceDatum> {
    let geometry = crate::assembly::part_geometry(component).or_else(|| {
        let normalized = normalized_component(component);
        crate::assembly::part_geometry(&normalized)
    });
    let Some(geometry) = geometry else {
        return Vec::new();
    };
    let bounds = geometry.bounds;
    let center_x = (bounds.min[0] + bounds.max[0]) / 2.0;
    let center_y = (bounds.min[1] + bounds.max[1]) / 2.0;
    let center_z = (bounds.min[2] + bounds.max[2]) / 2.0;
    vec![
        InterfaceDatum {
            id: "center_axis".to_owned(),
            name: "center_axis".to_owned(),
            kind: "axis".to_owned(),
            origin_mm: placement.point([center_x, center_y, center_z]),
            axis: Some(placement.direction([0.0, 0.0, 1.0])),
            diameter_mm: None,
        },
        InterfaceDatum {
            id: "bottom_face".to_owned(),
            name: "bottom_face".to_owned(),
            kind: "plane".to_owned(),
            origin_mm: placement.point([center_x, center_y, bounds.min[2]]),
            axis: Some(placement.direction([0.0, 0.0, -1.0])),
            diameter_mm: None,
        },
        InterfaceDatum {
            id: "top_face".to_owned(),
            name: "top_face".to_owned(),
            kind: "plane".to_owned(),
            origin_mm: placement.point([center_x, center_y, bounds.max[2]]),
            axis: Some(placement.direction([0.0, 0.0, 1.0])),
            diameter_mm: None,
        },
    ]
}

fn positive_volume(value: f64) -> Option<f64> {
    (value.is_finite() && value > 0.0).then_some(value)
}

fn component_volume(
    design: &Value,
    name: &str,
    component: &Value,
    single_component: bool,
) -> Option<f64> {
    if let Some(entries) = design.get("components").and_then(Value::as_array) {
        if let Some(entry) = entries
            .iter()
            .find(|entry| entry.get("name").and_then(Value::as_str) == Some(name))
        {
            if let Some(volume) = entry
                .get("volume_mm3")
                .and_then(Value::as_f64)
                .and_then(positive_volume)
            {
                return Some(volume);
            }
        }
    }
    if let Some(volume) = component
        .get("volume_mm3")
        .and_then(Value::as_f64)
        .and_then(positive_volume)
    {
        return Some(volume);
    }
    if single_component {
        return design
            .pointer("/measured/volume_mm3")
            .and_then(Value::as_f64)
            .and_then(positive_volume)
            .or_else(|| {
                design
                    .get("volume_mm3")
                    .and_then(Value::as_f64)
                    .and_then(positive_volume)
            });
    }
    None
}

fn material_density_g_cm3(material: &str) -> Option<f64> {
    let result = evaluate_calc(&CalcRequest::MaterialLookup {
        material: material.to_owned(),
    })
    .ok()?;
    result
        .outputs
        .iter()
        .find(|output| output.label == "Density")
        .and_then(|output| output.value.trim().parse::<f64>().ok())
        .filter(|density| density.is_finite() && *density > 0.0)
}

fn compute_mass(material: Option<&str>, volume_mm3: Option<f64>) -> Option<f64> {
    let material = material?;
    let volume = volume_mm3?;
    if !volume.is_finite() || volume <= 0.0 {
        return None;
    }
    let density = material_density_g_cm3(material)?;
    Some(volume * density / 1000.0)
}

/// Synchronize the bill of materials with a construction script and the
/// staged design result.
///
/// Existing parts keep their material, frozen status and mates. A frozen
/// part transitions to [`PartStatus::Review`] when the staged design id
/// changes, because its geometry is no longer the reviewed revision.
pub fn sync_bom_from_script(bom: &mut AssemblyBom, script: &Value, design: &Value) {
    let Some(components) = script_components(script) else {
        return;
    };
    let root = script_root(script);
    let design_id = design
        .get("design_id")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let single_component = components.len() == 1;
    let script_summary = root
        .get("summary")
        .and_then(Value::as_str)
        .or_else(|| script.get("summary").and_then(Value::as_str))
        .or_else(|| design.get("label").and_then(Value::as_str))
        .map(str::to_owned);
    let script_material = root
        .get("material")
        .and_then(Value::as_str)
        .or_else(|| script.get("material").and_then(Value::as_str))
        .map(str::to_owned);
    let assembly = root.get("assembly");

    let previous_parts = std::mem::take(&mut bom.parts);
    let mut parts = Vec::with_capacity(components.len());
    for (index, component) in components.iter().enumerate() {
        let name = component
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| !name.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("component-{}", index + 1));
        let previous = previous_parts
            .iter()
            .find(|part| part.name == name)
            .cloned();
        let placement = placement_for(assembly, &name);
        let mut interfaces = default_interfaces(component, placement);
        if let Some(previous) = &previous {
            for datum in &previous.interfaces {
                if !interfaces.iter().any(|candidate| candidate.id == datum.id) {
                    interfaces.push(datum.clone());
                }
            }
        }
        let frozen_revision_changed = previous.as_ref().is_some_and(|part| {
            part.status == PartStatus::Frozen
                && design_id.is_some()
                && part.design_id != design_id
        });
        let status = if frozen_revision_changed {
            PartStatus::Review
        } else {
            previous
                .as_ref()
                .map_or(PartStatus::Planned, |part| part.status.clone())
        };
        let material = previous
            .as_ref()
            .and_then(|part| part.material.clone())
            .or_else(|| {
                component
                    .get("material")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            })
            .or_else(|| script_material.clone());
        let stale_reason = if frozen_revision_changed {
            None
        } else {
            previous
                .as_ref()
                .and_then(|part| part.stale_reason.clone())
        };
        let spec_summary = component
            .get("spec")
            .and_then(Value::as_str)
            .filter(|spec| !spec.is_empty())
            .map(str::to_owned)
            .or_else(|| script_summary.clone());
        let volume_mm3 = component_volume(design, &name, component, single_component);
        let mass_g = compute_mass(material.as_deref(), volume_mm3);
        parts.push(BomPart {
            name,
            material,
            status,
            design_id: design_id.clone(),
            spec_summary,
            volume_mm3,
            mass_g,
            interfaces,
            stale_reason,
        });
    }
    bom.parts = parts;
    if let Some(active) = &bom.active_part {
        if !bom.parts.iter().any(|part| &part.name == active) {
            bom.active_part = None;
        }
    }
    evaluate_mates(bom);
}

/// Freeze a part and clear any stale explanation on it.
///
/// # Errors
///
/// Returns an error when the part is not in the bill of materials.
pub fn freeze_part(bom: &mut AssemblyBom, part_name: &str) -> Result<(), String> {
    let part = bom
        .parts
        .iter_mut()
        .find(|part| part.name == part_name)
        .ok_or_else(|| format!("part '{part_name}' was not found in the bill of materials"))?;
    part.status = PartStatus::Frozen;
    part.stale_reason = None;
    evaluate_mates(bom);
    Ok(())
}

/// Move a part back to review and mark every mated neighbour stale so the
/// assembly cannot silently keep geometry reviewed against the old part.
///
/// # Errors
///
/// Returns an error when the part is not in the bill of materials.
pub fn unfreeze_part(bom: &mut AssemblyBom, part_name: &str) -> Result<(), String> {
    let target_index = bom
        .parts
        .iter()
        .position(|part| part.name == part_name)
        .ok_or_else(|| format!("part '{part_name}' was not found in the bill of materials"))?;
    let connected: Vec<String> = bom
        .mates
        .iter()
        .filter_map(|mate| {
            if mate.part_a == part_name {
                Some(mate.part_b.clone())
            } else if mate.part_b == part_name {
                Some(mate.part_a.clone())
            } else {
                None
            }
        })
        .filter(|name| name != part_name)
        .collect();
    {
        let part = &mut bom.parts[target_index];
        part.status = PartStatus::Review;
        part.stale_reason = None;
    }
    let reason = format!("Mated part '{part_name}' was unfrozen for revision");
    for name in connected {
        if let Some(part) = bom.parts.iter_mut().find(|part| part.name == name) {
            part.status = PartStatus::Stale;
            part.stale_reason = Some(reason.clone());
        }
    }
    evaluate_mates(bom);
    Ok(())
}

/// Set or clear a part's material and recompute its mass when the measured
/// volume and a known material density are both available.
///
/// # Errors
///
/// Returns an error when the part is not in the bill of materials.
pub fn set_part_material(
    bom: &mut AssemblyBom,
    part_name: &str,
    material: Option<String>,
) -> Result<(), String> {
    let normalized = material.and_then(|value| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_owned())
        }
    });
    let part = bom
        .parts
        .iter_mut()
        .find(|part| part.name == part_name)
        .ok_or_else(|| format!("part '{part_name}' was not found in the bill of materials"))?;
    let mass_g = compute_mass(normalized.as_deref(), part.volume_mm3);
    part.material = normalized;
    part.mass_g = mass_g;
    Ok(())
}

fn next_mate_id(bom: &AssemblyBom) -> String {
    let mut index = bom.mates.len() + 1;
    loop {
        let candidate = format!("mate-{index}");
        if !bom.mates.iter().any(|mate| mate.id == candidate) {
            return candidate;
        }
        index += 1;
    }
}

/// Add a semantic mate, assigning a deterministic id when one is omitted.
///
/// # Errors
///
/// Returns an error when the mate is incomplete, has a non-finite offset or
/// reuses an existing mate id.
pub fn add_mate(bom: &mut AssemblyBom, mut mate: MateConstraint) -> Result<(), String> {
    if mate.part_a.trim().is_empty()
        || mate.datum_a.trim().is_empty()
        || mate.part_b.trim().is_empty()
        || mate.datum_b.trim().is_empty()
    {
        return Err("a mate needs two parts and two interface datums".to_owned());
    }
    if !mate.offset_mm.is_finite() {
        return Err("mate offset_mm must be a finite number".to_owned());
    }
    if mate.id.trim().is_empty() {
        mate.id = next_mate_id(bom);
    }
    if bom.mates.iter().any(|existing| existing.id == mate.id) {
        return Err(format!("mate '{}' already exists", mate.id));
    }
    mate.status = "unresolved".to_owned();
    mate.detail = None;
    bom.mates.push(mate);
    evaluate_mates(bom);
    Ok(())
}

/// Remove a semantic mate by id.
///
/// # Errors
///
/// Returns an error when the mate id is not in the bill of materials.
pub fn remove_mate(bom: &mut AssemblyBom, mate_id: &str) -> Result<(), String> {
    let Some(index) = bom.mates.iter().position(|mate| mate.id == mate_id) else {
        return Err(format!(
            "mate '{mate_id}' was not found in the bill of materials"
        ));
    };
    bom.mates.remove(index);
    evaluate_mates(bom);
    Ok(())
}

/// Re-evaluate every mate against the current parts and interface datums.
pub fn evaluate_mates(bom: &mut AssemblyBom) {
    for index in 0..bom.mates.len() {
        let (status, detail) = evaluate_mate(&bom.parts, &bom.mates[index]);
        let mate = &mut bom.mates[index];
        mate.status = status.to_owned();
        mate.detail = Some(detail);
    }
}

fn evaluate_mate(parts: &[BomPart], mate: &MateConstraint) -> (&'static str, String) {
    let Some(part_a) = parts.iter().find(|part| part.name == mate.part_a) else {
        return (
            "unresolved",
            format!(
                "part '{}' was not found in the bill of materials",
                mate.part_a
            ),
        );
    };
    let Some(part_b) = parts.iter().find(|part| part.name == mate.part_b) else {
        return (
            "unresolved",
            format!(
                "part '{}' was not found in the bill of materials",
                mate.part_b
            ),
        );
    };
    let Some(datum_a) = find_interface(part_a, &mate.datum_a) else {
        return (
            "unresolved",
            format!(
                "datum '{}' was not found on part '{}'",
                mate.datum_a, mate.part_a
            ),
        );
    };
    let Some(datum_b) = find_interface(part_b, &mate.datum_b) else {
        return (
            "unresolved",
            format!(
                "datum '{}' was not found on part '{}'",
                mate.datum_b, mate.part_b
            ),
        );
    };
    match mate.kind {
        MateKind::Coaxial => evaluate_coaxial(datum_a, datum_b),
        MateKind::Coincident => evaluate_coincident(datum_a, datum_b, mate.offset_mm),
        MateKind::Clearance => evaluate_clearance(datum_a, datum_b, mate.offset_mm),
        MateKind::BoltAlign => evaluate_bolt_align(datum_a, datum_b),
    }
}

fn find_interface<'a>(part: &'a BomPart, wanted: &str) -> Option<&'a InterfaceDatum> {
    part.interfaces
        .iter()
        .find(|datum| datum.id == wanted || datum.name == wanted)
}

fn subtract(left: [f64; 3], right: [f64; 3]) -> [f64; 3] {
    [
        left[0] - right[0],
        left[1] - right[1],
        left[2] - right[2],
    ]
}

fn dot(left: [f64; 3], right: [f64; 3]) -> f64 {
    left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
}

fn cross(left: [f64; 3], right: [f64; 3]) -> [f64; 3] {
    [
        left[1] * right[2] - left[2] * right[1],
        left[2] * right[0] - left[0] * right[2],
        left[0] * right[1] - left[1] * right[0],
    ]
}

fn norm(vector: [f64; 3]) -> f64 {
    dot(vector, vector).sqrt()
}

fn unit(vector: [f64; 3]) -> Option<[f64; 3]> {
    if !vector.iter().all(|value| value.is_finite()) {
        return None;
    }
    let length = norm(vector);
    if length <= 1e-12 {
        None
    } else {
        Some([
            vector[0] / length,
            vector[1] / length,
            vector[2] / length,
        ])
    }
}

fn distance(left: [f64; 3], right: [f64; 3]) -> f64 {
    norm(subtract(left, right))
}

fn perpendicular_distance(origin_a: [f64; 3], origin_b: [f64; 3], axis: [f64; 3]) -> f64 {
    let delta = subtract(origin_b, origin_a);
    let along = dot(delta, axis);
    let perpendicular = [
        delta[0] - axis[0] * along,
        delta[1] - axis[1] * along,
        delta[2] - axis[2] * along,
    ];
    norm(perpendicular)
}

fn evaluate_coaxial(datum_a: &InterfaceDatum, datum_b: &InterfaceDatum) -> (&'static str, String) {
    let Some(axis_a) = datum_a.axis.and_then(unit) else {
        return (
            "unresolved",
            format!("datum '{}' has no axis to align", datum_a.id),
        );
    };
    let Some(axis_b) = datum_b.axis.and_then(unit) else {
        return (
            "unresolved",
            format!("datum '{}' has no axis to align", datum_b.id),
        );
    };
    let alignment = norm(cross(axis_a, axis_b));
    if alignment > AXIS_TOLERANCE {
        let degrees = alignment.clamp(-1.0, 1.0).asin().to_degrees();
        return (
            "clash",
            format!("coaxial axes are not parallel (angle {degrees:.2} deg)"),
        );
    }
    let offset = perpendicular_distance(datum_a.origin_mm, datum_b.origin_mm, axis_a);
    if offset <= POSITION_TOLERANCE_MM {
        (
            "resolved",
            format!("coaxial axes are parallel and aligned within {offset:.3} mm"),
        )
    } else {
        (
            "clash",
            format!("coaxial axes are parallel but offset by {offset:.3} mm"),
        )
    }
}

fn evaluate_coincident(
    datum_a: &InterfaceDatum,
    datum_b: &InterfaceDatum,
    offset_mm: f64,
) -> (&'static str, String) {
    let Some(normal_a) = datum_a.axis.and_then(unit) else {
        return (
            "unresolved",
            format!("datum '{}' has no plane normal", datum_a.id),
        );
    };
    let Some(normal_b) = datum_b.axis.and_then(unit) else {
        return (
            "unresolved",
            format!("datum '{}' has no plane normal", datum_b.id),
        );
    };
    if norm(cross(normal_a, normal_b)) > AXIS_TOLERANCE {
        return ("clash", "coincident plane normals are not parallel".to_owned());
    }
    let gap = dot(subtract(datum_b.origin_mm, datum_a.origin_mm), normal_a);
    if (gap - offset_mm).abs() <= POSITION_TOLERANCE_MM {
        (
            "resolved",
            format!("planes are coincident at gap {gap:.3} mm (offset {offset_mm:.3} mm)"),
        )
    } else {
        (
            "clash",
            format!(
                "planes are parallel with gap {gap:.3} mm, expected offset {offset_mm:.3} mm"
            ),
        )
    }
}

fn evaluate_clearance(
    datum_a: &InterfaceDatum,
    datum_b: &InterfaceDatum,
    offset_mm: f64,
) -> (&'static str, String) {
    if let (Some(axis_a), Some(axis_b)) = (datum_a.axis, datum_b.axis) {
        if let (Some(normal_a), Some(normal_b)) = (unit(axis_a), unit(axis_b)) {
            if norm(cross(normal_a, normal_b)) > AXIS_TOLERANCE {
                return (
                    "unresolved",
                    format!(
                        "clearance datum normals are not parallel (datum '{}' and datum '{}')",
                        datum_a.id, datum_b.id
                    ),
                );
            }
        }
    }
    let delta = subtract(datum_b.origin_mm, datum_a.origin_mm);
    let gap = match datum_a.axis.and_then(unit) {
        Some(axis) => dot(delta, axis),
        None => norm(delta),
    };
    if gap + POSITION_TOLERANCE_MM < offset_mm {
        (
            "clash",
            format!("clearance {gap:.3} mm is below the required {offset_mm:.3} mm"),
        )
    } else {
        (
            "resolved",
            format!("clearance {gap:.3} mm meets the required {offset_mm:.3} mm"),
        )
    }
}

fn evaluate_bolt_align(
    datum_a: &InterfaceDatum,
    datum_b: &InterfaceDatum,
) -> (&'static str, String) {
    let offset = match (datum_a.axis.and_then(unit), datum_b.axis.and_then(unit)) {
        (Some(axis_a), Some(axis_b)) => {
            if norm(cross(axis_a, axis_b)) > AXIS_TOLERANCE {
                return ("clash", "bolt pattern axes are not parallel".to_owned());
            }
            perpendicular_distance(datum_a.origin_mm, datum_b.origin_mm, axis_a)
        }
        _ => distance(datum_a.origin_mm, datum_b.origin_mm),
    };
    if offset > POSITION_TOLERANCE_MM {
        return (
            "clash",
            format!("bolt pattern origins are offset by {offset:.3} mm"),
        );
    }
    if let (Some(diameter_a), Some(diameter_b)) = (datum_a.diameter_mm, datum_b.diameter_mm) {
        let difference = (diameter_a - diameter_b).abs();
        if difference > POSITION_TOLERANCE_MM {
            return (
                "clash",
                format!(
                    "bolt pattern diameters differ by {difference:.3} mm ({diameter_a:.3} vs {diameter_b:.3} mm)"
                ),
            );
        }
    }
    (
        "resolved",
        format!("bolt pattern origins align within {offset:.3} mm"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn design(id: &str, volume: Option<f64>) -> Value {
        let mut value = json!({
            "design_id": id.repeat(64),
            "verified": true,
            "label": "Assembly",
            "checks": [],
            "warnings": []
        });
        if let Some(volume) = volume {
            value["measured"] = json!({"volume_mm3": volume});
        }
        value
    }

    fn single_script() -> Value {
        json!({
            "summary": "plate",
            "components": [{
                "name": "plate",
                "steps": [
                    {"op": "sketch", "width": 40, "height": 30},
                    {"op": "extrude", "length": 5}
                ]
            }]
        })
    }

    fn two_part_script(cap_x: f64, cap_z: f64) -> Value {
        json!({
            "summary": "stacked plates",
            "components": [
                {
                    "name": "base",
                    "steps": [
                        {"op": "sketch", "width": 40, "height": 30},
                        {"op": "extrude", "length": 5}
                    ]
                },
                {
                    "name": "cap",
                    "steps": [
                        {"op": "sketch", "width": 40, "height": 30},
                        {"op": "extrude", "length": 5}
                    ]
                }
            ],
            "assembly": [
                {"op": "place", "component": "base", "x": 0, "y": 0, "z": 0},
                {"op": "place", "component": "cap", "x": cap_x, "y": 0, "z": cap_z}
            ]
        })
    }

    #[test]
    fn sync_populates_default_interfaces_and_mass() {
        let mut bom = AssemblyBom::default();
        sync_bom_from_script(&mut bom, &single_script(), &design("a", Some(6000.0)));
        assert_eq!(bom.parts.len(), 1);
        let part = &bom.parts[0];
        assert_eq!(part.name, "plate");
        assert_eq!(part.status, PartStatus::Planned);
        assert_eq!(part.spec_summary.as_deref(), Some("plate"));
        assert_eq!(part.volume_mm3, Some(6000.0));
        assert!(part.mass_g.is_none());

        let ids: Vec<&str> = part.interfaces.iter().map(|datum| datum.id.as_str()).collect();
        assert_eq!(ids, ["center_axis", "bottom_face", "top_face"]);
        let bottom = &part.interfaces[1];
        assert_eq!(bottom.kind, "plane");
        assert_eq!(bottom.origin_mm, [20.0, 15.0, 0.0]);
        assert_eq!(bottom.axis, Some([0.0, 0.0, -1.0]));
        let top = &part.interfaces[2];
        assert_eq!(top.origin_mm, [20.0, 15.0, 5.0]);
        assert_eq!(top.axis, Some([0.0, 0.0, 1.0]));
        let center = &part.interfaces[0];
        assert_eq!(center.kind, "axis");
        assert_eq!(center.origin_mm, [20.0, 15.0, 2.5]);
        assert_eq!(center.axis, Some([0.0, 0.0, 1.0]));

        set_part_material(&mut bom, "plate", Some("6061-T6".to_owned())).unwrap();
        assert_eq!(bom.parts[0].material.as_deref(), Some("6061-T6"));
        let mass = bom.parts[0].mass_g.unwrap();
        assert!((mass - 16.2).abs() < 1e-9, "expected 16.2 g, got {mass}");

        set_part_material(&mut bom, "plate", Some("unobtainium".to_owned())).unwrap();
        assert!(bom.parts[0].mass_g.is_none());

        set_part_material(&mut bom, "plate", None).unwrap();
        assert!(bom.parts[0].material.is_none());
        assert!(bom.parts[0].mass_g.is_none());
    }

    #[test]
    fn sync_accepts_nested_script_and_preserves_state() {
        let mut bom = AssemblyBom::default();
        let nested = json!({"script": two_part_script(0.0, 5.0)});
        let first = design("a", None);
        sync_bom_from_script(&mut bom, &nested, &first);
        assert_eq!(bom.parts.len(), 2);

        set_part_material(&mut bom, "base", Some("304".to_owned())).unwrap();
        let mate = MateConstraint {
            id: String::new(),
            kind: MateKind::Coaxial,
            part_a: "base".to_owned(),
            datum_a: "center_axis".to_owned(),
            part_b: "cap".to_owned(),
            datum_b: "center_axis".to_owned(),
            offset_mm: 0.0,
            status: String::new(),
            detail: None,
        };
        add_mate(&mut bom, mate).unwrap();
        assert_eq!(bom.mates.len(), 1);
        assert_eq!(bom.mates[0].id, "mate-1");
        freeze_part(&mut bom, "base").unwrap();

        // Same design id: material, frozen status and mates are preserved.
        sync_bom_from_script(&mut bom, &nested, &first);
        let base = bom.parts.iter().find(|part| part.name == "base").unwrap();
        assert_eq!(base.material.as_deref(), Some("304"));
        assert_eq!(base.status, PartStatus::Frozen);
        assert_eq!(bom.mates.len(), 1);

        // A changed design id moves a frozen part back to review.
        let changed = design("b", None);
        sync_bom_from_script(&mut bom, &two_part_script(0.0, 5.0), &changed);
        let base = bom.parts.iter().find(|part| part.name == "base").unwrap();
        assert_eq!(base.status, PartStatus::Review);
        assert_eq!(base.material.as_deref(), Some("304"));
        assert_eq!(bom.mates.len(), 1);
        assert_eq!(bom.parts[0].design_id, changed["design_id"].as_str().map(str::to_owned));
    }

    #[test]
    fn unfreeze_marks_mated_parts_stale_and_freeze_clears_reason() {
        let mut bom = AssemblyBom::default();
        sync_bom_from_script(&mut bom, &two_part_script(0.0, 5.0), &design("a", None));
        add_mate(
            &mut bom,
            MateConstraint {
                id: "base-cap".to_owned(),
                kind: MateKind::Coaxial,
                part_a: "base".to_owned(),
                datum_a: "center_axis".to_owned(),
                part_b: "cap".to_owned(),
                datum_b: "center_axis".to_owned(),
                offset_mm: 0.0,
                status: String::new(),
                detail: None,
            },
        )
        .unwrap();
        freeze_part(&mut bom, "base").unwrap();
        assert_eq!(bom.parts[0].status, PartStatus::Frozen);
        assert!(bom.parts[0].stale_reason.is_none());

        unfreeze_part(&mut bom, "base").unwrap();
        assert_eq!(bom.parts[0].status, PartStatus::Review);
        assert!(bom.parts[0].stale_reason.is_none());
        assert_eq!(bom.parts[1].status, PartStatus::Stale);
        assert_eq!(
            bom.parts[1].stale_reason.as_deref(),
            Some("Mated part 'base' was unfrozen for revision")
        );

        // An unrelated part stays untouched.
        let mut unrelated = bom.clone();
        unrelated.parts[1].status = PartStatus::Planned;
        let mut disconnected = unrelated.clone();
        disconnected.mates.clear();
        unfreeze_part(&mut disconnected, "base").unwrap();
        assert_eq!(disconnected.parts[1].status, PartStatus::Planned);

        freeze_part(&mut bom, "cap").unwrap();
        assert_eq!(bom.parts[1].status, PartStatus::Frozen);
        assert!(bom.parts[1].stale_reason.is_none());
        assert!(freeze_part(&mut bom, "ghost").is_err());
        assert!(unfreeze_part(&mut bom, "ghost").is_err());
    }

    #[test]
    fn mate_evaluation_resolves_and_clashes() {
        let mut bom = AssemblyBom::default();
        sync_bom_from_script(&mut bom, &two_part_script(0.0, 5.0), &design("a", None));
        assert!(bom.parts[0].interfaces.iter().any(|d| d.id == "top_face"));
        assert_eq!(
            bom.parts[1]
                .interfaces
                .iter()
                .find(|d| d.id == "bottom_face")
                .unwrap()
                .origin_mm,
            [20.0, 15.0, 5.0]
        );

        add_mate(
            &mut bom,
            MateConstraint {
                id: "coaxial".to_owned(),
                kind: MateKind::Coaxial,
                part_a: "base".to_owned(),
                datum_a: "center_axis".to_owned(),
                part_b: "cap".to_owned(),
                datum_b: "center_axis".to_owned(),
                offset_mm: 0.0,
                status: String::new(),
                detail: None,
            },
        )
        .unwrap();
        assert_eq!(bom.mates[0].status, "resolved");

        add_mate(
            &mut bom,
            MateConstraint {
                id: "coincident".to_owned(),
                kind: MateKind::Coincident,
                part_a: "base".to_owned(),
                datum_a: "top_face".to_owned(),
                part_b: "cap".to_owned(),
                datum_b: "bottom_face".to_owned(),
                offset_mm: 0.0,
                status: String::new(),
                detail: None,
            },
        )
        .unwrap();
        assert_eq!(bom.mates[1].status, "resolved");

        add_mate(
            &mut bom,
            MateConstraint {
                id: "coincident-offset".to_owned(),
                kind: MateKind::Coincident,
                part_a: "base".to_owned(),
                datum_a: "top_face".to_owned(),
                part_b: "cap".to_owned(),
                datum_b: "bottom_face".to_owned(),
                offset_mm: 1.0,
                status: String::new(),
                detail: None,
            },
        )
        .unwrap();
        assert_eq!(bom.mates[2].status, "clash");

        add_mate(
            &mut bom,
            MateConstraint {
                id: "clearance".to_owned(),
                kind: MateKind::Clearance,
                part_a: "base".to_owned(),
                datum_a: "top_face".to_owned(),
                part_b: "cap".to_owned(),
                datum_b: "bottom_face".to_owned(),
                offset_mm: 0.0,
                status: String::new(),
                detail: None,
            },
        )
        .unwrap();
        assert_eq!(bom.mates[3].status, "resolved");

        add_mate(
            &mut bom,
            MateConstraint {
                id: "clearance-too-tight".to_owned(),
                kind: MateKind::Clearance,
                part_a: "base".to_owned(),
                datum_a: "top_face".to_owned(),
                part_b: "cap".to_owned(),
                datum_b: "bottom_face".to_owned(),
                offset_mm: 1.0,
                status: String::new(),
                detail: None,
            },
        )
        .unwrap();
        assert_eq!(bom.mates[4].status, "clash");

        add_mate(
            &mut bom,
            MateConstraint {
                id: "bolt".to_owned(),
                kind: MateKind::BoltAlign,
                part_a: "base".to_owned(),
                datum_a: "center_axis".to_owned(),
                part_b: "cap".to_owned(),
                datum_b: "center_axis".to_owned(),
                offset_mm: 0.0,
                status: String::new(),
                detail: None,
            },
        )
        .unwrap();
        assert_eq!(bom.mates[5].status, "resolved");

        add_mate(
            &mut bom,
            MateConstraint {
                id: "missing-datum".to_owned(),
                kind: MateKind::Coaxial,
                part_a: "base".to_owned(),
                datum_a: "ghost".to_owned(),
                part_b: "cap".to_owned(),
                datum_b: "center_axis".to_owned(),
                offset_mm: 0.0,
                status: String::new(),
                detail: None,
            },
        )
        .unwrap();
        assert_eq!(bom.mates[6].status, "unresolved");

        // Lateral misalignment makes coaxial and bolt alignment clash.
        let mut offset_bom = AssemblyBom::default();
        sync_bom_from_script(
            &mut offset_bom,
            &two_part_script(10.0, 5.0),
            &design("a", None),
        );
        add_mate(
            &mut offset_bom,
            MateConstraint {
                id: "coaxial-offset".to_owned(),
                kind: MateKind::Coaxial,
                part_a: "base".to_owned(),
                datum_a: "center_axis".to_owned(),
                part_b: "cap".to_owned(),
                datum_b: "center_axis".to_owned(),
                offset_mm: 0.0,
                status: String::new(),
                detail: None,
            },
        )
        .unwrap();
        assert_eq!(offset_bom.mates[0].status, "clash");

        // Non-parallel axes clash.
        offset_bom.parts[1].interfaces[0].axis = Some([0.0, 1.0, 0.0]);
        evaluate_mates(&mut offset_bom);
        assert_eq!(offset_bom.mates[0].status, "clash");
    }

    #[test]
    fn bolt_align_compares_diameters_when_both_report_them() {
        let mut bom = AssemblyBom::default();
        sync_bom_from_script(&mut bom, &two_part_script(0.0, 5.0), &design("a", None));
        bom.parts[0].interfaces[0].kind = "bolt_pattern".to_owned();
        bom.parts[1].interfaces[0].kind = "bolt_pattern".to_owned();
        bom.parts[0].interfaces[0].diameter_mm = Some(8.0);
        bom.parts[1].interfaces[0].diameter_mm = Some(8.0);
        add_mate(
            &mut bom,
            MateConstraint {
                id: "bolt".to_owned(),
                kind: MateKind::BoltAlign,
                part_a: "base".to_owned(),
                datum_a: "center_axis".to_owned(),
                part_b: "cap".to_owned(),
                datum_b: "center_axis".to_owned(),
                offset_mm: 0.0,
                status: String::new(),
                detail: None,
            },
        )
        .unwrap();
        assert_eq!(bom.mates[0].status, "resolved");
        bom.parts[1].interfaces[0].diameter_mm = Some(10.0);
        evaluate_mates(&mut bom);
        assert_eq!(bom.mates[0].status, "clash");
    }

    #[test]
    fn clearance_requires_parallel_datum_normals() {
        let mut bom = AssemblyBom::default();
        sync_bom_from_script(&mut bom, &two_part_script(0.0, 5.0), &design("a", None));
        bom.parts[1]
            .interfaces
            .iter_mut()
            .find(|datum| datum.id == "bottom_face")
            .unwrap()
            .axis = Some([0.0, 1.0, 0.0]);
        add_mate(
            &mut bom,
            MateConstraint {
                id: "clearance-skew".to_owned(),
                kind: MateKind::Clearance,
                part_a: "base".to_owned(),
                datum_a: "top_face".to_owned(),
                part_b: "cap".to_owned(),
                datum_b: "bottom_face".to_owned(),
                offset_mm: 0.0,
                status: String::new(),
                detail: None,
            },
        )
        .unwrap();
        assert_eq!(bom.mates[0].status, "unresolved");
        let detail = bom.mates[0].detail.as_deref().unwrap();
        assert!(detail.contains("not parallel"), "{detail}");
    }

    #[test]
    fn add_and_remove_mates_validate_ids() {
        let mut bom = AssemblyBom::default();
        sync_bom_from_script(&mut bom, &two_part_script(0.0, 5.0), &design("a", None));
        let mate = |id: &str| MateConstraint {
            id: id.to_owned(),
            kind: MateKind::Coaxial,
            part_a: "base".to_owned(),
            datum_a: "center_axis".to_owned(),
            part_b: "cap".to_owned(),
            datum_b: "center_axis".to_owned(),
            offset_mm: 0.0,
            status: String::new(),
            detail: None,
        };
        add_mate(&mut bom, mate("")).unwrap();
        assert_eq!(bom.mates[0].id, "mate-1");
        assert!(add_mate(&mut bom, mate("mate-1")).is_err());
        add_mate(&mut bom, mate("second")).unwrap();
        remove_mate(&mut bom, "mate-1").unwrap();
        assert_eq!(bom.mates.len(), 1);
        assert_eq!(bom.mates[0].id, "second");
        assert!(remove_mate(&mut bom, "missing").is_err());
        let mut bad_offset = mate("bad");
        bad_offset.offset_mm = f64::NAN;
        assert!(add_mate(&mut bom, bad_offset).is_err());
    }

    #[test]
    fn assembly_bom_round_trips_and_reads_legacy_defaults() {
        let mut bom = AssemblyBom::default();
        sync_bom_from_script(&mut bom, &single_script(), &design("a", Some(6000.0)));
        set_part_material(&mut bom, "plate", Some("6061-T6".to_owned())).unwrap();
        let encoded = serde_json::to_value(&bom).unwrap();
        let decoded: AssemblyBom = serde_json::from_value(encoded).unwrap();
        assert_eq!(decoded, bom);

        let legacy: AssemblyBom = serde_json::from_value(json!({})).unwrap();
        assert!(legacy.parts.is_empty());
        assert!(legacy.mates.is_empty());
        assert!(legacy.active_part.is_none());
    }
}
