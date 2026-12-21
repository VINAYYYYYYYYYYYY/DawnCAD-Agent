//! Exact kernel measurement and honesty checks.
//!
//! Every reported number is read from OpenCascade: `BRepGProp` for volume,
//! area and centre of mass; `BRepBndLib::AddOptimal` for bounds;
//! `BRepCheck_Analyzer` for validity; `TopExp_Explorer` for the solid count.
//! There is no closed form and no fallback estimate.

#![allow(unsafe_code)]

use crate::bounds::{Bounds, Measurement, TopologyCounts};
use crate::error::{KernelError, MeasurementError};
use crate::native::ffi;
use crate::native::ffi::{
    FfiError, FfiMeasurement, FfiPublishState, FfiStepDatums, FfiTopology,
};
use crate::native::shape::Shape;

/// Measurements of the closest exact face and edge to a supplied point.
#[derive(Clone, Debug)]
pub struct FeatureMeasurement {
    pub face_distance_mm: f64,
    pub face_area_mm2: f64,
    pub face_radius_mm: Option<f64>,
    pub edge_distance_mm: f64,
    pub edge_length_mm: f64,
    pub edge_radius_mm: Option<f64>,
    pub face_index: i32,
    pub face_kind: &'static str,
    pub edge_index: i32,
    pub edge_kind: &'static str,
}

/// Locate the nearest B-rep face and edge. The point may originate from a display mesh.
pub fn feature_at_point(
    shape: &Shape,
    point: [f64; 3],
) -> Result<FeatureMeasurement, MeasurementError> {
    if point
        .iter()
        .any(|v| !v.is_finite() || v.abs() > 10_000_000.0)
    {
        return Err(MeasurementError::new(
            "the selection point must be finite and within the supported range",
        ));
    }
    let mut result = ffi::FfiFeatureMeasurement::default();
    let mut error = FfiError::default();
    // SAFETY: the shape and the output pointers remain live for this call.
    let status = unsafe {
        ffi::dawn_cad_feature_at(
            shape.as_ptr(),
            point[0],
            point[1],
            point[2],
            &mut result,
            &mut error,
        )
    };
    if status != ffi::OK
        || [
            result.face_distance,
            result.face_area,
            result.edge_distance,
            result.edge_length,
        ]
        .iter()
        .any(|x| !x.is_finite() || *x < 0.0)
        || result.face_index < 1
        || result.edge_index < 1
    {
        return Err(MeasurementError::new(
            "the kernel could not identify and measure the nearest face and edge",
        ));
    }
    let radius = |v: f64| {
        if v.is_finite() && v >= 0.0 {
            Some(v)
        } else {
            None
        }
    };
    Ok(FeatureMeasurement {
        face_distance_mm: result.face_distance,
        face_area_mm2: result.face_area,
        face_radius_mm: radius(result.face_radius),
        edge_distance_mm: result.edge_distance,
        edge_length_mm: result.edge_length,
        edge_radius_mm: radius(result.edge_radius),
        face_index: result.face_index,
        face_kind: match result.face_kind {
            1 => "plane",
            2 => "cylinder",
            3 => "sphere",
            _ => "other",
        },
        edge_index: result.edge_index,
        edge_kind: match result.edge_kind {
            1 => "line",
            2 => "circle",
            _ => "other",
        },
    })
}

