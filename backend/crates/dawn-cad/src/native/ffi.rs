//! Raw C ABI declarations for the narrow OpenCascade adapter.
//!
//! Nothing above this module sees a kernel pointer. Every function returns a
//! status code (or an opaque owned pointer) and writes a bounded exception
//! class name into [`FfiError`]. The adapter catches all C++ exceptions, so a
//! `Standard_Failure` never unwinds into Rust.

#![allow(unsafe_code)]

use std::ffi::{c_char, c_void};

pub(crate) const OK: i32 = 0;
pub(crate) const NOT_DONE: i32 = 1;
pub(crate) const NULL_RESULT: i32 = 2;
pub(crate) const EXCEPTION: i32 = 3;
pub(crate) const INVALID_ARGUMENT: i32 = 4;
pub(crate) const OVER_VERTEX: i32 = 5;
pub(crate) const OVER_TRIANGLE: i32 = 6;
pub(crate) const NO_TRIANGLES: i32 = 7;
pub(crate) const VOID_BOX: i32 = 8;
pub(crate) const NORMALS_FAILED: i32 = 9;
pub(crate) const CANCELLED: i32 = 10;

pub(crate) type CancelCallback = unsafe extern "C" fn(*mut c_void) -> i32;

pub(crate) const ERROR_MESSAGE_SIZE: usize = 1024;

/// Bounded error transport written by the C++ adapter.
#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct FfiError {
    pub code: i32,
    pub message_len: u32,
    pub message: [u8; ERROR_MESSAGE_SIZE],
}

impl Default for FfiError {
    fn default() -> Self {
        Self {
            code: OK,
            message_len: 0,
            message: [0; ERROR_MESSAGE_SIZE],
        }
    }
}

impl FfiError {
    /// The exception class name (or the adapter's static marker) as UTF-8.
    pub(crate) fn text(&self) -> String {
        let length = (self.message_len as usize).min(ERROR_MESSAGE_SIZE);
        String::from_utf8_lossy(&self.message[..length]).into_owned()
    }
}

/// Kernel measurement fields, matching the C struct layout.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct FfiMeasurement {
    pub volume: f64,
    pub area: f64,
    pub centroid: [f64; 3],
    pub min: [f64; 3],
    pub max: [f64; 3],
    pub solid_count: i64,
    pub valid: i32,
    pub reserved: i32,
}

/// Topology occurrence counts, matching the C struct layout.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct FfiTopology {
    pub solids: i64,
    pub shells: i64,
    pub faces: i64,
    pub edges: i64,
    pub vertices: i64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct FfiFeatureMeasurement {
    pub face_distance: f64,
    pub face_area: f64,
    pub face_radius: f64,
    pub edge_distance: f64,
    pub edge_length: f64,
    pub edge_radius: f64,
    pub face_index: i32,
    pub face_kind: i32,
    pub edge_index: i32,
    pub edge_kind: i32,
}
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct FfiCylinderSummary {
    pub minimum_diameter: f64,
    pub total_faces: i32,
    pub below_threshold: i32,
}

pub(crate) const MAX_STEP_CYLINDER_DATUMS: usize = 24;
pub(crate) const MAX_STEP_PLANE_DATUMS: usize = 12;

/// One cylindrical bore or boss measured from STEP B-Rep, matching C layout.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct FfiCylinderDatum {
    pub origin: [f64; 3],
    pub axis: [f64; 3],
    pub diameter: f64,
    pub length: f64,
    pub is_hole: i32,
    pub reserved: i32,
}

/// One planar mounting face measured from STEP B-Rep, matching C layout.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct FfiPlaneDatum {
    pub origin: [f64; 3],
    pub normal: [f64; 3],
    pub offset: f64,
    pub area: f64,
}

/// Fixed-size datum payload copied out of the adapter, matching C layout.
#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct FfiStepDatums {
    pub cylinder_count: u32,
    pub plane_count: u32,
    pub cylinders: [FfiCylinderDatum; MAX_STEP_CYLINDER_DATUMS],
    pub planes: [FfiPlaneDatum; MAX_STEP_PLANE_DATUMS],
}

impl Default for FfiStepDatums {
    fn default() -> Self {
        Self {
            cylinder_count: 0,
            plane_count: 0,
            cylinders: [FfiCylinderDatum::default(); MAX_STEP_CYLINDER_DATUMS],
            planes: [FfiPlaneDatum::default(); MAX_STEP_PLANE_DATUMS],
        }
    }
}

/// Publishability fields, matching the C struct layout.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct FfiPublishState {
    pub solid_count: i64,
    pub volume: f64,
    pub is_null: i32,
    pub valid: i32,
}

/// One section-cut loop as the adapter measured it, matching the C layout.
///
/// `area_measured` is 1 only when the kernel built the planar face of a simple
/// wire and measured a finite positive area. `simple` is 1 when the wire walks
/// its boundary once. The Rust layer owns the area-consistency policy and the
/// outer/hole classification.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct FfiSectionLoopInfo {
    pub point_count: i64,
    pub length: f64,
    pub area: f64,
    pub area_measured: i32,
    pub simple: i32,
    pub reserved: i32,
}