/// Count analytic cylindrical faces below a user-specified diameter; faces may be internal or external.
pub fn cylinder_summary(
    shape: &Shape,
    minimum_diameter_mm: f64,
) -> Result<(usize, usize, Option<f64>), MeasurementError> {
    if !minimum_diameter_mm.is_finite() || !(0.0..=10_000_000.0).contains(&minimum_diameter_mm) {
        return Err(MeasurementError::new(
            "the diameter threshold must be finite and nonnegative",
        ));
    }
    let mut out = ffi::FfiCylinderSummary::default();
    let mut error = FfiError::default();
    // SAFETY: shape and both out pointers remain valid for the duration of the call.
    let status = unsafe {
        ffi::dawn_cad_cylinders(shape.as_ptr(), minimum_diameter_mm, &mut out, &mut error)
    };
    if status != ffi::OK
        || out.total_faces < 0
        || out.below_threshold < 0
        || out.below_threshold > out.total_faces
        || (out.total_faces > 0
            && (!out.minimum_diameter.is_finite() || out.minimum_diameter <= 0.0))
    {
        return Err(MeasurementError::new(
            "the kernel could not inspect cylindrical faces",
        ));
    }
    Ok((
        out.total_faces as usize,
        out.below_threshold as usize,
        if out.total_faces > 0 {
            Some(out.minimum_diameter)
        } else {
            None
        },
    ))
}

/// One exact cylindrical bore or boss measured from STEP B-Rep geometry.
#[derive(Clone, Debug, PartialEq)]
pub struct StepCylinderDatum {
    /// Point on the cylinder axis at the midpoint of the cylindrical face (mm).
    pub origin_mm: [f64; 3],
    /// Canonicalized unit axis direction (first non-zero component > 0).
    pub axis: [f64; 3],
    /// Exact diameter in millimetres (2 * radius).
    pub diameter_mm: f64,
    /// Axial span of the cylindrical surface in millimetres.
    pub length_mm: f64,
    /// True for internal bore/hole (`TopAbs_REVERSED`), false for external boss/shaft.
    pub is_hole: bool,
}

/// One exact planar mounting face measured from STEP B-Rep geometry.
#[derive(Clone, Debug, PartialEq)]
pub struct StepPlaneDatum {
    /// Area centroid of the planar face(s) in millimetres.
    pub origin_mm: [f64; 3],
    /// Outward unit plane normal.
    pub normal: [f64; 3],
    /// Signed plane offset `dot(origin_mm, normal)` in millimetres.
    pub offset_mm: f64,
    /// Total planar area in mm^2.
    pub area_mm2: f64,
}

/// Exact cylindrical and planar datums extracted from an imported STEP shape.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct StepDatums {
    pub cylinders: Vec<StepCylinderDatum>,
    pub planes: Vec<StepPlaneDatum>,
}

/// Extract deduplicated cylindrical bores/bosses and major planar mounting faces.
pub fn extract_step_datums(shape: &Shape) -> Result<StepDatums, KernelError> {
    if shape.is_null() {
        return Err(KernelError::new("null shape"));
    }
    let mut out = FfiStepDatums::default();
    let mut error = FfiError::default();
    // SAFETY: shape is a live handle and both out-pointers are valid for the call.
    let status =
        unsafe { ffi::dawn_cad_extract_step_datums(shape.as_ptr(), &mut out, &mut error) };
    if status != ffi::OK {
        return Err(KernelError::new(ffi::exception_class(status, &error)));
    }
    let cylinder_count = (out.cylinder_count as usize).min(ffi::MAX_STEP_CYLINDER_DATUMS);
    let plane_count = (out.plane_count as usize).min(ffi::MAX_STEP_PLANE_DATUMS);
    let cylinders = out.cylinders[..cylinder_count]
        .iter()
        .map(|cylinder| StepCylinderDatum {
            origin_mm: cylinder.origin,
            axis: cylinder.axis,
            diameter_mm: cylinder.diameter,
            length_mm: cylinder.length,
            is_hole: cylinder.is_hole != 0,
        })
        .collect();
    let planes = out.planes[..plane_count]
        .iter()
        .map(|plane| StepPlaneDatum {
            origin_mm: plane.origin,
            normal: plane.normal,
            offset_mm: plane.offset,
            area_mm2: plane.area,
        })
        .collect();
    Ok(StepDatums { cylinders, planes })
}