#[link(name = "TKFillet", kind = "dylib")]
unsafe extern "C" {
    pub(crate) fn dawn_cad_occt_version() -> *const c_char;
    pub(crate) fn dawn_cad_set_cancel_callback(
        callback: Option<CancelCallback>,
        context: *mut c_void,
    );
    pub(crate) fn dawn_cad_helix_thread(
        diameter: f64,
        pitch: f64,
        length: f64,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_coil_spring(
        diameter: f64,
        width: f64,
        pitch: f64,
        length: f64,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;

    pub(crate) fn dawn_cad_shape_new_null(error: *mut FfiError) -> *mut c_void;
    pub(crate) fn dawn_cad_shape_copy(handle: *const c_void, error: *mut FfiError) -> *mut c_void;
    pub(crate) fn dawn_cad_shape_free(handle: *mut c_void);
    pub(crate) fn dawn_cad_shape_is_null(handle: *const c_void) -> i32;
    pub(crate) fn dawn_cad_shape_solid_count(handle: *const c_void, error: *mut FfiError) -> i64;
    pub(crate) fn dawn_cad_shape_is_valid(
        handle: *const c_void,
        out: *mut i32,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_shape_publish_state(
        handle: *const c_void,
        out: *mut FfiPublishState,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_shape_volume(
        handle: *const c_void,
        out: *mut f64,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_shape_distance(
        left: *const c_void,
        right: *const c_void,
        out: *mut f64,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_feature_at(
        handle: *const c_void,
        x: f64,
        y: f64,
        z: f64,
        out: *mut FfiFeatureMeasurement,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_cylinders(
        handle: *const c_void,
        threshold: f64,
        out: *mut FfiCylinderSummary,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_extract_step_datums(
        handle: *const c_void,
        out: *mut FfiStepDatums,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_shape_topology(
        handle: *const c_void,
        out: *mut FfiTopology,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_shape_measure(
        handle: *const c_void,
        out: *mut FfiMeasurement,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_optimal_box_ex(
        handle: *const c_void,
        use_triangulation: i32,
        out: *mut f64,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_shape_y_midpoint(
        handle: *const c_void,
        out: *mut f64,
        error: *mut FfiError,
    ) -> i32;

    pub(crate) fn dawn_cad_hlr_views(
        handle: *const c_void,
        direction: *const f64,
        u_axis: *const f64,
        tolerance: f64,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_drawing_line_count(drawing: *const c_void, hidden: i32) -> i64;
    pub(crate) fn dawn_cad_drawing_point_count(
        drawing: *const c_void,
        hidden: i32,
        line: i64,
    ) -> i64;
    pub(crate) fn dawn_cad_drawing_is_closed(drawing: *const c_void, hidden: i32, line: i64)
    -> i32;
    pub(crate) fn dawn_cad_drawing_copy_points(
        drawing: *const c_void,
        hidden: i32,
        line: i64,
        destination: *mut f64,
        capacity: usize,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_drawing_free(drawing: *mut c_void);

    pub(crate) fn dawn_cad_section_create(
        handle: *const c_void,
        normal: *const f64,
        offset: f64,
        u_axis: *const f64,
        v_axis: *const f64,
        tolerance: f64,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_section_loop_count(section: *const c_void) -> i64;
    pub(crate) fn dawn_cad_section_loop_info(
        section: *const c_void,
        index: i64,
        out: *mut FfiSectionLoopInfo,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_section_loop_copy_points(
        section: *const c_void,
        index: i64,
        destination: *mut f64,
        capacity: usize,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_section_net_area(
        section: *const c_void,
        outer: i64,
        holes: *const i64,
        hole_count: usize,
        out: *mut f64,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_section_free(section: *mut c_void);

    pub(crate) fn dawn_cad_polygon_face(
        points: *const f64,
        count: i32,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_circle_face(
        cx: f64,
        cy: f64,
        cz: f64,
        nx: f64,
        ny: f64,
        nz: f64,
        radius: f64,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_prism(
        face: *const c_void,
        dx: f64,
        dy: f64,
        dz: f64,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_revolve_y(
        face: *const c_void,
        radians: f64,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_revolve_z(
        face: *const c_void,
        radians: f64,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_boolean_cut(
        left: *const c_void,
        right: *const c_void,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_boolean_fuse(
        left: *const c_void,
        right: *const c_void,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    #[allow(dead_code)]
    pub(crate) fn dawn_cad_boolean_common(
        left: *const c_void,
        right: *const c_void,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_fillet_all_edges(
        handle: *const c_void,
        radius: f64,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_chamfer_all_edges(
        handle: *const c_void,
        distance: f64,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_compound(
        shapes: *const *const c_void,
        count: usize,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_translate(
        handle: *const c_void,
        dx: f64,
        dy: f64,
        dz: f64,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;

    pub(crate) fn dawn_cad_place(
        handle: *const c_void,
        dx: f64,
        dy: f64,
        dz: f64,
        rx: f64,
        ry: f64,
        rz: f64,
        out: *mut *mut c_void,
        error: *mut FfiError,
    ) -> i32;

    pub(crate) fn dawn_cad_mesh_create(
        handle: *const c_void,
        deflection: f64,
        angular_deflection: f64,
        parallel: i32,
        max_vertices: i64,
        max_triangles: i64,
        error: *mut FfiError,
    ) -> *mut c_void;
    pub(crate) fn dawn_cad_mesh_create_view(
        handle: *const c_void,
        deflection: f64,
        angular_deflection: f64,
        parallel: i32,
        max_vertices: i64,
        max_triangles: i64,
        skipped: *mut i64,
        error: *mut FfiError,
    ) -> *mut c_void;
    pub(crate) fn dawn_cad_mesh_vertex_count(mesh: *const c_void) -> i64;
    pub(crate) fn dawn_cad_mesh_triangle_count(mesh: *const c_void) -> i64;
    pub(crate) fn dawn_cad_mesh_copy(
        mesh: *const c_void,
        positions: *mut f64,
        positions_len: usize,
        normals: *mut f64,
        normals_len: usize,
        indices: *mut u32,
        indices_len: usize,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_mesh_free(mesh: *mut c_void);

    pub(crate) fn dawn_cad_buffer_size(buffer: *const c_void) -> i64;
    pub(crate) fn dawn_cad_buffer_copy(
        buffer: *const c_void,
        destination: *mut u8,
        capacity: usize,
        error: *mut FfiError,
    ) -> i32;
    pub(crate) fn dawn_cad_buffer_free(buffer: *mut c_void);
    pub(crate) fn dawn_cad_step_export(handle: *const c_void, error: *mut FfiError) -> *mut c_void;
    pub(crate) fn dawn_cad_step_export_named(
        names: *const *const std::ffi::c_char,
        shapes: *const *const c_void,
        count: usize,
        error: *mut FfiError,
    ) -> *mut c_void;
    pub(crate) fn dawn_cad_step_import(
        data: *const u8,
        length: usize,
        error: *mut FfiError,
    ) -> *mut c_void;
}

/// The linked OpenCascade version, owned as a Rust string.
pub(crate) fn occt_version() -> String {
    // SAFETY: the adapter returns a pointer to a static compile-time string
    // literal; it is never freed and remains valid for the process lifetime.
    let pointer = unsafe { dawn_cad_occt_version() };
    if pointer.is_null() {
        return "unknown".to_owned();
    }
    // SAFETY: `pointer` is a valid NUL-terminated static string.
    unsafe { std::ffi::CStr::from_ptr(pointer) }
        .to_string_lossy()
        .into_owned()
}

/// RAII guard wiring a cooperative [`crate::CancelCheck`] callback into OCCT's
/// `Message_ProgressIndicator::UserBreak()` for the current thread.
pub(crate) struct CancelGuard {
    _private: (),
}

unsafe extern "C" fn cancel_trampoline(context: *mut c_void) -> i32 {
    if context.is_null() {
        return 0;
    }
    // SAFETY: `context` points to a live `&dyn CancelCheck` fat-pointer box
    // for the lifetime of `CancelGuard`, which clears the callback on drop.
    let check = unsafe { &*(context as *const &dyn crate::CancelCheck) };
    if check.is_cancelled() { 1 } else { 0 }
}

/// Run `action` with `cancel` installed as the active OCCT `UserBreak()` hook.
pub(crate) fn with_cancel_check<R>(
    cancel: Option<&dyn crate::CancelCheck>,
    action: impl FnOnce() -> R,
) -> R {
    let Some(check) = cancel else {
        return action();
    };
    let boxed: Box<&dyn crate::CancelCheck> = Box::new(check);
    let raw = Box::into_raw(boxed) as *mut c_void;
    struct Reset(*mut c_void);
    impl Drop for Reset {
        fn drop(&mut self) {
            // SAFETY: clears thread-local hook before freeing the context box.
            unsafe {
                dawn_cad_set_cancel_callback(None, std::ptr::null_mut());
                let _ = Box::from_raw(self.0 as *mut &dyn crate::CancelCheck);
            }
        }
    }
    let _reset = Reset(raw);
    // SAFETY: `raw` remains valid until `_reset` drops after `action()` returns.
    unsafe {
        dawn_cad_set_cancel_callback(Some(cancel_trampoline), raw);
    }
    let _guard = CancelGuard { _private: () };
    action()
}

/// Map a status to an exception class name, for the `EXCEPTION` status only.
pub(crate) fn exception_class(status: i32, error: &FfiError) -> String {
    if status == EXCEPTION {
        let text = error.text();
        if text.is_empty() {
            "unknown".to_owned()
        } else {
            text
        }
    } else {
        "invalid argument".to_owned()
    }
}