/// Measure a shape with the exact kernel property and bounds algorithms.
pub fn measure_shape(shape: &Shape) -> Result<Measurement, MeasurementError> {
    if shape.is_null() {
        return Err(MeasurementError::new(
            "the shape is null and cannot be measured",
        ));
    }
    let mut out = FfiMeasurement::default();
    let mut error = FfiError::default();
    // SAFETY: shape is a live handle; both out-pointers are valid for the call.
    let status = unsafe { ffi::dawn_cad_shape_measure(shape.as_ptr(), &mut out, &mut error) };
    match status {
        ffi::OK => {
            let bounds = Bounds::new(out.min, out.max)
                .map_err(|bounds| MeasurementError::new(bounds.message()))?;
            Ok(Measurement {
                volume_mm3: out.volume,
                surface_area_mm2: out.area,
                centroid_mm: out.centroid,
                bounds,
                valid: out.valid != 0,
                solid_count: out.solid_count.max(0) as usize,
            })
        }
        ffi::VOID_BOX => Err(MeasurementError::new(
            "the shape has no finite bounding box",
        )),
        status => Err(MeasurementError::new(format!(
            "the geometry kernel could not measure the shape: {}",
            ffi::exception_class(status, &error)
        ))),
    }
}

/// Measure a shape and build its checks in one call.
pub fn measure_and_check(
    shape: &Shape,
    expected_envelope: Option<&Bounds>,
    expect_single_solid: bool,
) -> Result<(Measurement, crate::bounds::CheckReport), MeasurementError> {
    let measurement = measure_shape(shape)?;
    let report = crate::bounds::build_checks(&measurement, expected_envelope, expect_single_solid);
    Ok((measurement, report))
}

/// Occurrence counts for shells, faces, edges and vertices.
///
/// This is an additive topology summary over the same exact shape. It never
/// changes the source `Measurement` fields.
pub fn topology(shape: &Shape) -> Result<TopologyCounts, MeasurementError> {
    if shape.is_null() {
        return Err(MeasurementError::new(
            "the shape is null and cannot be measured",
        ));
    }
    let mut out = FfiTopology::default();
    let mut error = FfiError::default();
    // SAFETY: shape is a live handle; both out-pointers are valid for the call.
    let status = unsafe { ffi::dawn_cad_shape_topology(shape.as_ptr(), &mut out, &mut error) };
    if status != ffi::OK {
        return Err(MeasurementError::new(format!(
            "the geometry kernel could not measure the shape: {}",
            ffi::exception_class(status, &error)
        )));
    }
    Ok(TopologyCounts {
        solids: out.solids.max(0) as usize,
        shells: out.shells.max(0) as usize,
        faces: out.faces.max(0) as usize,
        edges: out.edges.max(0) as usize,
        vertices: out.vertices.max(0) as usize,
    })
}

/// Publishability fields used by the compiler before any result is returned.
pub(crate) struct PublishState {
    pub(crate) is_null: bool,
    pub(crate) solid_count: usize,
    pub(crate) volume: f64,
    pub(crate) valid: bool,
}

pub(crate) fn publish_state(shape: &Shape) -> Result<PublishState, KernelError> {
    let mut out = FfiPublishState::default();
    let mut error = FfiError::default();
    // SAFETY: shape is a live handle; both out-pointers are valid for the call.
    let status = unsafe { ffi::dawn_cad_shape_publish_state(shape.as_ptr(), &mut out, &mut error) };
    if status != ffi::OK {
        return Err(KernelError::new(ffi::exception_class(status, &error)));
    }
    Ok(PublishState {
        is_null: out.is_null != 0,
        solid_count: out.solid_count.max(0) as usize,
        volume: out.volume,
        valid: out.valid != 0,
    })
}

pub(crate) fn volume(shape: &Shape) -> Result<f64, KernelError> {
    let mut out = 0.0;
    let mut error = FfiError::default();
    // SAFETY: shape is a live handle; the out-pointer is valid for the call.
    let status = unsafe { ffi::dawn_cad_shape_volume(shape.as_ptr(), &mut out, &mut error) };
    if status != ffi::OK {
        return Err(KernelError::new(ffi::exception_class(status, &error)));
    }
    Ok(out)
}

/// The optimal kernel bounding box, or `None` when the kernel reports a void
/// box (no finite bounds).
pub(crate) fn optimal_box(shape: &Shape) -> Result<Option<Bounds>, KernelError> {
    optimal_box_ex(shape, true)
}

/// The optimal kernel bounding box with an explicit triangulation policy.
///
/// `measure.py` asks for the triangulation-aware box (`use_triangulation =
/// true`); `importer.py` deliberately asks for the exact B-Rep envelope
/// (`false`) so a display triangulation can never move an imported bound.
pub(crate) fn optimal_box_ex(
    shape: &Shape,
    use_triangulation: bool,
) -> Result<Option<Bounds>, KernelError> {
    let mut out = [0.0_f64; 6];
    let mut error = FfiError::default();
    // SAFETY: shape is a live handle; the out-pointer is valid for the call.
    let status = unsafe {
        ffi::dawn_cad_optimal_box_ex(
            shape.as_ptr(),
            if use_triangulation { 1 } else { 0 },
            out.as_mut_ptr(),
            &mut error,
        )
    };
    match status {
        ffi::OK => Ok(Some(
            Bounds::new([out[0], out[1], out[2]], [out[3], out[4], out[5]])
                .map_err(|bounds| KernelError::new(bounds.message()))?,
        )),
        ffi::VOID_BOX => Ok(None),
        status => Err(KernelError::new(ffi::exception_class(status, &error))),
    }
}

#[cfg(test)]
mod tests {
    use super::extract_step_datums;
    use crate::{CompileOptions, compile_json_str, step_bytes, step_shape};
    use serde_json::json;

    fn plate_with_holes_and_boss() -> crate::Shape {
        let script = json!({
            "summary": "datum extraction unit test",
            "components": [
                {
                    "name": "plate",
                    "steps": [
                        {"op": "sketch", "profile": "rectangle", "plane": "XY",
                         "width": 80.0, "height": 50.0},
                        {"op": "extrude", "length": 10.0},
                        {"op": "sketch", "profile": "circle", "plane": "XY",
                         "diameter": 6.6, "x": 10.0, "y": 10.0},
                        {"op": "pocket"},
                        {"op": "sketch", "profile": "circle", "plane": "XY",
                         "diameter": 6.6, "x": 70.0, "y": 10.0},
                        {"op": "pocket"},
                        {"op": "sketch", "profile": "circle", "plane": "XY",
                         "diameter": 6.6, "x": 10.0, "y": 40.0},
                        {"op": "pocket"},
                        {"op": "sketch", "profile": "circle", "plane": "XY",
                         "diameter": 6.6, "x": 70.0, "y": 40.0},
                        {"op": "pocket"}
                    ]
                },
                {
                    "name": "boss",
                    "steps": [
                        {"op": "sketch", "profile": "circle", "plane": "XY",
                         "diameter": 22.0},
                        {"op": "extrude", "length": 8.0}
                    ]
                }
            ],
            "assembly": [
                {"op": "place", "component": "plate"},
                {"op": "place", "component": "boss", "x": 40.0, "y": 25.0, "z": 10.0},
                {"op": "fuse", "components": ["plate", "boss"]}
            ]
        })
        .to_string();
        let compiled = compile_json_str(&script, &CompileOptions::default())
            .expect("the plate with holes and boss must compile");
        let bytes = step_bytes(&compiled.assembly_shape).expect("the plate must export to STEP");
        step_shape(&bytes).expect("the exported STEP must re-import")
    }

    #[test]
    fn extracts_exact_bores_boss_and_mounting_planes_from_step() {
        let shape = plate_with_holes_and_boss();
        let datums = extract_step_datums(&shape).expect("the imported shape must yield datums");

        let holes: Vec<_> = datums
            .cylinders
            .iter()
            .filter(|cylinder| (cylinder.diameter_mm - 6.6).abs() <= 0.05)
            .collect();
        assert_eq!(
            holes.len(),
            4,
            "the four bores must be deduplicated, not split seam halves: {:?}",
            datums.cylinders
        );
        for hole in &holes {
            assert!(hole.is_hole, "the internal bore must be flagged as a hole: {hole:?}");
            assert!(
                (hole.length_mm - 10.0).abs() <= 1e-3,
                "a through hole spans the 10 mm plate: {hole:?}"
            );
            assert!(
                hole.axis[0].abs() <= 1e-6
                    && hole.axis[1].abs() <= 1e-6
                    && (hole.axis[2] - 1.0).abs() <= 1e-6,
                "the hole axis must be canonical +Z: {hole:?}"
            );
            assert!(
                (hole.origin_mm[2] - 5.0).abs() <= 1e-3,
                "the hole origin sits at the cylindrical face midpoint: {hole:?}"
            );
        }
        for expected in [[10.0, 10.0], [70.0, 10.0], [10.0, 40.0], [70.0, 40.0]] {
            let found = holes.iter().any(|hole| {
                (hole.origin_mm[0] - expected[0]).abs() <= 1e-3
                    && (hole.origin_mm[1] - expected[1]).abs() <= 1e-3
            });
            assert!(found, "missing hole at {expected:?}: {holes:?}");
        }

        let bosses: Vec<_> = datums
            .cylinders
            .iter()
            .filter(|cylinder| (cylinder.diameter_mm - 22.0).abs() <= 0.05)
            .collect();
        assert_eq!(
            bosses.len(),
            1,
            "the boss must be extracted once: {:?}",
            datums.cylinders
        );
        let boss = bosses[0];
        assert!(!boss.is_hole, "the external boss must not be flagged as a hole: {boss:?}");
        assert!(
            (boss.origin_mm[0] - 40.0).abs() <= 1e-3
                && (boss.origin_mm[1] - 25.0).abs() <= 1e-3,
            "the boss axis must pass through (40, 25): {boss:?}"
        );
        assert!(
            (boss.origin_mm[2] - 14.0).abs() <= 1e-3,
            "the boss spans z = 10..18 so its midpoint is z = 14: {boss:?}"
        );
        assert!(
            (boss.length_mm - 8.0).abs() <= 1e-3,
            "the boss is 8 mm tall: {boss:?}"
        );
        assert!(
            boss.axis[0].abs() <= 1e-6
                && boss.axis[1].abs() <= 1e-6
                && (boss.axis[2] - 1.0).abs() <= 1e-6,
            "the boss axis must be canonical +Z: {boss:?}"
        );

        let top = datums
            .planes
            .iter()
            .find(|plane| {
                plane.normal[0].abs() <= 1e-9
                    && plane.normal[1].abs() <= 1e-9
                    && (plane.normal[2] - 1.0).abs() <= 1e-9
                    && (plane.offset_mm - 10.0).abs() <= 1e-3
            })
            .expect("the top mounting plane at z = 10 must be extracted");
        assert!(
            (top.origin_mm[2] - 10.0).abs() <= 1e-3 && top.area_mm2 > 1000.0,
            "the top plane must have outward +Z normal and a real area: {top:?}"
        );

        let bottom = datums
            .planes
            .iter()
            .find(|plane| {
                plane.normal[0].abs() <= 1e-9
                    && plane.normal[1].abs() <= 1e-9
                    && (plane.normal[2] + 1.0).abs() <= 1e-9
                    && plane.offset_mm.abs() <= 1e-3
            })
            .expect("the bottom mounting plane at z = 0 must be extracted");
        assert!(
            bottom.origin_mm[2].abs() <= 1e-3 && bottom.area_mm2 > 1000.0,
            "the bottom plane must have outward -Z normal and a real area: {bottom:?}"
        );
    }
}
