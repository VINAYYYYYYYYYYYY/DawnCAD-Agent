//! Honest local static structural FEA through Gmsh and CalculiX.
//!
//! Every number this module returns is measured by a real `gmsh` run and a
//! real `ccx` solve. When either executable is missing the solver is reported
//! unavailable and no stress, displacement or mesh figures are invented.

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::process::Command as AsyncCommand;

use crate::calc::{CalcRequest, evaluate as evaluate_calc};

/// The solver id published on the wire.
pub const ANALYSIS_SOLVER_ID: &str = "calculix";
/// The solver name published on the wire.
pub const ANALYSIS_SOLVER_NAME: &str = "CalculiX + Gmsh (local)";
/// The honest refusal when either local executable is missing.
pub const SOLVER_UNAVAILABLE_REASON: &str = "gmsh and ccx executables were not found on PATH; install gmsh and calculix-ccx or set DAWN_CAD_GMSH_BIN / DAWN_CAD_CCX_BIN";

const STAGE_TIMEOUT: Duration = Duration::from_secs(60);
const VALID_FACES: [&str; 6] = ["min_x", "max_x", "min_y", "max_y", "min_z", "max_z"];
const STAGE_DEFINITIONS: [(&str, &str); 5] = [
    ("step_load", "Load STEP artifact"),
    ("gmsh_mesh", "Gmsh tetrahedral mesh"),
    ("boundary_setup", "Boundary condition setup"),
    ("calculix_solve", "CalculiX solve"),
    ("post_process", "Post-processing"),
];
const VALID_ANALYSIS_TYPES: [&str; 5] = [
    "static_structural",
    "modal",
    "buckling",
    "thermal",
    "fatigue",
];
const MAX_SURFACE_TRIANGLES: usize = 30_000;
const SOLVER_LOG_LIMIT: usize = 2_000;

/// One deterministic Gmsh + CalculiX attempt configuration used by the
/// self-healing solver auto-repair loop.
#[derive(Clone, Copy, Debug, PartialEq)]
struct SolverAttemptStrategy {
    id: &'static str,
    label: &'static str,
    mesh_scale: f64,
    element_order: u8,
    face_tol_fraction: f64,
}

const SOLVER_ATTEMPT_STRATEGIES: [SolverAttemptStrategy; 3] = [
    SolverAttemptStrategy {
        id: "standard",
        label: "Standard C3D10 mesh",
        mesh_scale: 1.0,
        element_order: 2,
        face_tol_fraction: 0.02,
    },
    SolverAttemptStrategy {
        id: "refined_mesh",
        label: "Auto-Repair 1 — Refined Mesh + Wider Face Band",
        mesh_scale: 0.65,
        element_order: 2,
        face_tol_fraction: 0.05,
    },
    SolverAttemptStrategy {
        id: "linear_c3d4",
        label: "Auto-Repair 2 — Linear C3D4 Robust Fallback",
        mesh_scale: 0.85,
        element_order: 1,
        face_tol_fraction: 0.06,
    },
];

fn solver_attempt_strategies() -> &'static [SolverAttemptStrategy; 3] {
    &SOLVER_ATTEMPT_STRATEGIES
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AnalysisSolverRecord {
    pub id: String,
    pub name: String,
    pub available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub capabilities: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AnalysisRunRequest {
    pub design_id: String,
    #[serde(default = "default_analysis_type")]
    pub analysis_type: String,
    #[serde(default = "default_material")]
    pub material: String,
    #[serde(default = "default_fixed_face")]
    pub fixed_face: String,
    #[serde(default = "default_load_face")]
    pub load_face: String,
    #[serde(default = "default_load_n")]
    pub load_n: f64,
    #[serde(default = "default_load_dir")]
    pub load_direction: [f64; 3],
    #[serde(default = "default_target_sf")]
    pub target_safety_factor: f64,
    #[serde(default)]
    pub mesh_size_mm: Option<f64>,
    /// Modal: number of eigenmodes to extract, default 6 and clamped to 1..=12.
    #[serde(default)]
    pub num_modes: Option<u32>,
    /// Modal: optional operating frequency for the 25% resonance avoidance check.
    #[serde(default)]
    pub operating_freq_hz: Option<f64>,
    /// Thermal: fixed-face temperature in degrees Celsius, default 25.0.
    #[serde(default)]
    pub ambient_temp_c: Option<f64>,
    /// Thermal: heat input on load_face in watts, default 15.0.
    #[serde(default)]
    pub heat_load_w: Option<f64>,
    /// Thermal: optional pass/fail ceiling; defaults to material service temperature.
    #[serde(default)]
    pub max_temp_c: Option<f64>,
    /// Fatigue: stress ratio sigma_min / sigma_max, default 0.0, clamped -1.0..=0.9.
    #[serde(default)]
    pub stress_ratio_r: Option<f64>,
    /// Fatigue: target design life in cycles, default 1_000_000.
    #[serde(default)]
    pub target_cycles: Option<u64>,
}

fn default_analysis_type() -> String {
    "static_structural".to_owned()
}

fn default_material() -> String {
    "6061-T6".to_owned()
}

fn default_fixed_face() -> String {
    "min_z".to_owned()
}

fn default_load_face() -> String {
    "max_z".to_owned()
}

fn default_load_n() -> f64 {
    0.0
}

fn default_load_dir() -> [f64; 3] {
    [0.0, 0.0, -1.0]
}

fn default_target_sf() -> f64 {
    2.0
}

/// One timed stage of the local analysis pipeline shown to the UI.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AnalysisStageTrace {
    pub id: String,
    pub label: String,
    pub status: String,
    pub elapsed_ms: u64,
    pub detail: String,
}

/// One natural frequency extracted from a CalculiX eigenmode solve.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ModalModeRecord {
    pub mode: u32,
    pub frequency_hz: f64,
}

/// Exterior-surface scalar contour field for 3D visualisation.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AnalysisSurfaceField {
    pub field_name: String,
    pub unit: String,
    pub min_value: f64,
    pub max_value: f64,
    pub peak_location_mm: [f64; 3],
    pub positions: Vec<f32>,
    pub indices: Vec<u32>,
    pub values: Vec<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub displacements: Option<Vec<f32>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AnalysisRunResult {
    pub solver: String,
    pub solver_version: Option<String>,
    pub design_id: String,
    #[serde(default = "default_analysis_type")]
    pub analysis_type: String,
    pub material: String,
    pub status: String,
    pub passed: bool,
    pub target_safety_factor: f64,
    pub max_von_mises_mpa: Option<f64>,
    pub max_displacement_mm: Option<f64>,
    pub safety_factor: Option<f64>,
    pub yield_strength_mpa: Option<f64>,
    pub node_count: Option<u64>,
    pub element_count: Option<u64>,
    pub elapsed_ms: u64,
    pub summary: String,
    #[serde(default)]
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision_prompt: Option<String>,
    #[serde(default)]
    pub stages: Vec<AnalysisStageTrace>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solver_log_excerpt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peak_location_mm: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fixed_node_count: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load_node_count: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<AnalysisSurfaceField>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modes: Option<Vec<ModalModeRecord>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub natural_frequency_hz: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buckling_load_factor: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub critical_load_n: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_temp_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_temp_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delta_t_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_temp_limit_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fatigue_safety_factor: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub endurance_limit_mpa: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimated_cycles: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub infinite_life: Option<bool>,
}

/// Material properties resolved through the shared handbook table.
#[derive(Clone, Debug, PartialEq)]
pub struct MaterialProperties {
    pub name: String,
    pub e_mpa: f64,
    pub nu: f64,
    pub yield_mpa: f64,
    pub density_g_cm3: f64,
    pub uts_mpa: f64,
    pub k_w_mk: f64,
    pub max_service_temp_c: f64,
}

/// Result of the Goodman/Basquin high-cycle fatigue assessment.
#[derive(Clone, Debug, PartialEq)]
pub struct FatigueAssessment {
    pub sigma_max_mpa: f64,
    pub sigma_min_mpa: f64,
    pub sigma_amplitude_mpa: f64,
    pub sigma_mean_mpa: f64,
    pub equivalent_reversed_mpa: f64,
    pub endurance_limit_mpa: f64,
    pub fatigue_safety_factor: f64,
    pub estimated_cycles: Option<u64>,
    pub infinite_life: bool,
}

/// Full nodal result fields extracted from a CalculiX `.frd` file.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct FrdFields {
    pub displacements: HashMap<u64, [f64; 3]>,
    pub stresses: HashMap<u64, f64>,
    pub temperatures: HashMap<u64, f64>,
}

/// A request that passed every validation check, with a normalised load
/// direction and resolved material properties.
#[derive(Clone, Debug, PartialEq)]
pub struct ValidatedAnalysisRequest {
    pub design_id: String,
    pub analysis_type: String,
    pub material: MaterialProperties,
    pub fixed_face: String,
    pub load_face: String,
    pub load_n: f64,
    pub load_direction: [f64; 3],
    pub target_safety_factor: f64,
    pub mesh_size_mm: Option<f64>,
    pub num_modes: u32,
    pub operating_freq_hz: Option<f64>,
    pub ambient_temp_c: f64,
    pub heat_load_w: f64,
    pub max_temp_c: Option<f64>,
    pub stress_ratio_r: f64,
    pub target_cycles: u64,
}

#[derive(Clone, Debug)]
struct ResolvedSolvers {
    gmsh: PathBuf,
    ccx: PathBuf,
}

fn thermal_properties(canonical: &str) -> (f64, f64) {
    match canonical {
        "6061-T6" => (167.0, 150.0),
        "7075-T6" => (130.0, 120.0),
        "1018" => (51.9, 400.0),
        "4140" => (42.6, 450.0),
        "304" => (16.2, 800.0),
        "316L" => (16.3, 800.0),
        "C93200" => (59.0, 230.0),
        "Ti-6Al-4V" => (6.7, 400.0),
        "PLA" => (0.13, 55.0),
        "PETG" => (0.19, 70.0),
        "ABS" => (0.17, 85.0),
        "PA12" => (0.25, 100.0),
        "POM" => (0.31, 90.0),
        _ => (50.0, 150.0),
    }
}

fn is_aluminium_or_polymer(canonical: &str) -> bool {
    matches!(
        canonical,
        "6061-T6" | "7075-T6" | "PLA" | "PETG" | "ABS" | "PA12" | "POM"
    )
}

fn material_properties(name: &str) -> Result<MaterialProperties, String> {
    let lookup = CalcRequest::MaterialLookup {
        material: name.to_owned(),
    };
    let result = evaluate_calc(&lookup)?;
    let value = |label: &str| {
        result
            .outputs
            .iter()
            .find(|item| item.label == label)
            .map(|item| item.value.as_str())
    };
    let canonical = value("Canonical grade")
        .ok_or_else(|| "the material lookup returned no canonical grade".to_owned())?;
    let e_gpa: f64 = value("Young's modulus (E)")
        .and_then(|text| text.parse().ok())
        .ok_or_else(|| "the material lookup returned no Young's modulus".to_owned())?;
    let nu: f64 = value("Poisson's ratio (ν)")
        .and_then(|text| text.parse().ok())
        .ok_or_else(|| "the material lookup returned no Poisson's ratio".to_owned())?;
    let yield_mpa: f64 = value("Yield strength")
        .and_then(|text| text.parse().ok())
        .ok_or_else(|| "the material lookup returned no yield strength".to_owned())?;
    let density_g_cm3: f64 = value("Density")
        .and_then(|text| text.parse().ok())
        .ok_or_else(|| "the material lookup returned no density".to_owned())?;
    let uts_mpa: f64 = value("Ultimate tensile strength")
        .and_then(|text| text.parse().ok())
        .ok_or_else(|| "the material lookup returned no ultimate tensile strength".to_owned())?;
    let (k_w_mk, max_service_temp_c) = thermal_properties(canonical);
    let e_mpa = e_gpa * 1000.0;
    if !e_mpa.is_finite()
        || e_mpa <= 0.0
        || !nu.is_finite()
        || !yield_mpa.is_finite()
        || yield_mpa <= 0.0
        || !density_g_cm3.is_finite()
        || density_g_cm3 <= 0.0
        || !uts_mpa.is_finite()
        || uts_mpa <= 0.0
    {
        return Err(format!("material '{name}' has unusable elastic properties"));
    }
    Ok(MaterialProperties {
        name: canonical.to_owned(),
        e_mpa,
        nu,
        yield_mpa,
        density_g_cm3,
        uts_mpa,
        k_w_mk,
        max_service_temp_c,
    })
}

/// Validate the analysis request and normalise its load direction.
///
/// # Errors
///
/// Returns a human-readable message for an invalid design id, face selection,
/// load, target safety factor, mesh size or material.
pub fn validate_run_request(
    request: &AnalysisRunRequest,
) -> Result<ValidatedAnalysisRequest, String> {
    if !crate::schemas::valid_design_id(&request.design_id) {
        return Err("design_id must be a 64-character lowercase sha256 hex digest".to_owned());
    }
    let analysis_type = request.analysis_type.trim();
    if !VALID_ANALYSIS_TYPES.contains(&analysis_type) {
        return Err(format!(
            "analysis_type must be one of {}",
            VALID_ANALYSIS_TYPES.join(", ")
        ));
    }
    if !VALID_FACES.contains(&request.fixed_face.as_str()) {
        return Err(format!(
            "fixed_face must be one of {}",
            VALID_FACES.join(", ")
        ));
    }
    let modal = analysis_type == "modal";
    let thermal = analysis_type == "thermal";
    if !modal {
        if !VALID_FACES.contains(&request.load_face.as_str()) {
            return Err(format!(
                "load_face must be one of {}",
                VALID_FACES.join(", ")
            ));
        }
        if request.fixed_face == request.load_face {
            return Err("fixed_face and load_face must be different boundary faces".to_owned());
        }
    }
    let direction = request.load_direction;
    let mut norm = 0.0;
    if !modal && !thermal {
        if !request.load_n.is_finite() || request.load_n <= 0.0 || request.load_n > 1e7 {
            return Err("load_n must be a finite positive force no greater than 1e7 N".to_owned());
        }
        if direction.iter().any(|component| !component.is_finite()) {
            return Err("load_direction components must be finite numbers".to_owned());
        }
        norm =
            (direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2])
                .sqrt();
        if !norm.is_finite() || norm <= 0.0 {
            return Err("load_direction must be a non-zero finite vector".to_owned());
        }
    } else if direction.iter().all(|component| component.is_finite()) {
        norm =
            (direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2])
                .sqrt();
        if !norm.is_finite() {
            norm = 0.0;
        }
    }
    if !request.target_safety_factor.is_finite()
        || !(0.5..=20.0).contains(&request.target_safety_factor)
    {
        return Err("target_safety_factor must be between 0.5 and 20.0".to_owned());
    }
    if let Some(size) = request.mesh_size_mm {
        if !size.is_finite() || !(0.2..=1000.0).contains(&size) {
            return Err(
                "mesh_size_mm must be a finite size between 0.2 and 1000.0 millimetres".to_owned(),
            );
        }
    }
    let num_modes = request.num_modes.unwrap_or(6).clamp(1, 12);
    if let Some(frequency) = request.operating_freq_hz {
        if !frequency.is_finite() || frequency < 0.0 {
            return Err("operating_freq_hz must be a finite non-negative frequency".to_owned());
        }
    }
    let ambient_temp_c = request.ambient_temp_c.unwrap_or(25.0);
    let heat_load_w = request.heat_load_w.unwrap_or(15.0);
    if thermal {
        if !ambient_temp_c.is_finite() || !(-200.0..=1500.0).contains(&ambient_temp_c) {
            return Err("ambient_temp_c must be between -200.0 and 1500.0 °C".to_owned());
        }
        if !heat_load_w.is_finite() || !(0.001..=1_000_000.0).contains(&heat_load_w) {
            return Err("heat_load_w must be between 0.001 and 1000000.0 W".to_owned());
        }
        if let Some(limit) = request.max_temp_c {
            if !limit.is_finite() || !(-100.0..=3000.0).contains(&limit) {
                return Err("max_temp_c must be between -100.0 and 3000.0 °C".to_owned());
            }
            if limit <= ambient_temp_c {
                return Err("max_temp_c must be greater than ambient_temp_c".to_owned());
            }
        }
    } else if let Some(limit) = request.max_temp_c {
        if !limit.is_finite() || !(-100.0..=3000.0).contains(&limit) {
            return Err("max_temp_c must be between -100.0 and 3000.0 °C".to_owned());
        }
    }
    let stress_ratio_r = match request.stress_ratio_r {
        Some(value) => {
            if !value.is_finite() {
                return Err("stress_ratio_r must be a finite number".to_owned());
            }
            value.clamp(-1.0, 0.9)
        }
        None => 0.0,
    };
    let target_cycles = request.target_cycles.unwrap_or(1_000_000);
    if target_cycles == 0 {
        return Err("target_cycles must be at least 1".to_owned());
    }
    let material = material_properties(&request.material)?;
    let normalized_direction = if norm > 0.0 {
        [
            direction[0] / norm,
            direction[1] / norm,
            direction[2] / norm,
        ]
    } else {
        [0.0, 0.0, 0.0]
    };
    Ok(ValidatedAnalysisRequest {
        design_id: request.design_id.clone(),
        analysis_type: analysis_type.to_owned(),
        material,
        fixed_face: request.fixed_face.clone(),
        load_face: request.load_face.clone(),
        load_n: request.load_n,
        load_direction: normalized_direction,
        target_safety_factor: request.target_safety_factor,
        mesh_size_mm: request.mesh_size_mm,
        num_modes,
        operating_freq_hz: request.operating_freq_hz,
        ambient_temp_c,
        heat_load_w,
        max_temp_c: request.max_temp_c,
        stress_ratio_r,
        target_cycles,
    })
}

fn is_executable(path: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let path_env = std::env::var_os("PATH")?;
    for directory in std::env::split_paths(&path_env) {
        let candidate = directory.join(name);
        if is_executable(&candidate) {
            return Some(candidate);
        }
    }
    None
}

fn resolve_binary(env_var: &str, names: &[&str]) -> Option<PathBuf> {
    if let Ok(value) = std::env::var(env_var) {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            let candidate = PathBuf::from(trimmed);
            if is_executable(&candidate) {
                return Some(candidate);
            }
            if !trimmed.contains(std::path::MAIN_SEPARATOR)
                && let Some(found) = find_on_path(trimmed)
            {
                return Some(found);
            }
        }
    }
    names.iter().find_map(|name| find_on_path(name))
}

fn resolve_solver_paths() -> Option<ResolvedSolvers> {
    let gmsh = resolve_binary("DAWN_CAD_GMSH_BIN", &["gmsh"])?;
    let ccx = resolve_binary("DAWN_CAD_CCX_BIN", &["ccx", "ccx_2.21", "ccx_2.22"])?;
    Some(ResolvedSolvers { gmsh, ccx })
}

async fn command_first_line(path: &Path, args: &[&str]) -> Option<String> {
    let mut command = AsyncCommand::new(path);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_millis(1_500), command.output())
        .await
        .ok()?
        .ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let text = if stdout.trim().is_empty() {
        stderr
    } else {
        stdout
    };
    let first = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    let cleaned: String = first.chars().take(120).collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

async fn probe_version(path: &Path, candidates: &[&[&str]]) -> Option<String> {
    for args in candidates {
        if let Some(line) = command_first_line(path, args).await {
            return Some(line);
        }
    }
    None
}

async fn solver_version_string(paths: &ResolvedSolvers) -> Option<String> {
    let gmsh = probe_version(&paths.gmsh, &[&["--version"], &["-version"]])
        .await
        .map(|line| format!("gmsh {line}"));
    let ccx = probe_version(&paths.ccx, &[&["-version"], &["-v"], &["--version"]])
        .await
        .map(|line| format!("ccx {line}"));
    match (gmsh, ccx) {
        (Some(gmsh), Some(ccx)) => Some(format!("{gmsh} ({ccx})").chars().take(180).collect()),
        (Some(gmsh), None) => Some(gmsh.chars().take(180).collect()),
        (None, Some(ccx)) => Some(ccx.chars().take(180).collect()),
        (None, None) => None,
    }
}

async fn build_solver_record(paths: Option<ResolvedSolvers>) -> AnalysisSolverRecord {
    let capabilities = VALID_ANALYSIS_TYPES
        .iter()
        .map(|mode| (*mode).to_owned())
        .collect();
    match paths {
        Some(paths) => AnalysisSolverRecord {
            id: ANALYSIS_SOLVER_ID.to_owned(),
            name: ANALYSIS_SOLVER_NAME.to_owned(),
            available: true,
            version: solver_version_string(&paths).await,
            reason: None,
            capabilities,
        },
        None => AnalysisSolverRecord {
            id: ANALYSIS_SOLVER_ID.to_owned(),
            name: ANALYSIS_SOLVER_NAME.to_owned(),
            available: false,
            version: None,
            reason: Some(SOLVER_UNAVAILABLE_REASON.to_owned()),
            capabilities,
        },
    }
}

/// Probe the honest availability of the local Gmsh + CalculiX solver.
#[must_use]
pub async fn probe_analysis_solvers() -> Vec<AnalysisSolverRecord> {
    vec![build_solver_record(resolve_solver_paths()).await]
}

fn split_tokens(line: &str) -> Vec<&str> {
    line.split(|character: char| character == ',' || character.is_whitespace())
        .filter(|token| !token.is_empty())
        .collect()
}

/// Parse the nodal coordinates from a Gmsh Abaqus/CalculiX `.inp` mesh.
#[must_use]
pub fn parse_gmsh_inp_nodes(inp: &str) -> Vec<(u64, [f64; 3])> {
    let mut nodes = Vec::new();
    let mut in_nodes = false;
    for raw in inp.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with("**") {
            continue;
        }
        if line.starts_with('*') {
            let upper = line.to_ascii_uppercase();
            in_nodes =
                upper == "*NODE" || upper.starts_with("*NODE,") || upper.starts_with("*NODE ");
            continue;
        }
        if !in_nodes {
            continue;
        }
        let tokens = split_tokens(line);
        if tokens.len() < 4 {
            continue;
        }
        let Ok(id) = tokens[0].parse::<u64>() else {
            continue;
        };
        let (Ok(x), Ok(y), Ok(z)) = (
            tokens[1].parse::<f64>(),
            tokens[2].parse::<f64>(),
            tokens[3].parse::<f64>(),
        ) else {
            continue;
        };
        if x.is_finite() && y.is_finite() && z.is_finite() {
            nodes.push((id, [x, y, z]));
        }
    }
    nodes
}

fn c3d_expected_node_count(element_type: &str) -> Option<usize> {
    match element_type {
        "C3D4" => Some(4),
        "C3D6" => Some(6),
        "C3D8" => Some(8),
        "C3D10" => Some(10),
        "C3D15" => Some(15),
        "C3D20" => Some(20),
        _ => None,
    }
}

fn valid_c3d_connectivity(element_type: &str, nodes: &[u64]) -> bool {
    if !element_type.starts_with("C3D") || nodes.is_empty() {
        return false;
    }
    match c3d_expected_node_count(element_type) {
        Some(expected) => nodes.len() == expected,
        None => nodes.len() >= 4,
    }
}

/// Parse only the 3D continuum solid (`C3D*`) element blocks from a Gmsh
/// Abaqus/CalculiX `.inp` mesh, grouped by element type in first-seen order.
///
/// Gmsh also emits 1D beam (`T3D2`) and 2D shell/boundary (`CPS3`, `S3`, `S4`)
/// element blocks in the same file. Those are silently skipped: a CalculiX
/// solid deck must not mix them into the `C3D*` solid section. Multi-line
/// Abaqus/CalculiX continuation records (a data line ending in `,`) are joined
/// so quadratic solids such as `C3D10` and `C3D20` keep their full node list.
pub struct GmshElementBlock {
    pub element_type: String,
    pub elements: Vec<(u64, Vec<u64>)>,
}

fn parse_gmsh_inp_elements(inp: &str) -> Vec<GmshElementBlock> {
    let mut blocks: Vec<GmshElementBlock> = Vec::new();
    let mut current_block: Option<usize> = None;
    let mut current_type: Option<String> = None;
    let mut pending: Option<(u64, Vec<u64>)> = None;

    let finalize = |pending: &mut Option<(u64, Vec<u64>)>,
                    block_index: Option<usize>,
                    element_type: &str,
                    blocks: &mut Vec<GmshElementBlock>| {
        if let Some((id, nodes)) = pending.take()
            && let Some(index) = block_index
            && valid_c3d_connectivity(element_type, &nodes)
        {
            blocks[index].elements.push((id, nodes));
        }
    };

    for raw in inp.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with("**") {
            continue;
        }
        if line.starts_with('*') {
            if let (Some(block_index), Some(element_type)) =
                (current_block, current_type.as_deref())
            {
                finalize(&mut pending, Some(block_index), element_type, &mut blocks);
            }
            pending = None;
            let upper = line.to_ascii_uppercase();
            if upper.starts_with("*ELEMENT") {
                let kind = upper
                    .find("TYPE=")
                    .map(|position| &upper[position + 5..])
                    .and_then(|rest| {
                        rest.split(|character: char| character == ',' || character.is_whitespace())
                            .next()
                    })
                    .filter(|kind| !kind.is_empty());
                if let Some(kind) = kind
                    && kind.starts_with("C3D")
                {
                    let index = blocks
                        .iter()
                        .position(|block| block.element_type == kind)
                        .unwrap_or_else(|| {
                            blocks.push(GmshElementBlock {
                                element_type: kind.to_owned(),
                                elements: Vec::new(),
                            });
                            blocks.len() - 1
                        });
                    current_block = Some(index);
                    current_type = Some(kind.to_owned());
                } else {
                    current_block = None;
                    current_type = None;
                }
            } else {
                current_block = None;
                current_type = None;
            }
            continue;
        }
        let (Some(block_index), Some(element_type)) = (current_block, current_type.as_deref())
        else {
            continue;
        };
        let tokens = split_tokens(line);
        if tokens.is_empty() {
            continue;
        }
        let continues = line.ends_with(',');
        if let Some((_, nodes)) = pending.as_mut() {
            let mut valid = true;
            for token in &tokens {
                match token.parse::<u64>() {
                    Ok(node) => nodes.push(node),
                    Err(_) => {
                        valid = false;
                        break;
                    }
                }
            }
            if !valid {
                pending = None;
                continue;
            }
            if !continues {
                finalize(&mut pending, Some(block_index), element_type, &mut blocks);
            }
            continue;
        }
        let Ok(id) = tokens[0].parse::<u64>() else {
            continue;
        };
        let mut nodes = Vec::with_capacity(tokens.len().saturating_sub(1));
        let mut valid = true;
        for token in &tokens[1..] {
            match token.parse::<u64>() {
                Ok(node) => nodes.push(node),
                Err(_) => {
                    valid = false;
                    break;
                }
            }
        }
        if !valid {
            continue;
        }
        if continues {
            pending = Some((id, nodes));
        } else if valid_c3d_connectivity(element_type, &nodes) {
            blocks[block_index].elements.push((id, nodes));
        }
    }
    if let (Some(block_index), Some(element_type)) = (current_block, current_type.as_deref()) {
        finalize(&mut pending, Some(block_index), element_type, &mut blocks);
    }
    blocks
}

/// Whether a STEP filename is a plain safe base name with no directory, quote,
/// newline or control characters.
fn is_plain_step_filename(step_filename: &str) -> bool {
    !step_filename.is_empty()
        && step_filename.len() <= 128
        && step_filename != "."
        && step_filename != ".."
        && !step_filename.starts_with('.')
        && !step_filename.contains("..")
        && step_filename.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
        })
}

/// Build the Gmsh OpenCASCADE wrapper that imports one or more touching solids
/// and imprints them into a conformal mesh with `BooleanFragments` + `Coherence`.
///
/// # Panics
///
/// Panics when `step_filename` is not a plain safe filename such as `model.step`.
#[must_use]
pub fn build_gmsh_geo_script(step_filename: &str) -> String {
    assert!(
        is_plain_step_filename(step_filename),
        "step_filename must be a plain safe filename such as \"model.step\""
    );
    format!(
        "SetFactory(\"OpenCASCADE\");\nv() = ShapeFromFile(\"{step_filename}\");\nIf (#v() > 1)\n  BooleanFragments{{ Volume{{:}}; Delete; }}{{}}\nEndIf\nCoherence;\n"
    )
}

/// Build undirected node adjacency across every retained 3D `C3D*` element.
fn element_node_adjacency(elements: &[GmshElementBlock]) -> HashMap<u64, Vec<u64>> {
    let mut adjacency: HashMap<u64, Vec<u64>> = HashMap::new();
    for block in elements {
        if !block.element_type.starts_with("C3D") {
            continue;
        }
        for (_, nodes) in &block.elements {
            let Some((&first, rest)) = nodes.split_first() else {
                continue;
            };
            adjacency.entry(first).or_default();
            for &node in rest {
                adjacency.entry(node).or_default();
                if node != first {
                    adjacency.entry(first).or_default().push(node);
                    adjacency.entry(node).or_default().push(first);
                }
            }
        }
    }
    adjacency
}

/// Collect every node reachable from `seeds` through 3D element connectivity.
fn reachable_from_seeds(seeds: &[u64], adjacency: &HashMap<u64, Vec<u64>>) -> HashSet<u64> {
    let mut reachable = HashSet::new();
    let mut stack = Vec::new();
    for &seed in seeds {
        if adjacency.contains_key(&seed) && reachable.insert(seed) {
            stack.push(seed);
        }
    }
    while let Some(node) = stack.pop() {
        let Some(neighbors) = adjacency.get(&node) else {
            continue;
        };
        for &neighbor in neighbors {
            if reachable.insert(neighbor) {
                stack.push(neighbor);
            }
        }
    }
    reachable
}

/// Count the connected components of the 3D element node graph.
fn connected_component_count(adjacency: &HashMap<u64, Vec<u64>>) -> usize {
    let mut visited: HashSet<u64> = HashSet::new();
    let mut components = 0;
    for &node in adjacency.keys() {
        if visited.contains(&node) {
            continue;
        }
        components += 1;
        let reachable = reachable_from_seeds(&[node], adjacency);
        visited.extend(reachable);
    }
    components
}

/// Verify that at least one loaded node is reachable from the fixed nodes
/// through retained 3D solid elements, returning the total component count.
///
/// # Errors
///
/// Returns a human-readable message when no loaded node is structurally
/// connected to the fixed nodes.
pub fn verify_load_path_connected(
    elements: &[GmshElementBlock],
    fixed_nodes: &[u64],
    load_nodes: &[u64],
) -> Result<usize, String> {
    let adjacency = element_node_adjacency(elements);
    let reachable = reachable_from_seeds(fixed_nodes, &adjacency);
    if !load_nodes.iter().any(|node| reachable.contains(node)) {
        return Err(
            "the loaded face is not structurally connected to the fixed face; ensure mating parts touch cleanly with no air gap"
                .to_owned(),
        );
    }
    Ok(connected_component_count(&adjacency))
}

/// Return the set of loaded nodes structurally reachable from `fixed_nodes`.
fn reachable_nodes_from_fixed(elements: &[GmshElementBlock], fixed_nodes: &[u64]) -> HashSet<u64> {
    let adjacency = element_node_adjacency(elements);
    reachable_from_seeds(fixed_nodes, &adjacency)
}

/// Parse how many 3D volumes Gmsh meshed from its standard output log.
fn gmsh_volume_count(text: &str) -> Option<usize> {
    let mut meshed = None;
    let mut found = 0usize;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some((_, rest)) = trimmed.split_once("3D Meshing ")
            && rest.contains("volume")
            && let Some(number) = rest.split_whitespace().next()
            && let Ok(count) = number.parse::<usize>()
        {
            meshed = Some(count);
        }
        if let Some(rest) = trimmed.strip_prefix("Info    : Found volume ")
            && let Ok(number) = rest.trim().parse::<usize>()
        {
            found = found.max(number);
        }
    }
    meshed.or_else(|| (found > 0).then_some(found))
}

/// Count the 3D continuum solid (`C3D*`) element records in a Gmsh `.inp` mesh.
#[must_use]
pub fn count_gmsh_elements(inp: &str) -> u64 {
    parse_gmsh_inp_elements(inp)
        .iter()
        .map(|block| block.elements.len() as u64)
        .sum()
}

/// Select every node lying on the requested extreme bounding-box face.
#[must_use]
pub fn select_face_nodes(nodes: &[(u64, [f64; 3])], face: &str, tol_mm: f64) -> Vec<u64> {
    let (axis, maximum) = match face {
        "min_x" => (0, false),
        "max_x" => (0, true),
        "min_y" => (1, false),
        "max_y" => (1, true),
        "min_z" => (2, false),
        "max_z" => (2, true),
        _ => return Vec::new(),
    };
    if nodes.is_empty() {
        return Vec::new();
    }
    let extremum = if maximum {
        nodes
            .iter()
            .map(|(_, point)| point[axis])
            .fold(f64::NEG_INFINITY, f64::max)
    } else {
        nodes
            .iter()
            .map(|(_, point)| point[axis])
            .fold(f64::INFINITY, f64::min)
    };
    if !extremum.is_finite() {
        return Vec::new();
    }
    let tolerance = tol_mm.max(0.0);
    let mut selected: Vec<u64> = nodes
        .iter()
        .filter(|(_, point)| point[axis].is_finite() && (point[axis] - extremum).abs() <= tolerance)
        .map(|(id, _)| *id)
        .collect();
    selected.sort_unstable();
    selected
}

/// Return every node id that belongs to at least one retained 3D solid element.
fn attached_node_ids(element_blocks: &[GmshElementBlock]) -> HashSet<u64> {
    element_node_adjacency(element_blocks).into_keys().collect()
}

/// Keep only node ids that are attached to a retained 3D solid element.
fn keep_attached_nodes(nodes: &[u64], attached: &HashSet<u64>) -> Vec<u64> {
    nodes
        .iter()
        .copied()
        .filter(|node| attached.contains(node))
        .collect()
}

/// Remove any node that is constrained by `fixed_nodes` from the loaded set.
fn free_load_nodes(fixed_nodes: &[u64], load_nodes: &[u64]) -> Vec<u64> {
    load_nodes
        .iter()
        .copied()
        .filter(|node| !fixed_nodes.contains(node))
        .collect()
}

/// Build a complete CalculiX static structural deck in the mm/N/MPa unit
/// system, distributing `load_n` equally over the loaded nodes that are not
/// also constrained by `fixed_nodes`.
#[must_use]
pub fn build_calculix_deck(
    mesh_inp: &str,
    fixed_nodes: &[u64],
    load_nodes: &[u64],
    load_n: f64,
    dir: [f64; 3],
    youngs_mpa: f64,
    poisson: f64,
) -> String {
    let nodes = parse_gmsh_inp_nodes(mesh_inp);
    let element_blocks = parse_gmsh_inp_elements(mesh_inp);
    build_calculix_deck_from_parsed(
        &nodes,
        &element_blocks,
        fixed_nodes,
        load_nodes,
        load_n,
        dir,
        youngs_mpa,
        poisson,
    )
}

fn write_deck_header_and_mesh(
    deck: &mut String,
    heading: &str,
    nodes: &[(u64, [f64; 3])],
    element_blocks: &[GmshElementBlock],
) {
    deck.push_str("*HEADING\n");
    deck.push_str(heading);
    deck.push('\n');
    if !nodes.is_empty() {
        deck.push_str("*NODE\n");
        for (id, [x, y, z]) in nodes {
            let _ = writeln!(deck, "{id}, {x:.9e}, {y:.9e}, {z:.9e}");
        }
    }
    for block in element_blocks {
        if block.elements.is_empty() {
            continue;
        }
        let _ = writeln!(deck, "*ELEMENT, TYPE={}, ELSET=EALL", block.element_type);
        for (id, connectivity) in &block.elements {
            let _ = write!(deck, "{id}");
            for node in connectivity {
                let _ = write!(deck, ", {node}");
            }
            deck.push('\n');
        }
    }
}

fn unit_vector(dir: [f64; 3]) -> (f64, [f64; 3]) {
    let norm = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]).sqrt();
    if norm.is_finite() && norm > 0.0 {
        (norm, [dir[0] / norm, dir[1] / norm, dir[2] / norm])
    } else {
        (0.0, [0.0, 0.0, 0.0])
    }
}

fn write_cload_block(deck: &mut String, load_nodes: &[u64], load_n: f64, unit: [f64; 3]) {
    if load_nodes.is_empty() {
        return;
    }
    let per_node = load_n / load_nodes.len() as f64;
    deck.push_str("*CLOAD\n");
    for node in load_nodes {
        for (index, component) in unit.iter().enumerate() {
            let force = per_node * component;
            if force.abs() > 1e-15 {
                let _ = writeln!(deck, "{node}, {}, {force:.9e}", index + 1);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn build_calculix_deck_from_parsed(
    nodes: &[(u64, [f64; 3])],
    element_blocks: &[GmshElementBlock],
    fixed_nodes: &[u64],
    load_nodes: &[u64],
    load_n: f64,
    dir: [f64; 3],
    youngs_mpa: f64,
    poisson: f64,
) -> String {
    build_static_deck_from_parsed(
        nodes,
        element_blocks,
        fixed_nodes,
        load_nodes,
        load_n,
        dir,
        youngs_mpa,
        poisson,
        "Dawn CAD CalculiX static structural analysis",
    )
}

#[allow(clippy::too_many_arguments)]
fn build_static_deck_from_parsed(
    nodes: &[(u64, [f64; 3])],
    element_blocks: &[GmshElementBlock],
    fixed_nodes: &[u64],
    load_nodes: &[u64],
    load_n: f64,
    dir: [f64; 3],
    youngs_mpa: f64,
    poisson: f64,
    heading: &str,
) -> String {
    let attached = attached_node_ids(element_blocks);
    let fixed_nodes = keep_attached_nodes(fixed_nodes, &attached);
    let load_nodes = free_load_nodes(&fixed_nodes, &keep_attached_nodes(load_nodes, &attached));
    let mut deck = String::new();
    write_deck_header_and_mesh(&mut deck, heading, nodes, element_blocks);
    deck.push_str("*MATERIAL, NAME=DAWNMAT\n*ELASTIC\n");
    let _ = writeln!(deck, "{youngs_mpa:.6e}, {poisson:.6e}");
    deck.push_str("*SOLID SECTION, ELSET=EALL, MATERIAL=DAWNMAT\n");
    if !fixed_nodes.is_empty() {
        deck.push_str("*BOUNDARY\n");
        for node in fixed_nodes {
            let _ = writeln!(deck, "{node}, 1, 3, 0.0");
        }
    }
    let (norm, unit) = unit_vector(dir);
    deck.push_str("*STEP\n*STATIC\n");
    if !load_nodes.is_empty() && norm > 0.0 && load_n != 0.0 {
        write_cload_block(&mut deck, &load_nodes, load_n, unit);
    }
    deck.push_str("*NODE FILE\nU\n*EL FILE\nS\n*END STEP\n");
    deck
}

/// Build a CalculiX modal (`*FREQUENCY`) deck in the mm/N/MPa unit system.
///
/// `density_g_cm3` is converted to tonne/mm³ for consistency with
/// `mm`, `N`, `s` and `MPa`.
#[must_use]
pub fn build_calculix_modal_deck(
    mesh_inp: &str,
    fixed_nodes: &[u64],
    num_modes: u32,
    youngs_mpa: f64,
    poisson: f64,
    density_g_cm3: f64,
) -> String {
    let nodes = parse_gmsh_inp_nodes(mesh_inp);
    let element_blocks = parse_gmsh_inp_elements(mesh_inp);
    build_modal_deck_from_parsed(
        &nodes,
        &element_blocks,
        fixed_nodes,
        num_modes,
        youngs_mpa,
        poisson,
        density_g_cm3,
    )
}

#[allow(clippy::too_many_arguments)]
fn build_modal_deck_from_parsed(
    nodes: &[(u64, [f64; 3])],
    element_blocks: &[GmshElementBlock],
    fixed_nodes: &[u64],
    num_modes: u32,
    youngs_mpa: f64,
    poisson: f64,
    density_g_cm3: f64,
) -> String {
    let density_tonne_mm3 = density_g_cm3 * 1e-9;
    let attached = attached_node_ids(element_blocks);
    let fixed_nodes = keep_attached_nodes(fixed_nodes, &attached);
    let mut deck = String::new();
    write_deck_header_and_mesh(
        &mut deck,
        "Dawn CAD CalculiX modal analysis",
        nodes,
        element_blocks,
    );
    deck.push_str("*MATERIAL, NAME=DAWNMAT\n*ELASTIC\n");
    let _ = writeln!(deck, "{youngs_mpa:.6e}, {poisson:.6e}");
    deck.push_str("*DENSITY\n");
    let _ = writeln!(deck, "{density_tonne_mm3:.6e}");
    deck.push_str("*SOLID SECTION, ELSET=EALL, MATERIAL=DAWNMAT\n");
    if !fixed_nodes.is_empty() {
        deck.push_str("*BOUNDARY\n");
        for node in fixed_nodes {
            let _ = writeln!(deck, "{node}, 1, 3, 0.0");
        }
    }
    deck.push_str("*STEP\n*FREQUENCY\n");
    let _ = writeln!(deck, "{num_modes}");
    deck.push_str("*NODE FILE\nU\n*END STEP\n");
    deck
}

/// Build a CalculiX linear buckling (`*BUCKLE`) deck in the mm/N/MPa system.
///
/// The reference `*CLOAD` is placed inside the `*BUCKLE` step so CalculiX
/// scales it by the extracted buckling load factor.
#[must_use]
pub fn build_calculix_buckling_deck(
    mesh_inp: &str,
    fixed_nodes: &[u64],
    load_nodes: &[u64],
    load_n: f64,
    dir: [f64; 3],
    youngs_mpa: f64,
    poisson: f64,
) -> String {
    let nodes = parse_gmsh_inp_nodes(mesh_inp);
    let element_blocks = parse_gmsh_inp_elements(mesh_inp);
    build_buckling_deck_from_parsed(
        &nodes,
        &element_blocks,
        fixed_nodes,
        load_nodes,
        load_n,
        dir,
        youngs_mpa,
        poisson,
    )
}

#[allow(clippy::too_many_arguments)]
fn build_buckling_deck_from_parsed(
    nodes: &[(u64, [f64; 3])],
    element_blocks: &[GmshElementBlock],
    fixed_nodes: &[u64],
    load_nodes: &[u64],
    load_n: f64,
    dir: [f64; 3],
    youngs_mpa: f64,
    poisson: f64,
) -> String {
    let attached = attached_node_ids(element_blocks);
    let fixed_nodes = keep_attached_nodes(fixed_nodes, &attached);
    let load_nodes = free_load_nodes(&fixed_nodes, &keep_attached_nodes(load_nodes, &attached));
    let mut deck = String::new();
    write_deck_header_and_mesh(
        &mut deck,
        "Dawn CAD CalculiX linear buckling analysis",
        nodes,
        element_blocks,
    );
    deck.push_str("*MATERIAL, NAME=DAWNMAT\n*ELASTIC\n");
    let _ = writeln!(deck, "{youngs_mpa:.6e}, {poisson:.6e}");
    deck.push_str("*SOLID SECTION, ELSET=EALL, MATERIAL=DAWNMAT\n");
    if !fixed_nodes.is_empty() {
        deck.push_str("*BOUNDARY\n");
        for node in fixed_nodes {
            let _ = writeln!(deck, "{node}, 1, 3, 0.0");
        }
    }
    let (norm, unit) = unit_vector(dir);
    deck.push_str("*STEP\n*BUCKLE\n3\n");
    if !load_nodes.is_empty() && norm > 0.0 && load_n != 0.0 {
        write_cload_block(&mut deck, &load_nodes, load_n, unit);
    }
    deck.push_str("*NODE FILE\nU\n*END STEP\n");
    deck
}

/// Build a CalculiX steady-state heat-transfer (`*HEAT TRANSFER`) deck.
///
/// `heat_load_w` is converted to milliwatts (`*CFLUX` uses mW in the
/// mm/N/s unit system, where W/(m·K) is numerically equal to mW/(mm·K)).
#[must_use]
pub fn build_calculix_thermal_deck(
    mesh_inp: &str,
    fixed_nodes: &[u64],
    load_nodes: &[u64],
    ambient_temp_c: f64,
    heat_load_w: f64,
    conductivity_w_mk: f64,
) -> String {
    let nodes = parse_gmsh_inp_nodes(mesh_inp);
    let element_blocks = parse_gmsh_inp_elements(mesh_inp);
    build_thermal_deck_from_parsed(
        &nodes,
        &element_blocks,
        fixed_nodes,
        load_nodes,
        ambient_temp_c,
        heat_load_w,
        conductivity_w_mk,
    )
}

#[allow(clippy::too_many_arguments)]
fn build_thermal_deck_from_parsed(
    nodes: &[(u64, [f64; 3])],
    element_blocks: &[GmshElementBlock],
    fixed_nodes: &[u64],
    load_nodes: &[u64],
    ambient_temp_c: f64,
    heat_load_w: f64,
    conductivity_w_mk: f64,
) -> String {
    let attached = attached_node_ids(element_blocks);
    let fixed_nodes = keep_attached_nodes(fixed_nodes, &attached);
    let load_nodes = free_load_nodes(&fixed_nodes, &keep_attached_nodes(load_nodes, &attached));
    let mut deck = String::new();
    write_deck_header_and_mesh(
        &mut deck,
        "Dawn CAD CalculiX steady-state thermal analysis",
        nodes,
        element_blocks,
    );
    deck.push_str("*MATERIAL, NAME=DAWNMAT\n*CONDUCTIVITY\n");
    let _ = writeln!(deck, "{conductivity_w_mk:.6e}");
    deck.push_str("*SOLID SECTION, ELSET=EALL, MATERIAL=DAWNMAT\n");
    if !fixed_nodes.is_empty() {
        deck.push_str("*BOUNDARY\n");
        for node in fixed_nodes {
            let _ = writeln!(deck, "{node}, 11, 11, {ambient_temp_c:.6e}");
        }
    }
    deck.push_str("*STEP\n*HEAT TRANSFER, STEADY STATE\n");
    if !load_nodes.is_empty() {
        let per_node_mw = heat_load_w * 1000.0 / load_nodes.len() as f64;
        deck.push_str("*CFLUX\n");
        for node in &load_nodes {
            let _ = writeln!(deck, "{node}, 11, {per_node_mw:.9e}");
        }
    }
    deck.push_str("*NODE FILE\nNT\n*END STEP\n");
    deck
}

fn parse_frd_floats(text: &str) -> Vec<f64> {
    let bytes = text.as_bytes();
    let mut values = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        let byte = bytes[index];
        if byte == b' ' || byte == b'\t' || byte == b',' || byte == b'\r' {
            index += 1;
            continue;
        }
        if !(byte.is_ascii_digit() || byte == b'+' || byte == b'-' || byte == b'.') {
            let character = text[index..].chars().next().unwrap_or('\0');
            index += character.len_utf8().max(1);
            continue;
        }
        let start = index;
        if bytes[index] == b'+' || bytes[index] == b'-' {
            index += 1;
        }
        let mut has_digit = false;
        while index < bytes.len() && bytes[index].is_ascii_digit() {
            index += 1;
            has_digit = true;
        }
        if index < bytes.len() && bytes[index] == b'.' {
            index += 1;
            while index < bytes.len() && bytes[index].is_ascii_digit() {
                index += 1;
                has_digit = true;
            }
        }
        if has_digit && index < bytes.len() && (bytes[index] == b'e' || bytes[index] == b'E') {
            let marker = index;
            index += 1;
            if index < bytes.len() && (bytes[index] == b'+' || bytes[index] == b'-') {
                index += 1;
            }
            let exponent_start = index;
            while index < bytes.len() && bytes[index].is_ascii_digit() {
                index += 1;
            }
            if index == exponent_start {
                index = marker;
            }
        }
        if !has_digit {
            index = start + 1;
            continue;
        }
        if let Ok(value) = text[start..index].parse::<f64>()
            && value.is_finite()
        {
            values.push(value);
        }
    }
    values
}

fn parse_frd_nodal_record(rest: &str) -> Option<(u64, Vec<f64>)> {
    let trimmed = rest.trim_start();
    let id_length = trimmed
        .bytes()
        .take_while(|byte| byte.is_ascii_digit())
        .count();
    if id_length == 0 {
        return None;
    }
    let id = trimmed[..id_length].parse::<u64>().ok()?;
    Some((id, parse_frd_floats(&trimmed[id_length..])))
}

fn von_mises_mpa(sxx: f64, syy: f64, szz: f64, sxy: f64, syz: f64, szx: f64) -> f64 {
    let term = (sxx - syy).powi(2)
        + (syy - szz).powi(2)
        + (szz - sxx).powi(2)
        + 6.0 * (sxy * sxy + syz * syz + szx * szx);
    (0.5 * term).sqrt()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FrdBlock {
    None,
    Disp,
    Stress,
    Temp,
}

/// Parse full nodal displacement, Von Mises stress and temperature maps from a
/// real CalculiX ASCII `.frd` result file.
///
/// For multi-mode modal/buckling result files only the first result block of
/// each kind is retained, which is the first eigenmode.
///
/// # Errors
///
/// Returns a message when the file has no recognised nodal result records.
pub fn parse_frd_fields(frd: &str) -> Result<FrdFields, String> {
    let mut block = FrdBlock::None;
    let mut disp_locked = false;
    let mut stress_locked = false;
    let mut temp_locked = false;
    let mut fields = FrdFields::default();
    for raw in frd.lines() {
        let trimmed = raw.trim_start();
        if let Some(rest) = trimmed.strip_prefix("-4") {
            if rest.is_empty() || rest.chars().next().is_some_and(char::is_whitespace) {
                let name = rest.split_whitespace().next().unwrap_or("");
                block = match name.to_ascii_uppercase().as_str() {
                    "DISP" if !disp_locked => FrdBlock::Disp,
                    "STRESS" if !stress_locked => FrdBlock::Stress,
                    "NDTEMP" if !temp_locked => FrdBlock::Temp,
                    _ => FrdBlock::None,
                };
                continue;
            }
        }
        if let Some(rest) = trimmed.strip_prefix("-3") {
            if rest.trim().is_empty() {
                match block {
                    FrdBlock::None => {}
                    FrdBlock::Disp => disp_locked = true,
                    FrdBlock::Stress => stress_locked = true,
                    FrdBlock::Temp => temp_locked = true,
                }
                block = FrdBlock::None;
                continue;
            }
        }
        if let Some(rest) = trimmed.strip_prefix("-1") {
            if !(rest.is_empty()
                || rest.chars().next().is_some_and(|character| {
                    character.is_whitespace() || character.is_ascii_digit()
                }))
            {
                continue;
            }
            match block {
                FrdBlock::None => {}
                FrdBlock::Disp => {
                    if let Some((id, values)) = parse_frd_nodal_record(rest)
                        && values.len() >= 3
                        && values[..3].iter().all(|value| value.is_finite())
                    {
                        fields
                            .displacements
                            .insert(id, [values[0], values[1], values[2]]);
                    }
                }
                FrdBlock::Stress => {
                    if let Some((id, values)) = parse_frd_nodal_record(rest)
                        && values.len() >= 6
                    {
                        let stress = von_mises_mpa(
                            values[0], values[1], values[2], values[3], values[4], values[5],
                        );
                        if stress.is_finite() {
                            fields.stresses.insert(id, stress);
                        }
                    }
                }
                FrdBlock::Temp => {
                    if let Some((id, values)) = parse_frd_nodal_record(rest)
                        && let Some(value) = values.first()
                        && value.is_finite()
                    {
                        fields.temperatures.insert(id, *value);
                    }
                }
            }
        }
    }
    if fields.displacements.is_empty()
        && fields.stresses.is_empty()
        && fields.temperatures.is_empty()
    {
        return Err("the CalculiX .frd file contains no recognised nodal result records".to_owned());
    }
    Ok(fields)
}

/// Parse peak displacement (mm) and peak Von Mises stress (MPa) from a real
/// CalculiX ASCII `.frd` result file.
///
/// # Errors
///
/// Returns a message when the file has no nodal DISP or STRESS records.
pub fn parse_frd_results(frd: &str) -> Result<(f64, f64), String> {
    let fields = parse_frd_fields(frd)?;
    let max_displacement = fields
        .displacements
        .values()
        .map(|[dx, dy, dz]| (dx * dx + dy * dy + dz * dz).sqrt())
        .filter(|magnitude| magnitude.is_finite())
        .fold(None, |current: Option<f64>, magnitude| {
            Some(current.map_or(magnitude, |value| value.max(magnitude)))
        })
        .ok_or_else(|| "the CalculiX .frd file contains no nodal DISP records".to_owned())?;
    let max_stress = fields
        .stresses
        .values()
        .copied()
        .filter(|stress| stress.is_finite())
        .fold(None, |current: Option<f64>, stress| {
            Some(current.map_or(stress, |value| value.max(stress)))
        })
        .ok_or_else(|| "the CalculiX .frd file contains no nodal STRESS records".to_owned())?;
    Ok((max_displacement, max_stress))
}

fn parse_fortran_f64(text: &str) -> Option<f64> {
    let normalized = text.replace(['D', 'd'], "E");
    normalized.parse::<f64>().ok().filter(|value| value.is_finite())
}

fn compact_upper(line: &str) -> String {
    line.chars()
        .filter(|character| !character.is_whitespace())
        .flat_map(char::to_uppercase)
        .collect()
}

/// Parse the eigenmode frequencies from a CalculiX `.dat` file.
///
/// Column 4 (`CYCLES/TIME`) is the frequency in Hz.
#[must_use]
pub fn parse_modal_dat(dat: &str) -> Vec<ModalModeRecord> {
    let mut modes = Vec::new();
    let mut in_section = false;
    let mut started = false;
    for raw in dat.lines() {
        if !in_section {
            if compact_upper(raw) == "EIGENVALUEOUTPUT" {
                in_section = true;
            }
            continue;
        }
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            if started {
                break;
            }
            continue;
        }
        let tokens: Vec<&str> = trimmed.split_whitespace().collect();
        let parsed = if tokens.len() >= 4 {
            tokens[0]
                .parse::<u32>()
                .ok()
                .zip(parse_fortran_f64(tokens[3]))
        } else {
            None
        };
        if let Some((mode, frequency_hz)) = parsed {
            if frequency_hz.is_finite()
                && modes
                    .iter()
                    .all(|record: &ModalModeRecord| record.mode != mode)
            {
                modes.push(ModalModeRecord { mode, frequency_hz });
            }
            started = true;
        } else if started {
            break;
        }
    }
    modes
}

/// Parse every buckling load factor from a CalculiX `.dat` file.
#[must_use]
pub fn parse_buckling_dat(dat: &str) -> Vec<f64> {
    let mut factors = Vec::new();
    let mut in_section = false;
    let mut started = false;
    for raw in dat.lines() {
        if !in_section {
            if compact_upper(raw) == "BUCKLINGFACTOROUTPUT" {
                in_section = true;
            }
            continue;
        }
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            if started {
                break;
            }
            continue;
        }
        let tokens: Vec<&str> = trimmed.split_whitespace().collect();
        let parsed = if tokens.len() >= 2 {
            tokens[0]
                .parse::<u32>()
                .ok()
                .zip(parse_fortran_f64(tokens[1]))
        } else {
            None
        };
        if let Some((_, factor)) = parsed {
            if factor.is_finite() {
                factors.push(factor);
            }
            started = true;
        } else if started {
            break;
        }
    }
    factors
}

/// Evaluate modified Goodman / Basquin high-cycle fatigue from the peak Von
/// Mises stress returned by the CalculiX static base solve.
#[must_use]
pub fn fatigue_assessment(
    sigma_max_mpa: f64,
    uts_mpa: f64,
    stress_ratio_r: f64,
    is_alu_or_polymer: bool,
) -> FatigueAssessment {
    let ratio = stress_ratio_r.clamp(-1.0, 0.9);
    let sigma_max = sigma_max_mpa.max(0.0);
    let sigma_min = ratio * sigma_max;
    let sigma_amplitude = (sigma_max - sigma_min) / 2.0;
    let sigma_mean = (sigma_max + sigma_min) / 2.0;
    let positive_mean = sigma_mean.max(0.0);
    let unmodified_limit = if is_alu_or_polymer {
        0.35 * uts_mpa
    } else {
        (0.5 * uts_mpa).min(700.0)
    };
    let endurance_limit = 0.78 * unmodified_limit;
    let goodman_denominator = sigma_amplitude / endurance_limit + positive_mean / uts_mpa;
    let fatigue_safety_factor = if goodman_denominator > 0.0 {
        1.0 / goodman_denominator
    } else {
        f64::INFINITY
    };
    let (infinite_life, equivalent_reversed, estimated_cycles) = if positive_mean >= uts_mpa {
        (false, f64::INFINITY, Some(1u64))
    } else {
        let reversed = sigma_amplitude / (1.0 - positive_mean / uts_mpa);
        if reversed <= endurance_limit {
            (true, reversed, None)
        } else {
            let ratio_uts = 0.9 * uts_mpa / endurance_limit;
            let b = -(1.0 / 3.0) * ratio_uts.log10();
            let a = (0.9 * uts_mpa).powi(2) / endurance_limit;
            let raw_cycles = if reversed > 0.0 && b < 0.0 {
                (reversed / a).powf(1.0 / b)
            } else {
                1.0
            };
            let cycles = if raw_cycles.is_finite() {
                raw_cycles.clamp(1.0, 10_000_000.0).round() as u64
            } else {
                1
            };
            (false, reversed, Some(cycles.clamp(1, 10_000_000)))
        }
    };
    FatigueAssessment {
        sigma_max_mpa: sigma_max,
        sigma_min_mpa: sigma_min,
        sigma_amplitude_mpa: sigma_amplitude,
        sigma_mean_mpa: sigma_mean,
        equivalent_reversed_mpa: equivalent_reversed,
        endurance_limit_mpa: endurance_limit,
        fatigue_safety_factor,
        estimated_cycles,
        infinite_life,
    }
}

/// Extract the exterior tetrahedral boundary of the solved solid and build a
/// compact scalar contour field for 3D visualisation.
///
/// # Errors
///
/// Returns a message when no exterior tetrahedral surface exists or when the
/// surface exceeds the 30,000-triangle payload budget.
pub fn extract_surface_field(
    nodes: &[(u64, [f64; 3])],
    element_blocks: &[GmshElementBlock],
    scalar: &HashMap<u64, f64>,
    displacements: Option<&HashMap<u64, [f64; 3]>>,
    field_name: &str,
    unit: &str,
) -> Result<AnalysisSurfaceField, String> {
    struct FaceEntry {
        triangle: [u64; 3],
        count: u32,
    }
    let node_map: HashMap<u64, [f64; 3]> = nodes.iter().copied().collect();
    let mut entries: Vec<FaceEntry> = Vec::new();
    let mut face_lookup: HashMap<[u64; 3], usize> = HashMap::new();
    for block in element_blocks {
        if block.element_type != "C3D4" && block.element_type != "C3D10" {
            continue;
        }
        for (_, connectivity) in &block.elements {
            if connectivity.len() < 4 {
                continue;
            }
            let n = [
                connectivity[0],
                connectivity[1],
                connectivity[2],
                connectivity[3],
            ];
            if n.iter().any(|id| !node_map.contains_key(id)) {
                continue;
            }
            let face_definitions = [
                ([n[0], n[2], n[1]], n[3]),
                ([n[0], n[1], n[3]], n[2]),
                ([n[1], n[2], n[3]], n[0]),
                ([n[2], n[0], n[3]], n[1]),
            ];
            for (triangle, opposite_id) in face_definitions {
                let face_points = [
                    node_map[&triangle[0]],
                    node_map[&triangle[1]],
                    node_map[&triangle[2]],
                ];
                let opposite_point = node_map[&opposite_id];
                let edge1 = [
                    face_points[1][0] - face_points[0][0],
                    face_points[1][1] - face_points[0][1],
                    face_points[1][2] - face_points[0][2],
                ];
                let edge2 = [
                    face_points[2][0] - face_points[0][0],
                    face_points[2][1] - face_points[0][1],
                    face_points[2][2] - face_points[0][2],
                ];
                let normal = [
                    edge1[1] * edge2[2] - edge1[2] * edge2[1],
                    edge1[2] * edge2[0] - edge1[0] * edge2[2],
                    edge1[0] * edge2[1] - edge1[1] * edge2[0],
                ];
                let to_opposite = [
                    opposite_point[0] - face_points[0][0],
                    opposite_point[1] - face_points[0][1],
                    opposite_point[2] - face_points[0][2],
                ];
                let dot = normal[0] * to_opposite[0]
                    + normal[1] * to_opposite[1]
                    + normal[2] * to_opposite[2];
                // Outward normal must point away from the opposite vertex.
                let oriented = if dot > 0.0 {
                    [triangle[0], triangle[2], triangle[1]]
                } else {
                    triangle
                };
                let mut key = triangle;
                key.sort_unstable();
                if let Some(&index) = face_lookup.get(&key) {
                    entries[index].count += 1;
                } else {
                    face_lookup.insert(key, entries.len());
                    entries.push(FaceEntry {
                        triangle: oriented,
                        count: 1,
                    });
                }
            }
        }
    }
    let exterior: Vec<[u64; 3]> = entries
        .into_iter()
        .filter(|entry| entry.count == 1)
        .map(|entry| entry.triangle)
        .collect();
    if exterior.is_empty() {
        return Err("the tet mesh has no exterior triangular surface".to_owned());
    }
    if exterior.len() > MAX_SURFACE_TRIANGLES {
        return Err(format!(
            "exterior surface has {} triangles, above the {MAX_SURFACE_TRIANGLES}-triangle visualisation cap",
            exterior.len()
        ));
    }
    let mut node_index: HashMap<u64, u32> = HashMap::new();
    let mut positions: Vec<f32> = Vec::new();
    let mut values: Vec<f32> = Vec::new();
    let mut indices: Vec<u32> = Vec::with_capacity(exterior.len() * 3);
    let mut surface_displacements = displacements.map(|_| Vec::new());
    let mut min_value = f64::INFINITY;
    let mut max_value = f64::NEG_INFINITY;
    let mut peak_node: Option<u64> = None;
    for triangle in exterior {
        for node in triangle {
            let index = if let Some(&existing) = node_index.get(&node) {
                existing
            } else {
                let next = u32::try_from(positions.len() / 3)
                    .map_err(|_| "surface vertex count exceeds u32 capacity".to_owned())?;
                let point = node_map.get(&node).copied().unwrap_or([0.0; 3]);
                positions.extend_from_slice(&[
                    point[0] as f32,
                    point[1] as f32,
                    point[2] as f32,
                ]);
                let value = scalar.get(&node).copied().unwrap_or(0.0);
                values.push(value as f32);
                if value < min_value {
                    min_value = value;
                }
                if value > max_value {
                    max_value = value;
                    peak_node = Some(node);
                }
                if let (Some(target), Some(displacement_map)) =
                    (surface_displacements.as_mut(), displacements)
                {
                    let displacement = displacement_map.get(&node).copied().unwrap_or([0.0; 3]);
                    target.extend_from_slice(&[
                        displacement[0] as f32,
                        displacement[1] as f32,
                        displacement[2] as f32,
                    ]);
                }
                node_index.insert(node, next);
                next
            };
            indices.push(index);
        }
    }
    if !min_value.is_finite() || !max_value.is_finite() {
        min_value = 0.0;
        max_value = 0.0;
    }
    let peak_location_mm = peak_node
        .and_then(|node| node_map.get(&node).copied())
        .unwrap_or([0.0; 3]);
    Ok(AnalysisSurfaceField {
        field_name: field_name.to_owned(),
        unit: unit.to_owned(),
        min_value,
        max_value,
        peak_location_mm,
        positions,
        indices,
        values,
        displacements: surface_displacements,
    })
}

fn face_tolerance(nodes: &[(u64, [f64; 3])]) -> f64 {
    let mut minimum = [f64::INFINITY; 3];
    let mut maximum = [f64::NEG_INFINITY; 3];
    for (_, point) in nodes {
        for axis in 0..3 {
            minimum[axis] = minimum[axis].min(point[axis]);
            maximum[axis] = maximum[axis].max(point[axis]);
        }
    }
    let diagonal = ((maximum[0] - minimum[0]).powi(2)
        + (maximum[1] - minimum[1]).powi(2)
        + (maximum[2] - minimum[2]).powi(2))
    .sqrt();
    if diagonal.is_finite() && diagonal > 0.0 {
        (diagonal * 1e-5).max(1e-4)
    } else {
        1e-4
    }
}

/// Face-selection band tolerance: the numerical base tolerance widened to a
/// fraction of the bounding-box extent along the selected face axis. Attempt 1
/// keeps the standard narrow band while auto-repair widens it to catch
/// chamfered, curved or unusually subdivided faces.
fn face_band_tolerance(nodes: &[(u64, [f64; 3])], face: &str, fraction: f64) -> f64 {
    let base = face_tolerance(nodes);
    let axis = match face {
        "min_x" | "max_x" => 0,
        "min_y" | "max_y" => 1,
        "min_z" | "max_z" => 2,
        _ => return base,
    };
    let mut minimum = f64::INFINITY;
    let mut maximum = f64::NEG_INFINITY;
    for (_, point) in nodes {
        if point[axis].is_finite() {
            minimum = minimum.min(point[axis]);
            maximum = maximum.max(point[axis]);
        }
    }
    let extent = maximum - minimum;
    if extent.is_finite() && extent > 0.0 && fraction.is_finite() && fraction > 0.0 {
        base.max(extent * fraction)
    } else {
        base
    }
}

fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

fn truncate_message(message: &str, limit: usize) -> String {
    let cleaned = message.split_whitespace().collect::<Vec<_>>().join(" ");
    let truncated: String = cleaned.chars().take(limit).collect();
    if truncated.is_empty() {
        "no diagnostic output".to_owned()
    } else {
        truncated
    }
}

fn unsolved_result(
    request: &AnalysisRunRequest,
    material_name: &str,
    solver_version: Option<String>,
    status: &str,
    summary: String,
    warnings: Vec<String>,
    elapsed: u64,
) -> AnalysisRunResult {
    AnalysisRunResult {
        solver: ANALYSIS_SOLVER_ID.to_owned(),
        solver_version,
        design_id: request.design_id.clone(),
        analysis_type: request.analysis_type.trim().to_owned(),
        material: material_name.to_owned(),
        status: status.to_owned(),
        passed: false,
        target_safety_factor: request.target_safety_factor,
        max_von_mises_mpa: None,
        max_displacement_mm: None,
        safety_factor: None,
        yield_strength_mpa: None,
        node_count: None,
        element_count: None,
        elapsed_ms: elapsed,
        summary,
        warnings,
        revision_prompt: None,
        stages: Vec::new(),
        solver_log_excerpt: None,
        peak_location_mm: None,
        fixed_node_count: None,
        load_node_count: None,
        field: None,
        modes: None,
        natural_frequency_hz: None,
        buckling_load_factor: None,
        critical_load_n: None,
        min_temp_c: None,
        max_temp_c: None,
        delta_t_c: None,
        max_temp_limit_c: None,
        fatigue_safety_factor: None,
        endurance_limit_mpa: None,
        estimated_cycles: None,
        infinite_life: None,
    }
}

fn unavailable_result(
    request: &AnalysisRunRequest,
    material_name: &str,
    elapsed: u64,
) -> AnalysisRunResult {
    let reason = SOLVER_UNAVAILABLE_REASON.to_owned();
    let mut result = unsolved_result(
        request,
        material_name,
        None,
        "solver_unavailable",
        reason.clone(),
        vec![reason],
        elapsed,
    );
    let now = Instant::now();
    result.stages = STAGE_DEFINITIONS
        .iter()
        .map(|(id, label)| {
            stage_trace(
                id,
                label,
                "skipped",
                now,
                "local gmsh and ccx executables are unavailable".to_owned(),
            )
        })
        .collect();
    result
}

fn error_result(
    request: &AnalysisRunRequest,
    material_name: &str,
    solver_version: Option<String>,
    elapsed: u64,
    message: &str,
) -> AnalysisRunResult {
    let clean = truncate_message(message, 500);
    unsolved_result(
        request,
        material_name,
        solver_version,
        "error",
        format!("CalculiX analysis failed: {clean}"),
        vec![clean],
        elapsed,
    )
}

fn stage_trace(
    id: &str,
    label: &str,
    status: &str,
    started: Instant,
    detail: String,
) -> AnalysisStageTrace {
    AnalysisStageTrace {
        id: id.to_owned(),
        label: label.to_owned(),
        status: status.to_owned(),
        elapsed_ms: elapsed_ms(started),
        detail: truncate_message(&detail, 280),
    }
}

fn solver_auto_repair_trace(
    strategy: &SolverAttemptStrategy,
    failure_reason: &str,
    failed_elapsed_ms: u64,
) -> AnalysisStageTrace {
    let short_reason = truncate_message(failure_reason, 120);
    let detail = if strategy.element_order == 1 {
        format!(
            "Recovered with robust linear C3D4 mesh fallback after quadratic C3D10 attempts failed ({short_reason})"
        )
    } else {
        format!(
            "Initial C3D10 solve failed ({short_reason}); auto-repaired with refined mesh & {:.0}% face tolerance",
            strategy.face_tol_fraction * 100.0
        )
    };
    AnalysisStageTrace {
        id: "solver_auto_repair".to_owned(),
        label: "Solver auto-repair".to_owned(),
        status: "done".to_owned(),
        elapsed_ms: failed_elapsed_ms,
        detail: truncate_message(&detail, 280),
    }
}

fn solver_auto_repair_warning(strategy: &SolverAttemptStrategy) -> String {
    if strategy.element_order == 1 {
        "Solver auto-repair recovered this run using linear C3D4 elements after quadratic C3D10 failed."
            .to_owned()
    } else {
        format!(
            "Solver auto-repair recovered this run using a refined C3D10 mesh and {:.0}% face tolerance after the initial solve failed.",
            strategy.face_tol_fraction * 100.0
        )
    }
}

#[allow(clippy::too_many_arguments)]
fn failed_result(
    request: &AnalysisRunRequest,
    material_name: &str,
    version: Option<String>,
    elapsed: u64,
    message: &str,
    stages: Vec<AnalysisStageTrace>,
    gmsh_log: &str,
    ccx_log: &str,
) -> AnalysisRunResult {
    let mut result = error_result(request, material_name, version, elapsed, message);
    result.stages = stages;
    result.solver_log_excerpt = build_solver_log_excerpt(gmsh_log, ccx_log);
    result
}

/// Collect the informative Gmsh and CalculiX solver log lines into a compact
/// excerpt capped at roughly 2,000 characters.
#[must_use]
pub fn build_solver_log_excerpt(gmsh_log: &str, ccx_log: &str) -> Option<String> {
    const KEYWORDS: [&str; 25] = [
        "nodes",
        "elements",
        "3d meshing",
        "tetrahedrizing",
        "done meshing order",
        "volume",
        "connected component",
        "calculix",
        "step",
        "increment",
        "eigenvalue",
        "buckling",
        "frequency",
        "factoring",
        "solving",
        "total time",
        "job finished",
        "heat transfer",
        "temperature",
        "number of",
        "warning",
        "error",
        "spooles",
        "convergence",
        "iterations",
    ];
    let mut kept: Vec<String> = Vec::new();
    for raw in gmsh_log.lines().chain(ccx_log.lines()) {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.contains("%]") {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if KEYWORDS.iter().any(|keyword| lower.contains(keyword)) {
            let clipped: String = trimmed.chars().take(220).collect();
            if kept.last() != Some(&clipped) {
                kept.push(clipped);
            }
        }
        if kept.len() >= 80 {
            break;
        }
    }
    if kept.is_empty() {
        return None;
    }
    let joined = kept.join("\n");
    if joined.chars().count() > SOLVER_LOG_LIMIT {
        let truncated: String = joined
            .chars()
            .take(SOLVER_LOG_LIMIT.saturating_sub(3))
            .collect();
        Some(format!("{truncated}..."))
    } else {
        Some(joined)
    }
}

fn peak_node_position(
    nodes: &[(u64, [f64; 3])],
    scalar: &HashMap<u64, f64>,
) -> Option<[f64; 3]> {
    let mut best_value = f64::NEG_INFINITY;
    let mut best_position = None;
    for (id, position) in nodes {
        if let Some(&value) = scalar.get(id)
            && value.is_finite()
            && value > best_value
        {
            best_value = value;
            best_position = Some(*position);
        }
    }
    best_position
}

fn displacement_magnitudes(displacements: &HashMap<u64, [f64; 3]>) -> HashMap<u64, f64> {
    displacements
        .iter()
        .map(|(id, [dx, dy, dz])| (*id, (dx * dx + dy * dy + dz * dz).sqrt()))
        .filter(|(_, magnitude)| magnitude.is_finite())
        .collect()
}

fn max_map_value(map: &HashMap<u64, f64>) -> Option<f64> {
    map.values()
        .copied()
        .filter(|value| value.is_finite())
        .fold(None, |current: Option<f64>, value| {
            Some(current.map_or(value, |best| best.max(value)))
        })
}

fn base_mode_result(
    validated: &ValidatedAnalysisRequest,
    material_name: String,
    version: Option<String>,
    node_count: usize,
    element_count: u64,
    elapsed: u64,
) -> AnalysisRunResult {
    AnalysisRunResult {
        solver: ANALYSIS_SOLVER_ID.to_owned(),
        solver_version: version,
        design_id: validated.design_id.clone(),
        analysis_type: validated.analysis_type.clone(),
        material: material_name,
        status: "error".to_owned(),
        passed: false,
        target_safety_factor: validated.target_safety_factor,
        max_von_mises_mpa: None,
        max_displacement_mm: None,
        safety_factor: None,
        yield_strength_mpa: Some(validated.material.yield_mpa),
        node_count: Some(node_count as u64),
        element_count: Some(element_count),
        elapsed_ms: elapsed,
        summary: String::new(),
        warnings: Vec::new(),
        revision_prompt: None,
        stages: Vec::new(),
        solver_log_excerpt: None,
        peak_location_mm: None,
        fixed_node_count: None,
        load_node_count: None,
        field: None,
        modes: None,
        natural_frequency_hz: None,
        buckling_load_factor: None,
        critical_load_n: None,
        min_temp_c: None,
        max_temp_c: None,
        delta_t_c: None,
        max_temp_limit_c: None,
        fatigue_safety_factor: None,
        endurance_limit_mpa: None,
        estimated_cycles: None,
        infinite_life: None,
    }
}

#[allow(clippy::too_many_arguments)]
fn zero_stress_error(
    validated: &ValidatedAnalysisRequest,
    material_name: String,
    version: Option<String>,
    node_count: usize,
    element_count: u64,
    max_displacement: f64,
    max_von_mises: f64,
    elapsed: u64,
) -> AnalysisRunResult {
    let diagnostic = format!(
        "CalculiX returned zero or non-finite peak stress ({max_von_mises} MPa) under a positive load of {} N, indicating a disconnected mesh or over-constrained load boundary",
        validated.load_n
    );
    let mut result = base_mode_result(
        validated,
        material_name,
        version,
        node_count,
        element_count,
        elapsed,
    );
    result.status = "error".to_owned();
    result.max_von_mises_mpa = Some(max_von_mises);
    result.max_displacement_mm = Some(max_displacement);
    result.summary = format!(
        "CalculiX static FEA did not produce a usable stress result: {diagnostic}."
    );
    result.warnings.push(diagnostic);
    result
}

fn format_peak_location_mm(point: Option<[f64; 3]>) -> String {
    match point {
        Some([x, y, z]) if x.is_finite() && y.is_finite() && z.is_finite() => {
            format!("[{x:.2}, {y:.2}, {z:.2}] mm")
        }
        _ => "the reported peak location".to_owned(),
    }
}

#[allow(clippy::too_many_arguments)]
fn fatigue_result_from_measurements(
    validated: &ValidatedAnalysisRequest,
    material_name: String,
    version: Option<String>,
    node_count: usize,
    element_count: u64,
    max_displacement: f64,
    max_von_mises: f64,
    elapsed: u64,
    peak_location: Option<[f64; 3]>,
) -> AnalysisRunResult {
    if validated.load_n > 0.0 && (!max_von_mises.is_finite() || max_von_mises <= 0.0) {
        return zero_stress_error(
            validated,
            material_name,
            version,
            node_count,
            element_count,
            max_displacement,
            max_von_mises,
            elapsed,
        );
    }
    let assessment = fatigue_assessment(
        max_von_mises,
        validated.material.uts_mpa,
        validated.stress_ratio_r,
        is_aluminium_or_polymer(&validated.material.name),
    );
    let cycles_ok = assessment
        .estimated_cycles
        .is_some_and(|cycles| cycles >= validated.target_cycles);
    let passed = assessment.infinite_life
        || (cycles_ok && assessment.fatigue_safety_factor >= validated.target_safety_factor);
    let status = if passed { "pass" } else { "fail" };
    let mut result = base_mode_result(
        validated,
        material_name.clone(),
        version,
        node_count,
        element_count,
        elapsed,
    );
    result.status = status.to_owned();
    result.passed = passed;
    result.max_von_mises_mpa = Some(max_von_mises);
    result.max_displacement_mm = Some(max_displacement);
    result.safety_factor = Some(assessment.fatigue_safety_factor);
    result.fatigue_safety_factor = Some(assessment.fatigue_safety_factor);
    result.endurance_limit_mpa = Some(assessment.endurance_limit_mpa);
    result.estimated_cycles = assessment.estimated_cycles;
    result.infinite_life = Some(assessment.infinite_life);
    let life_text = if assessment.infinite_life {
        "infinite life".to_owned()
    } else {
        format!(
            "estimated {} cycles vs target {} cycles",
            assessment
                .estimated_cycles
                .map_or_else(|| "n/a".to_owned(), |cycles| cycles.to_string()),
            validated.target_cycles
        )
    };
    result.summary = format!(
        "CalculiX high-cycle fatigue on {} ({} nodes, {} elements): peak Von Mises {:.2} MPa at R={:.2}, alternating {:.2} MPa, mean {:.2} MPa, Goodman fatigue SF {:.2}, endurance limit {:.2} MPa, {} ({status}).",
        material_name,
        node_count,
        element_count,
        max_von_mises,
        validated.stress_ratio_r,
        assessment.sigma_amplitude_mpa,
        assessment.sigma_mean_mpa,
        assessment.fatigue_safety_factor,
        assessment.endurance_limit_mpa,
        life_text
    );
    if !passed {
        let peak_text = format_peak_location_mm(peak_location);
        let cycles_text = match assessment.estimated_cycles {
            Some(cycles) => format!(
                "estimated {cycles} cycles vs target {} cycles",
                validated.target_cycles
            ),
            None => format!(
                "infinite life with no finite cycle estimate vs target {} cycles",
                validated.target_cycles
            ),
        };
        result.revision_prompt = Some(format!(
            "CalculiX fatigue assessment reported peak Von Mises {:.1} MPa at {peak_text} (R={:.2}, stress amplitude {:.1} MPa, Goodman fatigue safety factor {:.2} vs target SF {:.2}, endurance limit Se {:.1} MPa, {cycles_text}). Reduce cyclic stress concentration near {peak_text} with larger fillets, a thicker load path, or a stiffening rib.",
            max_von_mises,
            validated.stress_ratio_r,
            assessment.sigma_amplitude_mpa,
            assessment.fatigue_safety_factor,
            validated.target_safety_factor,
            assessment.endurance_limit_mpa
        ));
    }
    result
}

#[allow(clippy::too_many_arguments)]
fn modal_result_from_measurements(
    validated: &ValidatedAnalysisRequest,
    material_name: String,
    version: Option<String>,
    node_count: usize,
    element_count: u64,
    modes: Vec<ModalModeRecord>,
    max_displacement: f64,
    elapsed: u64,
    peak_location: Option<[f64; 3]>,
) -> AnalysisRunResult {
    let first_frequency = modes.first().map_or(0.0, |mode| mode.frequency_hz);
    let passed = match validated.operating_freq_hz {
        Some(operating) => first_frequency > 1.25 * operating,
        None => !modes.is_empty() && first_frequency > 0.0,
    };
    let status = if passed { "pass" } else { "fail" };
    let mut result = base_mode_result(
        validated,
        material_name.clone(),
        version,
        node_count,
        element_count,
        elapsed,
    );
    result.status = status.to_owned();
    result.passed = passed;
    result.max_displacement_mm = Some(max_displacement);
    result.natural_frequency_hz = Some(first_frequency);
    let mode_text = modes
        .iter()
        .take(6)
        .map(|mode| format!("mode {} {:.2} Hz", mode.mode, mode.frequency_hz))
        .collect::<Vec<_>>()
        .join(", ");
    let resonance_text = match validated.operating_freq_hz {
        Some(operating) => format!(
            "; operating frequency {:.2} Hz requires mode 1 > {:.2} Hz (25% margin)",
            operating,
            1.25 * operating
        ),
        None => String::new(),
    };
    result.summary = format!(
        "CalculiX modal FEA on {} ({} nodes, {} elements): natural frequency {:.2} Hz ({} modes: {}){} ({status}).",
        material_name, node_count, element_count, first_frequency, modes.len(), mode_text, resonance_text
    );
    if !passed {
        let peak_text = format_peak_location_mm(peak_location);
        let prompt = match validated.operating_freq_hz {
            Some(operating) => format!(
                "CalculiX modal FEA reported Mode 1 frequency {:.2} Hz (peak mode-shape amplitude at {peak_text}), below the {:.2} Hz required to keep the 25% resonance margin above the {:.2} Hz operating frequency. Increase stiffness-to-mass ratio: add a stiffening rib or flange, thicken the root wall, or trim tip mass near {peak_text} to raise Mode 1 above {:.2} Hz.",
                first_frequency,
                1.25 * operating,
                operating,
                1.25 * operating
            ),
            None => format!(
                "CalculiX modal FEA did not resolve a valid Mode 1 frequency (reported {:.2} Hz, peak mode-shape amplitude at {peak_text}) above the required 0 Hz baseline. Increase stiffness-to-mass ratio: add a stiffening rib or flange, thicken the root wall, or trim tip mass to raise Mode 1 frequency.",
                first_frequency
            ),
        };
        result.revision_prompt = Some(prompt);
    }
    result.modes = Some(modes);
    result
}

#[allow(clippy::too_many_arguments)]
fn buckling_result_from_measurements(
    validated: &ValidatedAnalysisRequest,
    material_name: String,
    version: Option<String>,
    node_count: usize,
    element_count: u64,
    factors: &[f64],
    max_displacement: f64,
    elapsed: u64,
    peak_location: Option<[f64; 3]>,
) -> AnalysisRunResult {
    let mut result = base_mode_result(
        validated,
        material_name.clone(),
        version,
        node_count,
        element_count,
        elapsed,
    );
    result.max_displacement_mm = Some(max_displacement);
    let lowest_positive = factors
        .iter()
        .copied()
        .filter(|factor| factor.is_finite() && *factor > 0.0)
        .reduce(f64::min);
    if let Some(factor) = lowest_positive {
        let critical_load_n = factor * validated.load_n;
        let passed = factor >= validated.target_safety_factor;
        let status = if passed { "pass" } else { "fail" };
        result.status = status.to_owned();
        result.passed = passed;
        result.buckling_load_factor = Some(factor);
        result.critical_load_n = Some(critical_load_n);
        result.safety_factor = Some(factor);
        result.summary = format!(
            "CalculiX linear buckling on {} ({} nodes, {} elements): lowest positive buckling load factor {:.3}, critical load {:.2} N under {:.0} N reference load, vs target factor {:.2} ({status}).",
            material_name,
            node_count,
            element_count,
            factor,
            critical_load_n,
            validated.load_n,
            validated.target_safety_factor
        );
        if !passed {
            let peak_text = format_peak_location_mm(peak_location);
            result.revision_prompt = Some(format!(
                "CalculiX buckling FEA reported buckling load factor BLF {:.3} (critical collapse load {:.1} N under {:.0} N applied load, below target BLF {:.2}; first mode peak displacement near {peak_text}). Increase the cross-section second moment of area, add a web stiffener, or thicken the slender wall to raise the critical buckling load above {:.1} N.",
                factor,
                critical_load_n,
                validated.load_n,
                validated.target_safety_factor,
                validated.target_safety_factor * validated.load_n
            ));
        }
    } else {
        result.status = "fail".to_owned();
        result.passed = false;
        let warning = "all CalculiX buckling load factors are negative; the applied load puts the structure in tension and no buckling mode occurs in the load direction".to_owned();
        result.warnings.push(warning.clone());
        result.summary = format!(
            "CalculiX linear buckling on {} ({} nodes, {} elements) produced no positive buckling load factor: {warning}.",
            material_name, node_count, element_count
        );
        let peak_text = format_peak_location_mm(peak_location);
        result.revision_prompt = Some(format!(
            "CalculiX buckling FEA produced no positive buckling load factor under {:.0} N applied load (target BLF {:.2}; first mode peak displacement near {peak_text}), so the critical collapse load could not be confirmed above the applied load. Increase the cross-section second moment of area, add a web stiffener, or thicken the slender wall to raise the critical buckling load.",
            validated.load_n, validated.target_safety_factor
        ));
    }
    result
}

struct ThermalMeasurements<'a> {
    node_count: usize,
    element_count: u64,
    temperatures: &'a HashMap<u64, f64>,
    elapsed: u64,
    peak_location: Option<[f64; 3]>,
}

fn thermal_result_from_measurements(
    validated: &ValidatedAnalysisRequest,
    material_name: String,
    version: Option<String>,
    measurements: ThermalMeasurements<'_>,
) -> AnalysisRunResult {
    let ThermalMeasurements {
        node_count,
        element_count,
        temperatures,
        elapsed,
        peak_location,
    } = measurements;
    let min_temp = temperatures
        .values()
        .copied()
        .filter(|value| value.is_finite())
        .reduce(f64::min)
        .unwrap_or(validated.ambient_temp_c);
    let max_temp = temperatures
        .values()
        .copied()
        .filter(|value| value.is_finite())
        .reduce(f64::max)
        .unwrap_or(validated.ambient_temp_c);
    let delta_t = max_temp - min_temp;
    let limit = validated
        .max_temp_c
        .unwrap_or(validated.material.max_service_temp_c);
    let passed = max_temp <= limit;
    let status = if passed { "pass" } else { "fail" };
    let mut result = base_mode_result(
        validated,
        material_name.clone(),
        version,
        node_count,
        element_count,
        elapsed,
    );
    result.status = status.to_owned();
    result.passed = passed;
    result.min_temp_c = Some(min_temp);
    result.max_temp_c = Some(max_temp);
    result.delta_t_c = Some(delta_t);
    result.max_temp_limit_c = Some(limit);
    result.summary = format!(
        "CalculiX steady-state thermal FEA on {} ({} nodes, {} elements): temperature {:.2} to {:.2} °C, rise {:.2} °C from {:.2} °C ambient under {:.2} W, limit {:.2} °C ({status}).",
        material_name,
        node_count,
        element_count,
        min_temp,
        max_temp,
        delta_t,
        validated.ambient_temp_c,
        validated.heat_load_w,
        limit
    );
    if !passed {
        let peak_text = format_peak_location_mm(peak_location);
        result.revision_prompt = Some(format!(
            "CalculiX thermal FEA reported peak temperature {:.1} °C at {peak_text} (ΔT {:.1} °C, heat load {:.1} W on the {} face, max service temperature limit {:.1} °C). Widen the conduction cross-section between the {} heat-input face and {} heat-sink face, shorten the thermal path, or add heat-spreading thickness/fins near {peak_text} to keep the peak temperature at or below {:.1} °C.",
            max_temp,
            delta_t,
            validated.heat_load_w,
            validated.load_face,
            limit,
            validated.load_face,
            validated.fixed_face,
            limit
        ));
    }
    result
}

async fn run_stage(command: &mut AsyncCommand) -> Result<Output, String> {
    match tokio::time::timeout(STAGE_TIMEOUT, command.output()).await {
        Err(_) => Err(format!("timed out after {} s", STAGE_TIMEOUT.as_secs())),
        Ok(Err(error)) => Err(format!("could not be started: {error}")),
        Ok(Ok(output)) => Ok(output),
    }
}

fn process_failure(program: &str, output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let text = if stderr.trim().is_empty() {
        stdout.trim()
    } else {
        stderr.trim()
    };
    let detail = truncate_message(text, 380);
    format!("{program} exited with {}: {detail}", output.status)
}

/// The failure of one Gmsh + CalculiX attempt, retaining everything needed to
/// report an honest failure if every strategy fails.
struct SolverAttemptFailure {
    stages: Vec<AnalysisStageTrace>,
    detail: String,
    gmsh_log: String,
    ccx_log: String,
}

#[allow(clippy::too_many_arguments)]
async fn run_solver_attempt(
    validated: &ValidatedAnalysisRequest,
    material_name: &str,
    version: &Option<String>,
    solvers: &ResolvedSolvers,
    directory: &Path,
    strategy: &SolverAttemptStrategy,
    started: Instant,
) -> Result<AnalysisRunResult, SolverAttemptFailure> {
    let analysis_type = validated.analysis_type.as_str();
    let mut stages: Vec<AnalysisStageTrace> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut gmsh_log = String::new();
    let mut ccx_log = String::new();
    macro_rules! fail_stage {
        ($id:expr, $label:expr, $stage_start:expr, $message:expr) => {{
            let detail = $message;
            stages.push(stage_trace(
                $id,
                $label,
                "failed",
                $stage_start,
                truncate_message(&detail, 300),
            ));
            return Err(SolverAttemptFailure {
                stages: std::mem::take(&mut stages),
                detail: detail.to_string(),
                gmsh_log: std::mem::take(&mut gmsh_log),
                ccx_log: std::mem::take(&mut ccx_log),
            });
        }};
    }

    let gmsh_started = Instant::now();
    let _ = std::fs::remove_file(directory.join("mesh.inp"));
    let mut gmsh = AsyncCommand::new(&solvers.gmsh);
    gmsh.current_dir(directory)
        .arg("mesh.geo")
        .arg("-3")
        .arg("-order")
        .arg(strategy.element_order.to_string());
    if strategy.element_order == 2 {
        gmsh.arg("-setnumber")
            .arg("Mesh.SecondOrderLinear")
            .arg("1");
    }
    if let Some(size) = validated.mesh_size_mm {
        let scaled = size * strategy.mesh_scale;
        gmsh.arg("-clmax")
            .arg(format!("{scaled:.6}"))
            .arg("-clmin")
            .arg(format!("{:.6}", scaled * 0.25));
    } else if (strategy.mesh_scale - 1.0).abs() > f64::EPSILON {
        gmsh.arg("-setnumber")
            .arg("Mesh.MeshSizeFactor")
            .arg(format!("{:.6}", strategy.mesh_scale));
    }
    gmsh.arg("-format")
        .arg("inp")
        .arg("-o")
        .arg("mesh.inp")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    let gmsh_output = match run_stage(&mut gmsh).await {
        Ok(output) => output,
        Err(error) => fail_stage!(
            "gmsh_mesh",
            "Gmsh tetrahedral mesh",
            gmsh_started,
            format!("gmsh {error}")
        ),
    };
    gmsh_log = format!(
        "{}\n{}",
        String::from_utf8_lossy(&gmsh_output.stdout),
        String::from_utf8_lossy(&gmsh_output.stderr)
    );
    if !gmsh_output.status.success() {
        fail_stage!(
            "gmsh_mesh",
            "Gmsh tetrahedral mesh",
            gmsh_started,
            process_failure("gmsh", &gmsh_output)
        );
    }
    let mesh_inp = match std::fs::read_to_string(directory.join("mesh.inp")) {
        Ok(mesh) => mesh,
        Err(error) => fail_stage!(
            "gmsh_mesh",
            "Gmsh tetrahedral mesh",
            gmsh_started,
            format!("gmsh did not produce mesh.inp: {error}")
        ),
    };
    let nodes = parse_gmsh_inp_nodes(&mesh_inp);
    let element_blocks = parse_gmsh_inp_elements(&mesh_inp);
    let element_count: u64 = element_blocks
        .iter()
        .map(|block| block.elements.len() as u64)
        .sum();
    if nodes.is_empty() || element_count == 0 {
        fail_stage!(
            "gmsh_mesh",
            "Gmsh tetrahedral mesh",
            gmsh_started,
            format!(
                "gmsh produced no tetrahedral mesh (nodes={}, elements={element_count})",
                nodes.len()
            )
        );
    }
    if gmsh_volume_count(&gmsh_log).is_some_and(|count| count > 1) {
        warnings.push(
            "Multi-part assembly solved with bonded conformal contact at touching faces."
                .to_owned(),
        );
    }
    stages.push(stage_trace(
        "gmsh_mesh",
        "Gmsh tetrahedral mesh",
        "done",
        gmsh_started,
        format!(
            "Meshed {} nodes and {element_count} 3D solid elements",
            nodes.len()
        ),
    ));

    let boundary_started = Instant::now();
    let modal = analysis_type == "modal";
    let attached_nodes = attached_node_ids(&element_blocks);
    let fixed_tolerance =
        face_band_tolerance(&nodes, &validated.fixed_face, strategy.face_tol_fraction);
    let fixed_nodes = keep_attached_nodes(
        &select_face_nodes(&nodes, &validated.fixed_face, fixed_tolerance),
        &attached_nodes,
    );
    if fixed_nodes.is_empty() {
        fail_stage!(
            "boundary_setup",
            "Boundary condition setup",
            boundary_started,
            format!(
                "could not select boundary nodes on fixed face '{}' (0 nodes)",
                validated.fixed_face
            )
        );
    }
    let selected_load_nodes = if modal {
        Vec::new()
    } else {
        let load_tolerance =
            face_band_tolerance(&nodes, &validated.load_face, strategy.face_tol_fraction);
        let selected = keep_attached_nodes(
            &select_face_nodes(&nodes, &validated.load_face, load_tolerance),
            &attached_nodes,
        );
        if selected.is_empty() {
            fail_stage!(
                "boundary_setup",
                "Boundary condition setup",
                boundary_started,
                format!(
                    "could not select boundary nodes on fixed face '{}' ({} nodes) or load face '{}' (0 nodes)",
                    validated.fixed_face,
                    fixed_nodes.len(),
                    validated.load_face
                )
            );
        }
        selected
    };
    let mut load_nodes = if modal {
        Vec::new()
    } else {
        let free = free_load_nodes(&fixed_nodes, &selected_load_nodes);
        if free.is_empty() {
            fail_stage!(
                "boundary_setup",
                "Boundary condition setup",
                boundary_started,
                format!(
                    "all nodes on load face '{}' are constrained by fixed_face '{}'; no free loaded nodes remain to apply the load",
                    validated.load_face, validated.fixed_face
                )
            );
        }
        free
    };
    let component_count;
    let reachable;
    if modal {
        let adjacency = element_node_adjacency(&element_blocks);
        component_count = connected_component_count(&adjacency);
        reachable = reachable_from_seeds(&fixed_nodes, &adjacency);
        if reachable.is_empty() {
            fail_stage!(
                "boundary_setup",
                "Boundary condition setup",
                boundary_started,
                format!(
                    "fixed face '{}' nodes are not part of any 3D solid element",
                    validated.fixed_face
                )
            );
        }
    } else {
        component_count =
            match verify_load_path_connected(&element_blocks, &fixed_nodes, &load_nodes) {
                Ok(count) => count,
                Err(detail) => fail_stage!(
                    "boundary_setup",
                    "Boundary condition setup",
                    boundary_started,
                    detail
                ),
            };
        reachable = reachable_nodes_from_fixed(&element_blocks, &fixed_nodes);
        load_nodes.retain(|node| reachable.contains(node));
        if load_nodes.is_empty() {
            fail_stage!(
                "boundary_setup",
                "Boundary condition setup",
                boundary_started,
                "the loaded face is not structurally connected to the fixed face; ensure mating parts touch cleanly with no air gap"
            );
        }
    }
    if component_count > 1 {
        warnings.push(
            "assembly contains detached volume(s) not structurally connected to the primary load path"
                .to_owned(),
        );
    }
    let (solved_nodes, solved_blocks, solved_element_count) = if component_count > 1 {
        let filtered_blocks: Vec<GmshElementBlock> = element_blocks
            .iter()
            .filter_map(|block| {
                let elements: Vec<(u64, Vec<u64>)> = block
                    .elements
                    .iter()
                    .filter(|(_, connectivity)| {
                        connectivity.iter().all(|node| reachable.contains(node))
                    })
                    .cloned()
                    .collect();
                if elements.is_empty() {
                    None
                } else {
                    Some(GmshElementBlock {
                        element_type: block.element_type.clone(),
                        elements,
                    })
                }
            })
            .collect();
        let filtered_nodes: Vec<(u64, [f64; 3])> = nodes
            .iter()
            .filter(|(id, _)| reachable.contains(id))
            .copied()
            .collect();
        let count: u64 = filtered_blocks
            .iter()
            .map(|block| block.elements.len() as u64)
            .sum();
        (filtered_nodes, filtered_blocks, count)
    } else {
        (nodes, element_blocks, element_count)
    };
    let boundary_detail = if modal {
        format!(
            "Clamped {} nodes on fixed face '{}' for free vibration; {} connected component(s)",
            fixed_nodes.len(),
            validated.fixed_face,
            component_count
        )
    } else {
        format!(
            "Fixed face '{}' ({} nodes), loaded face '{}' ({} free nodes), {} connected component(s)",
            validated.fixed_face,
            fixed_nodes.len(),
            validated.load_face,
            load_nodes.len(),
            component_count
        )
    };
    stages.push(stage_trace(
        "boundary_setup",
        "Boundary condition setup",
        "done",
        boundary_started,
        boundary_detail,
    ));

    let solve_started = Instant::now();
    let deck = match analysis_type {
        "modal" => build_modal_deck_from_parsed(
            &solved_nodes,
            &solved_blocks,
            &fixed_nodes,
            validated.num_modes,
            validated.material.e_mpa,
            validated.material.nu,
            validated.material.density_g_cm3,
        ),
        "buckling" => build_buckling_deck_from_parsed(
            &solved_nodes,
            &solved_blocks,
            &fixed_nodes,
            &load_nodes,
            validated.load_n,
            validated.load_direction,
            validated.material.e_mpa,
            validated.material.nu,
        ),
        "thermal" => build_thermal_deck_from_parsed(
            &solved_nodes,
            &solved_blocks,
            &fixed_nodes,
            &load_nodes,
            validated.ambient_temp_c,
            validated.heat_load_w,
            validated.material.k_w_mk,
        ),
        "fatigue" => build_static_deck_from_parsed(
            &solved_nodes,
            &solved_blocks,
            &fixed_nodes,
            &load_nodes,
            validated.load_n,
            validated.load_direction,
            validated.material.e_mpa,
            validated.material.nu,
            "Dawn CAD CalculiX fatigue base static analysis",
        ),
        _ => build_static_deck_from_parsed(
            &solved_nodes,
            &solved_blocks,
            &fixed_nodes,
            &load_nodes,
            validated.load_n,
            validated.load_direction,
            validated.material.e_mpa,
            validated.material.nu,
            "Dawn CAD CalculiX static structural analysis",
        ),
    };
    for artifact in ["job.inp", "job.frd", "job.dat", "job.sta", "job.cvg"] {
        let _ = std::fs::remove_file(directory.join(artifact));
    }
    if let Err(error) = std::fs::write(directory.join("job.inp"), deck) {
        fail_stage!(
            "calculix_solve",
            "CalculiX solve",
            solve_started,
            format!("could not write job.inp: {error}")
        );
    }
    let mut ccx = AsyncCommand::new(&solvers.ccx);
    ccx.current_dir(directory)
        .arg("-i")
        .arg("job")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    let ccx_output = match run_stage(&mut ccx).await {
        Ok(output) => output,
        Err(error) => fail_stage!(
            "calculix_solve",
            "CalculiX solve",
            solve_started,
            format!("ccx {error}")
        ),
    };
    ccx_log = format!(
        "{}\n{}",
        String::from_utf8_lossy(&ccx_output.stdout),
        String::from_utf8_lossy(&ccx_output.stderr)
    );
    if !ccx_output.status.success() {
        fail_stage!(
            "calculix_solve",
            "CalculiX solve",
            solve_started,
            process_failure("ccx", &ccx_output)
        );
    }
    let frd_text = match std::fs::read_to_string(directory.join("job.frd")) {
        Ok(text) => text,
        Err(error) => fail_stage!(
            "calculix_solve",
            "CalculiX solve",
            solve_started,
            format!("ccx completed without producing job.frd: {error}")
        ),
    };
    let dat_text = if analysis_type == "modal" || analysis_type == "buckling" {
        match std::fs::read_to_string(directory.join("job.dat")) {
            Ok(text) => Some(text),
            Err(error) => fail_stage!(
                "calculix_solve",
                "CalculiX solve",
                solve_started,
                format!("ccx completed without producing job.dat: {error}")
            ),
        }
    } else {
        None
    };
    stages.push(stage_trace(
        "calculix_solve",
        "CalculiX solve",
        "done",
        solve_started,
        format!("ccx completed the {analysis_type} solve"),
    ));

    let post_started = Instant::now();
    let (mut result, peak_location, surface_field) = match analysis_type {
        "modal" => {
            let modes = parse_modal_dat(dat_text.as_deref().unwrap_or(""));
            if modes.is_empty() {
                fail_stage!(
                    "post_process",
                    "Post-processing",
                    post_started,
                    "CalculiX frequency solve produced no eigenmodes in job.dat"
                );
            }
            let fields = match parse_frd_fields(&frd_text) {
                Ok(fields) => fields,
                Err(detail) => fail_stage!(
                    "post_process",
                    "Post-processing",
                    post_started,
                    detail
                ),
            };
            if fields.displacements.is_empty() {
                fail_stage!(
                    "post_process",
                    "Post-processing",
                    post_started,
                    "CalculiX modal job.frd contains no nodal DISP mode-shape records"
                );
            }
            let magnitudes = displacement_magnitudes(&fields.displacements);
            let max_displacement = max_map_value(&magnitudes).unwrap_or(0.0);
            let peak = peak_node_position(&solved_nodes, &magnitudes);
            let field = match extract_surface_field(
                &solved_nodes,
                &solved_blocks,
                &magnitudes,
                Some(&fields.displacements),
                "Mode 1 Displacement",
                "mm",
            ) {
                Ok(field) => Some(field),
                Err(error) => {
                    warnings.push(format!("3D contour field omitted: {error}"));
                    None
                }
            };
            let result = modal_result_from_measurements(
                validated,
                material_name.to_owned(),
                version.clone(),
                solved_nodes.len(),
                solved_element_count,
                modes,
                max_displacement,
                elapsed_ms(started),
                peak,
            );
            (result, peak, field)
        }
        "buckling" => {
            let factors = parse_buckling_dat(dat_text.as_deref().unwrap_or(""));
            if factors.is_empty() {
                fail_stage!(
                    "post_process",
                    "Post-processing",
                    post_started,
                    "CalculiX buckling solve produced no load factors in job.dat"
                );
            }
            let fields = match parse_frd_fields(&frd_text) {
                Ok(fields) => fields,
                Err(detail) => fail_stage!(
                    "post_process",
                    "Post-processing",
                    post_started,
                    detail
                ),
            };
            if fields.displacements.is_empty() {
                fail_stage!(
                    "post_process",
                    "Post-processing",
                    post_started,
                    "CalculiX buckling job.frd contains no nodal DISP mode-shape records"
                );
            }
            let magnitudes = displacement_magnitudes(&fields.displacements);
            let max_displacement = max_map_value(&magnitudes).unwrap_or(0.0);
            let peak = peak_node_position(&solved_nodes, &magnitudes);
            let field = match extract_surface_field(
                &solved_nodes,
                &solved_blocks,
                &magnitudes,
                Some(&fields.displacements),
                "Buckling Mode 1",
                "rel",
            ) {
                Ok(field) => Some(field),
                Err(error) => {
                    warnings.push(format!("3D contour field omitted: {error}"));
                    None
                }
            };
            let result = buckling_result_from_measurements(
                validated,
                material_name.to_owned(),
                version.clone(),
                solved_nodes.len(),
                solved_element_count,
                &factors,
                max_displacement,
                elapsed_ms(started),
                peak,
            );
            (result, peak, field)
        }
        "thermal" => {
            let fields = match parse_frd_fields(&frd_text) {
                Ok(fields) => fields,
                Err(detail) => fail_stage!(
                    "post_process",
                    "Post-processing",
                    post_started,
                    detail
                ),
            };
            if fields.temperatures.is_empty() {
                fail_stage!(
                    "post_process",
                    "Post-processing",
                    post_started,
                    "CalculiX thermal job.frd contains no nodal NDTEMP records"
                );
            }
            let peak = peak_node_position(&solved_nodes, &fields.temperatures);
            let field = match extract_surface_field(
                &solved_nodes,
                &solved_blocks,
                &fields.temperatures,
                None,
                "Temperature",
                "°C",
            ) {
                Ok(field) => Some(field),
                Err(error) => {
                    warnings.push(format!("3D contour field omitted: {error}"));
                    None
                }
            };
            let result = thermal_result_from_measurements(
                validated,
                material_name.to_owned(),
                version.clone(),
                ThermalMeasurements {
                    node_count: solved_nodes.len(),
                    element_count: solved_element_count,
                    temperatures: &fields.temperatures,
                    elapsed: elapsed_ms(started),
                    peak_location: peak,
                },
            );
            (result, peak, field)
        }
        "fatigue" => {
            let fields = match parse_frd_fields(&frd_text) {
                Ok(fields) => fields,
                Err(detail) => fail_stage!(
                    "post_process",
                    "Post-processing",
                    post_started,
                    detail
                ),
            };
            let (max_displacement, max_von_mises) = match parse_frd_results(&frd_text) {
                Ok(pair) => pair,
                Err(detail) => fail_stage!(
                    "post_process",
                    "Post-processing",
                    post_started,
                    detail
                ),
            };
            let peak = peak_node_position(&solved_nodes, &fields.stresses);
            let field = match extract_surface_field(
                &solved_nodes,
                &solved_blocks,
                &fields.stresses,
                Some(&fields.displacements),
                "Von Mises Stress",
                "MPa",
            ) {
                Ok(field) => Some(field),
                Err(error) => {
                    warnings.push(format!("3D contour field omitted: {error}"));
                    None
                }
            };
            let result = fatigue_result_from_measurements(
                validated,
                material_name.to_owned(),
                version.clone(),
                solved_nodes.len(),
                solved_element_count,
                max_displacement,
                max_von_mises,
                elapsed_ms(started),
                peak,
            );
            (result, peak, field)
        }
        _ => {
            let fields = match parse_frd_fields(&frd_text) {
                Ok(fields) => fields,
                Err(detail) => fail_stage!(
                    "post_process",
                    "Post-processing",
                    post_started,
                    detail
                ),
            };
            let (max_displacement, max_von_mises) = match parse_frd_results(&frd_text) {
                Ok(pair) => pair,
                Err(detail) => fail_stage!(
                    "post_process",
                    "Post-processing",
                    post_started,
                    detail
                ),
            };
            let peak = peak_node_position(&solved_nodes, &fields.stresses);
            let field = match extract_surface_field(
                &solved_nodes,
                &solved_blocks,
                &fields.stresses,
                Some(&fields.displacements),
                "Von Mises Stress",
                "MPa",
            ) {
                Ok(field) => Some(field),
                Err(error) => {
                    warnings.push(format!("3D contour field omitted: {error}"));
                    None
                }
            };
            let result = analysis_result_from_measurements(
                validated,
                material_name.to_owned(),
                version.clone(),
                solved_nodes.len(),
                solved_element_count,
                max_displacement,
                max_von_mises,
                elapsed_ms(started),
                peak,
            );
            (result, peak, field)
        }
    };
    result.warnings.extend(warnings);
    result.peak_location_mm = peak_location;
    result.fixed_node_count = Some(fixed_nodes.len() as u64);
    result.load_node_count = Some(load_nodes.len() as u64);
    result.field = surface_field;
    let post_detail = match result.field.as_ref() {
        Some(field) => format!(
            "Extracted {} exterior contour ({} triangles, {} vertices)",
            field.field_name,
            field.indices.len() / 3,
            field.positions.len() / 3
        ),
        None => "Processed result without a 3D surface contour".to_owned(),
    };
    stages.push(stage_trace(
        "post_process",
        "Post-processing",
        "done",
        post_started,
        post_detail,
    ));
    result.stages = stages;
    result.solver_log_excerpt = build_solver_log_excerpt(&gmsh_log, &ccx_log);
    Ok(result)
}

/// Run the full STEP -> Gmsh tet mesh -> CalculiX solve -> `.frd` parse
/// pipeline with a deterministic three-strategy self-healing auto-repair loop.
/// Solver unavailability is reported honestly with no metrics.
pub async fn run_calculix_analysis(
    request: &AnalysisRunRequest,
    step_bytes: &[u8],
) -> AnalysisRunResult {
    let started = Instant::now();
    run_calculix_analysis_inner(request, step_bytes, resolve_solver_paths(), started).await
}

async fn run_calculix_analysis_inner(
    request: &AnalysisRunRequest,
    step_bytes: &[u8],
    solvers: Option<ResolvedSolvers>,
    started: Instant,
) -> AnalysisRunResult {
    let validated = match validate_run_request(request) {
        Ok(validated) => validated,
        Err(detail) => {
            let clean = truncate_message(&detail, 400);
            return unsolved_result(
                request,
                &request.material,
                None,
                "error",
                format!("analysis request is invalid: {clean}"),
                vec![clean],
                elapsed_ms(started),
            );
        }
    };
    let material_name = validated.material.name.clone();
    let Some(solvers) = solvers else {
        return unavailable_result(request, &material_name, elapsed_ms(started));
    };
    let version = solver_version_string(&solvers).await;
    let mut stages: Vec<AnalysisStageTrace> = Vec::new();
    macro_rules! fail_stage {
        ($id:expr, $label:expr, $stage_start:expr, $message:expr) => {{
            let detail = $message;
            stages.push(stage_trace(
                $id,
                $label,
                "failed",
                $stage_start,
                truncate_message(&detail, 300),
            ));
            return failed_result(
                request,
                &material_name,
                version.clone(),
                elapsed_ms(started),
                &detail,
                std::mem::take(&mut stages),
                "",
                "",
            );
        }};
    }

    let step_started = Instant::now();
    let directory = match tempfile::tempdir() {
        Ok(directory) => directory,
        Err(error) => fail_stage!(
            "step_load",
            "Load STEP artifact",
            step_started,
            format!("could not create a temporary analysis directory: {error}")
        ),
    };
    if let Err(error) = std::fs::write(directory.path().join("model.step"), step_bytes) {
        fail_stage!(
            "step_load",
            "Load STEP artifact",
            step_started,
            format!("could not write the STEP model: {error}")
        );
    }
    let geo_script = build_gmsh_geo_script("model.step");
    if let Err(error) = std::fs::write(directory.path().join("mesh.geo"), geo_script) {
        fail_stage!(
            "step_load",
            "Load STEP artifact",
            step_started,
            format!("could not write the Gmsh geometry wrapper: {error}")
        );
    }
    stages.push(stage_trace(
        "step_load",
        "Load STEP artifact",
        "done",
        step_started,
        format!(
            "Loaded {} byte STEP artifact and wrote the Gmsh OpenCASCADE wrapper",
            step_bytes.len()
        ),
    ));

    let strategies = solver_attempt_strategies();
    let mut failed_elapsed_ms = 0u64;
    let mut last_failure: Option<SolverAttemptFailure> = None;
    let mut combined_gmsh_log = String::new();
    let mut combined_ccx_log = String::new();
    let mut recovered: Option<(AnalysisRunResult, usize)> = None;
    for (index, strategy) in strategies.iter().enumerate() {
        let attempt_started = Instant::now();
        match run_solver_attempt(
            &validated,
            &material_name,
            &version,
            &solvers,
            directory.path(),
            strategy,
            started,
        )
        .await
        {
            Ok(result) => {
                recovered = Some((result, index));
                break;
            }
            Err(failure) => {
                failed_elapsed_ms =
                    failed_elapsed_ms.saturating_add(elapsed_ms(attempt_started));
                if !failure.gmsh_log.trim().is_empty() {
                    let _ = writeln!(
                        combined_gmsh_log,
                        "--- attempt {} ({}) gmsh log ---",
                        index + 1,
                        strategy.label
                    );
                    combined_gmsh_log.push_str(&failure.gmsh_log);
                    combined_gmsh_log.push('\n');
                }
                if !failure.ccx_log.trim().is_empty() {
                    let _ = writeln!(
                        combined_ccx_log,
                        "--- attempt {} ({}) ccx log ---",
                        index + 1,
                        strategy.label
                    );
                    combined_ccx_log.push_str(&failure.ccx_log);
                    combined_ccx_log.push('\n');
                }
                last_failure = Some(failure);
            }
        }
    }

    let Some((mut result, recovered_index)) = recovered else {
        let failure = last_failure.expect("at least one solver attempt must run");
        let SolverAttemptFailure {
            stages: attempt_stages,
            detail,
            gmsh_log: last_gmsh_log,
            ccx_log: last_ccx_log,
        } = failure;
        let step_stage = stages.pop().expect("step_load stage");
        let mut failed_stages = vec![step_stage];
        failed_stages.extend(attempt_stages);
        let gmsh_log = if combined_gmsh_log.trim().is_empty() {
            last_gmsh_log
        } else {
            combined_gmsh_log
        };
        let ccx_log = if combined_ccx_log.trim().is_empty() {
            last_ccx_log
        } else {
            combined_ccx_log
        };
        return failed_result(
            request,
            &material_name,
            version,
            elapsed_ms(started),
            &detail,
            failed_stages,
            &gmsh_log,
            &ccx_log,
        );
    };

    let step_stage = stages.pop().expect("step_load stage");
    let mut all_stages = Vec::with_capacity(result.stages.len() + 2);
    all_stages.push(step_stage);
    if recovered_index > 0 {
        let strategy = &strategies[recovered_index];
        let failure_reason = last_failure
            .as_ref()
            .map(|failure| failure.detail.clone())
            .unwrap_or_default();
        all_stages.push(solver_auto_repair_trace(
            strategy,
            &failure_reason,
            failed_elapsed_ms,
        ));
        result.warnings.push(solver_auto_repair_warning(strategy));
    }
    all_stages.append(&mut result.stages);
    result.stages = all_stages;
    result
}

#[allow(clippy::too_many_arguments)]
fn analysis_result_from_measurements(
    validated: &ValidatedAnalysisRequest,
    material_name: String,
    version: Option<String>,
    node_count: usize,
    element_count: u64,
    max_displacement: f64,
    max_von_mises: f64,
    elapsed: u64,
    peak_location: Option<[f64; 3]>,
) -> AnalysisRunResult {
    let yield_mpa = validated.material.yield_mpa;
    if validated.load_n > 0.0 && (!max_von_mises.is_finite() || max_von_mises <= 0.0) {
        return zero_stress_error(
            validated,
            material_name,
            version,
            node_count,
            element_count,
            max_displacement,
            max_von_mises,
            elapsed,
        );
    }
    let safety_factor = if max_von_mises > 0.0 && max_von_mises.is_finite() {
        let value = yield_mpa / max_von_mises;
        value.is_finite().then_some(value)
    } else {
        None
    };
    let passed = match safety_factor {
        Some(value) => value >= validated.target_safety_factor,
        None => false,
    };
    let status = if passed { "pass" } else { "fail" };
    let safety_text = safety_factor.map_or_else(|| "n/a".to_owned(), |v| format!("{v:.2}"));
    let summary = format!(
        "CalculiX static FEA on {} ({} nodes, {} elements): peak Von Mises {:.2} MPa, max displacement {:.4} mm, safety factor {} vs target {:.2} ({status}).",
        material_name,
        node_count,
        element_count,
        max_von_mises,
        max_displacement,
        safety_text,
        validated.target_safety_factor
    );
    let revision_prompt = if !passed {
        let factor = safety_factor.unwrap_or(0.0);
        let peak_text = format_peak_location_mm(peak_location);
        Some(format!(
            "CalculiX static FEA reported peak Von Mises stress {:.1} MPa at {peak_text} (safety factor SF = {:.2} vs target SF {:.2}) under {:.0} N on the {} face. Thicken the load-bearing wall, add a fillet, or add a gusset rib near {peak_text} to reach SF >= {:.2}.",
            max_von_mises,
            factor,
            validated.target_safety_factor,
            validated.load_n,
            validated.load_face,
            validated.target_safety_factor
        ))
    } else {
        None
    };

    let mut result = base_mode_result(
        validated,
        material_name,
        version,
        node_count,
        element_count,
        elapsed,
    );
    result.analysis_type = "static_structural".to_owned();
    result.status = status.to_owned();
    result.passed = passed;
    result.max_von_mises_mpa = Some(max_von_mises);
    result.max_displacement_mm = Some(max_displacement);
    result.safety_factor = safety_factor;
    result.summary = summary;
    result.revision_prompt = revision_prompt;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    const MESH: &str = "\
*Heading
** Generated by Gmsh
*NODE
1, 0, 0, 0
2, 10, 0, 0
3, 10, 10, 0
4, 0, 10, 0
5, 0, 0, 10
6, 10, 0, 10
7, 10, 10, 10
8, 0, 10, 10
*ELEMENT, type=C3D4, ELSET=element1
1, 1, 2, 3, 4
2, 5, 6, 7, 8
*END
";

    const FRD: &str = "\
    1C
    1UUSER
    2C                         8                               1
 -4  DISP        4    1
 -5  D1          1    2    1    0
 -5  D2          1    2    2    0
 -5  D3          1    2    3    0
 -1         1 3.00000E-03 4.00000E-03 0.00000E+00
 -1         2 1.00000E-03-2.00000E-03 0.00000E+00
 -3
 -4  STRESS      6    1
 -5  SXX         1    4    1    1
 -5  SYY         1    4    2    2
 -5  SZZ         1    4    3    3
 -5  SXY         1    4    1    2
 -5  SYZ         1    4    2    3
 -5  SZX         1    4    3    1
 -1         1 1.20000E+02 8.00000E+01 8.00000E+01 0.00000E+00 0.00000E+00 0.00000E+00
 -1         2 1.00000E+02 1.00000E+02 1.00000E+02 4.00000E+01 0.00000E+00 0.00000E+00
 -3
";

    fn valid_request() -> AnalysisRunRequest {
        AnalysisRunRequest {
            design_id: "a".repeat(64),
            analysis_type: "static_structural".to_owned(),
            material: "6061-T6".to_owned(),
            fixed_face: "min_z".to_owned(),
            load_face: "max_z".to_owned(),
            load_n: 200.0,
            load_direction: [0.0, 0.0, -1.0],
            target_safety_factor: 2.0,
            mesh_size_mm: None,
            num_modes: None,
            operating_freq_hz: None,
            ambient_temp_c: None,
            heat_load_w: None,
            max_temp_c: None,
            stress_ratio_r: None,
            target_cycles: None,
        }
    }

    #[test]
    fn gmsh_inp_nodes_and_elements_parse() {
        let nodes = parse_gmsh_inp_nodes(MESH);
        assert_eq!(nodes.len(), 8);
        assert_eq!(nodes[0], (1, [0.0, 0.0, 0.0]));
        assert_eq!(nodes[6], (7, [10.0, 10.0, 10.0]));
        assert_eq!(count_gmsh_elements(MESH), 2);
    }

    #[test]
    fn face_selection_finds_extreme_nodes() {
        let nodes = parse_gmsh_inp_nodes(MESH);
        assert_eq!(select_face_nodes(&nodes, "min_x", 1e-6), vec![1, 4, 5, 8]);
        assert_eq!(select_face_nodes(&nodes, "max_x", 1e-6), vec![2, 3, 6, 7]);
        assert_eq!(select_face_nodes(&nodes, "min_y", 1e-6), vec![1, 2, 5, 6]);
        assert_eq!(select_face_nodes(&nodes, "max_y", 1e-6), vec![3, 4, 7, 8]);
        assert_eq!(select_face_nodes(&nodes, "min_z", 1e-6), vec![1, 2, 3, 4]);
        assert_eq!(select_face_nodes(&nodes, "max_z", 1e-6), vec![5, 6, 7, 8]);
        assert!(select_face_nodes(&nodes, "top", 1e-6).is_empty());
    }

    #[test]
    fn deck_uses_mm_n_mpa_units_and_normalises_direction() {
        let deck = build_calculix_deck(
            MESH,
            &[1, 2, 4],
            &[3],
            100.0,
            [0.0, 0.0, -2.0],
            68_900.0,
            0.33,
        );
        assert!(deck.contains("*ELEMENT, TYPE=C3D4, ELSET=EALL"));
        assert!(deck.contains("*MATERIAL, NAME=DAWNMAT"));
        assert!(deck.contains("6.890000e4, 3.300000e-1"));
        assert!(deck.contains("3, 3, -1.000000000e2"));
        assert!(!deck.contains("3, 3, -2.000000000e2"));
        assert!(deck.contains("*BOUNDARY\n1, 1, 3, 0.0\n2, 1, 3, 0.0\n4, 1, 3, 0.0\n"));
        assert!(deck.contains("*NODE FILE\nU\n*EL FILE\nS\n*END STEP"));
    }

    #[test]
    fn deck_distributes_load_across_loaded_nodes() {
        let deck = build_calculix_deck(MESH, &[1], &[2, 3], 200.0, [1.0, 0.0, 0.0], 68_900.0, 0.33);
        assert!(deck.contains("2, 1, 1.000000000e2"));
        assert!(deck.contains("3, 1, 1.000000000e2"));
    }

    #[test]
    fn frd_parser_computes_exact_stress_and_displacement() {
        let (displacement, stress) = parse_frd_results(FRD).unwrap();
        assert!((displacement - 0.005).abs() < 1e-12);
        assert!((stress - 4800.0_f64.sqrt()).abs() < 1e-9);
        assert!((stress - 69.282_032_302_755_09).abs() < 1e-6);
    }

    #[test]
    fn frd_parser_rejects_missing_blocks() {
        let only_disp = "\
 -4  DISP        4    1
 -1         1 3.00000E-03 4.00000E-03 0.00000E+00
 -3
";
        assert!(parse_frd_results(only_disp).is_err());
        let only_stress = "\
 -4  STRESS      6    1
 -1         1 1.20000E+02 8.00000E+01 8.00000E+01 0.00000E+00 0.00000E+00 0.00000E+00
 -3
";
        assert!(parse_frd_results(only_stress).is_err());
    }

    #[test]
    fn request_validation_enforces_engineering_bounds() {
        let validated = validate_run_request(&AnalysisRunRequest {
            load_direction: [0.0, 0.0, -2.0],
            ..valid_request()
        })
        .unwrap();
        assert_eq!(validated.material.name, "6061-T6");
        assert!((validated.load_direction[2] + 1.0).abs() < 1e-12);
        assert!((validated.material.e_mpa - 68_900.0).abs() < 1e-6);

        let mut request = valid_request();
        request.design_id = "not-a-sha256".to_owned();
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.fixed_face = "side".to_owned();
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.load_face = request.fixed_face.clone();
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.load_n = 0.0;
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.load_n = f64::NAN;
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.load_n = 1e7 + 1.0;
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.load_direction = [0.0, 0.0, 0.0];
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.target_safety_factor = 0.4;
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.target_safety_factor = 21.0;
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.mesh_size_mm = Some(-1.0);
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.mesh_size_mm = Some(0.01);
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.mesh_size_mm = Some(1000.1);
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.mesh_size_mm = Some(0.2);
        assert!(validate_run_request(&request).is_ok());

        let mut request = valid_request();
        request.mesh_size_mm = Some(1000.0);
        assert!(validate_run_request(&request).is_ok());

        let mut request = valid_request();
        request.material = "unobtainium".to_owned();
        assert!(validate_run_request(&request).is_err());
    }

    #[test]
    fn gmsh_inp_keeps_only_3d_continuum_elements_and_joins_continuation_lines() {
        let mesh = "\
*Heading
** Generated by Gmsh
*NODE
1, 0, 0, 0
2, 1, 0, 0
3, 1, 1, 0
4, 0, 1, 0
5, 0, 0, 1
6, 1, 0, 1
7, 1, 1, 1
8, 0, 1, 1
9, 0.5, 0.5, 1
10, 0.5, 0.5, 0
*ELEMENT, TYPE=T3D2, ELSET=line
1, 1, 2
*ELEMENT, TYPE=CPS3, ELSET=shell
2, 1, 2, 3
*ELEMENT, TYPE=C3D4, ELSET=element1
3, 1, 2, 3, 4
*ELEMENT, TYPE=C3D10, ELSET=element2
4, 1, 2, 3, 4, 5,
6, 7, 8, 9, 10
*END
";
        assert_eq!(count_gmsh_elements(mesh), 2);
        let blocks = parse_gmsh_inp_elements(mesh);
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].element_type, "C3D4");
        assert_eq!(blocks[0].elements, vec![(3, vec![1, 2, 3, 4])]);
        assert_eq!(blocks[1].element_type, "C3D10");
        assert_eq!(
            blocks[1].elements,
            vec![(4, vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10])]
        );

        let deck = build_calculix_deck(mesh, &[1], &[5], 100.0, [0.0, 0.0, -1.0], 68_900.0, 0.33);
        assert!(deck.contains("*ELEMENT, TYPE=C3D4, ELSET=EALL"));
        assert!(deck.contains("*ELEMENT, TYPE=C3D10, ELSET=EALL"));
        assert!(!deck.contains("TYPE=T3D2"));
        assert!(!deck.contains("TYPE=CPS3"));
        assert!(deck.contains("3, 1, 2, 3, 4\n"));
        assert!(deck.contains("4, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10\n"));
    }

    #[test]
    fn orphan_surface_nodes_are_excluded_from_boundary_and_load_blocks() {
        let mesh = "\
*Heading
** Mesh with two orphan surface nodes (9, 10)
*NODE
1, 0, 0, 0
2, 10, 0, 0
3, 10, 10, 0
4, 0, 10, 0
5, 0, 0, 10
6, 10, 0, 10
7, 10, 10, 10
8, 0, 10, 10
9, 999, 999, 999
10, 999, 999, 999
*ELEMENT, type=C3D4, ELSET=element1
1, 1, 2, 3, 4
2, 5, 6, 7, 8
*END
";
        let static_deck = build_calculix_deck(
            mesh,
            &[1, 2, 4, 9],
            &[3, 6, 9, 10],
            300.0,
            [1.0, 0.0, 0.0],
            68_900.0,
            0.33,
        );
        let boundary_start = static_deck.find("*BOUNDARY\n").expect("boundary");
        let boundary_end = boundary_start
            + static_deck[boundary_start..]
                .find("*STEP")
                .expect("step after boundary");
        let boundary = &static_deck[boundary_start..boundary_end];
        assert!(boundary.contains("1, 1, 3, 0.0"));
        assert!(boundary.contains("2, 1, 3, 0.0"));
        assert!(boundary.contains("4, 1, 3, 0.0"));
        assert!(!boundary.contains("9, 1, 3"), "{boundary}");
        let cload_start = static_deck.find("*CLOAD\n").expect("cload");
        let cload_end = cload_start
            + static_deck[cload_start..]
                .find("*NODE FILE")
                .expect("node file");
        let cload = &static_deck[cload_start..cload_end];
        assert!(cload.contains("3, 1,"));
        assert!(cload.contains("6, 1,"));
        assert!(!cload.contains("9, 1,"), "{cload}");
        assert!(!cload.contains("10, 1,"), "{cload}");

        let modal_deck =
            build_calculix_modal_deck(mesh, &[1, 9], 4, 68_900.0, 0.33, 2.7);
        assert!(modal_deck.contains("1, 1, 3, 0.0"));
        assert!(!modal_deck.contains("9, 1, 3, 0.0"), "{modal_deck}");

        let buckling_deck = build_calculix_buckling_deck(
            mesh,
            &[1, 9],
            &[6, 10],
            200.0,
            [0.0, 0.0, -1.0],
            68_900.0,
            0.33,
        );
        assert!(!buckling_deck.contains("9, 1, 3, 0.0"), "{buckling_deck}");
        assert!(!buckling_deck.contains("10, 3,"), "{buckling_deck}");

        let thermal_deck =
            build_calculix_thermal_deck(mesh, &[1, 9], &[2, 10], 25.0, 15.0, 167.0);
        assert!(thermal_deck.contains("1, 11, 11,"));
        assert!(!thermal_deck.contains("9, 11, 11,"), "{thermal_deck}");
        assert!(thermal_deck.contains("2, 11,"));
        assert!(!thermal_deck.contains("10, 11,"), "{thermal_deck}");
    }

    #[test]
    fn overlapping_fixed_and_load_nodes_are_excluded_from_loaded_nodes() {
        assert_eq!(free_load_nodes(&[1, 2], &[2, 3, 4]), vec![3, 4]);
        assert!(free_load_nodes(&[1, 2], &[2, 1]).is_empty());
        let deck = build_calculix_deck(
            MESH,
            &[1, 2, 4],
            &[2, 3, 6],
            300.0,
            [1.0, 0.0, 0.0],
            68_900.0,
            0.33,
        );
        let cload_start = deck.find("*CLOAD\n").expect("CLOAD block");
        let cload_end = deck[cload_start..]
            .find("*NODE FILE")
            .map(|offset| cload_start + offset)
            .expect("NODE FILE after CLOAD");
        let cload = &deck[cload_start..cload_end];
        assert!(cload.contains("3, 1, 1.500000000e2"), "{cload}");
        assert!(cload.contains("6, 1, 1.500000000e2"), "{cload}");
        assert!(!cload.contains("2, 1,"), "{cload}");
        assert_eq!(
            cload.lines().filter(|line| line.contains(", 1,")).count(),
            2
        );
    }

    #[test]
    fn zero_peak_stress_under_positive_load_is_an_error_not_a_pass() {
        let request = valid_request();
        let validated = validate_run_request(&request).unwrap();
        let result = analysis_result_from_measurements(
            &validated,
            validated.material.name.clone(),
            Some("test-version".to_owned()),
            8,
            2,
            0.004,
            0.0,
            12,
            None,
        );
        assert_eq!(result.status, "error");
        assert!(!result.passed);
        assert!(result.safety_factor.is_none());
        assert!(result.revision_prompt.is_none());
        assert_eq!(result.warnings.len(), 1);
        assert!(result.warnings[0].contains("zero"));
        assert!(result.warnings[0].contains("positive load"));
        assert!(
            result
                .summary
                .contains("did not produce a usable stress result")
        );
    }

    #[tokio::test]
    async fn solver_record_is_honest_without_binaries() {
        let record = build_solver_record(None).await;
        assert_eq!(record.id, "calculix");
        assert_eq!(record.name, "CalculiX + Gmsh (local)");
        assert!(!record.available);
        assert!(record.version.is_none());
        assert!(record.reason.as_deref().is_some_and(|reason| {
            reason.contains("gmsh and ccx") && reason.contains("DAWN_CAD_GMSH_BIN")
        }));
        assert_eq!(
            record.capabilities,
            vec![
                "static_structural".to_owned(),
                "modal".to_owned(),
                "buckling".to_owned(),
                "thermal".to_owned(),
                "fatigue".to_owned(),
            ]
        );
        let probed = probe_analysis_solvers().await;
        assert_eq!(probed.len(), 1);
        assert_eq!(probed[0].id, "calculix");
    }

    #[tokio::test]
    async fn unavailable_solver_returns_honest_result() {
        let request = valid_request();
        let result =
            run_calculix_analysis_inner(&request, b"ISO-10303-21;", None, Instant::now()).await;
        assert_eq!(result.solver, "calculix");
        assert_eq!(result.status, "solver_unavailable");
        assert!(!result.passed);
        assert!(result.max_von_mises_mpa.is_none());
        assert!(result.max_displacement_mm.is_none());
        assert!(result.safety_factor.is_none());
        assert!(result.yield_strength_mpa.is_none());
        assert!(result.node_count.is_none());
        assert!(result.element_count.is_none());
        assert!(result.revision_prompt.is_none());
        assert!(result.summary.contains("gmsh and ccx"));
        assert_eq!(result.warnings.len(), 1);
        assert!(result.warnings[0].contains("DAWN_CAD_CCX_BIN"));
    }

    #[test]
    fn gmsh_geo_script_enables_conformal_boolean_fragments() {
        let script = build_gmsh_geo_script("model.step");
        assert_eq!(
            script,
            "SetFactory(\"OpenCASCADE\");\nv() = ShapeFromFile(\"model.step\");\nIf (#v() > 1)\n  BooleanFragments{ Volume{:}; Delete; }{}\nEndIf\nCoherence;\n"
        );
        assert!(script.contains("BooleanFragments{ Volume{:}; Delete; }{}"));
        assert!(script.contains("Coherence;"));
        assert!(std::panic::catch_unwind(|| build_gmsh_geo_script("bad\"name.step")).is_err());
        assert!(std::panic::catch_unwind(|| build_gmsh_geo_script("bad\nname.step")).is_err());
        assert!(std::panic::catch_unwind(|| build_gmsh_geo_script("../model.step")).is_err());
        let log = "Info    : 3D Meshing 2 volumes with 1 connected component\n";
        assert_eq!(gmsh_volume_count(log), Some(2));
        assert_eq!(
            gmsh_volume_count("Info    : 3D Meshing 1 volume with 1 connected component"),
            Some(1)
        );
    }

    #[test]
    fn connectivity_check_accepts_connected_mesh_and_rejects_air_gap() {
        let connected = "\
*NODE
1, 0, 0, 0
2, 10, 0, 0
3, 10, 10, 0
4, 0, 10, 0
5, 0, 0, 10
6, 10, 0, 10
7, 10, 10, 10
8, 0, 10, 10
*ELEMENT, type=C3D4, ELSET=lower
1, 1, 2, 3, 4
*ELEMENT, type=C3D4, ELSET=upper
2, 5, 1, 2, 3
*END
";
        let blocks = parse_gmsh_inp_elements(connected);
        assert_eq!(verify_load_path_connected(&blocks, &[4], &[5]), Ok(1));

        let gap_blocks = parse_gmsh_inp_elements(MESH);
        let error = verify_load_path_connected(&gap_blocks, &[1], &[5]).unwrap_err();
        assert_eq!(
            error,
            "the loaded face is not structurally connected to the fixed face; ensure mating parts touch cleanly with no air gap"
        );
        assert_eq!(
            verify_load_path_connected(&gap_blocks, &[1], &[4, 5]),
            Ok(2)
        );

        let with_detached = "\
*NODE
1, 0, 0, 0
2, 10, 0, 0
3, 10, 10, 0
4, 0, 10, 0
5, 0, 0, 10
6, 10, 0, 10
7, 10, 10, 10
8, 0, 10, 10
9, 50, 0, 0
10, 60, 0, 0
11, 60, 10, 0
12, 50, 10, 0
*ELEMENT, type=C3D4, ELSET=lower
1, 1, 2, 3, 4
*ELEMENT, type=C3D4, ELSET=upper
2, 5, 1, 2, 3
*ELEMENT, type=C3D10, ELSET=detached
3, 9, 10, 11, 12, 9, 10, 11, 12, 9, 10
*END
";
        let blocks = parse_gmsh_inp_elements(with_detached);
        assert_eq!(verify_load_path_connected(&blocks, &[4], &[5, 9]), Ok(2));
        let reachable = reachable_nodes_from_fixed(&blocks, &[4]);
        assert!(reachable.contains(&5));
        assert!(!reachable.contains(&9));
    }

    #[test]
    fn request_defaults_and_result_wire_shape_match_contract() {
        let json = format!(
            r#"{{"design_id":"{}","fixed_face":"min_z","load_face":"max_z","load_n":200.0}}"#,
            "a".repeat(64)
        );
        let request: AnalysisRunRequest = serde_json::from_str(&json).unwrap();
        assert_eq!(request.analysis_type, "static_structural");
        assert_eq!(request.material, "6061-T6");
        assert_eq!(request.load_direction, [0.0, 0.0, -1.0]);
        assert_eq!(request.target_safety_factor, 2.0);
        assert!(request.mesh_size_mm.is_none());
        assert!(request.num_modes.is_none());
        assert!(request.stress_ratio_r.is_none());

        let result = unavailable_result(&request, "6061-T6", 0);
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["status"], "solver_unavailable");
        assert_eq!(value["passed"], false);
        assert_eq!(value["analysis_type"], "static_structural");
        assert_eq!(value["solver_version"], serde_json::Value::Null);
        assert!(value.get("revision_prompt").is_none());
        assert!(value.get("field").is_none());
        assert!(value["warnings"].is_array());
        assert!(value["max_von_mises_mpa"].is_null());
        assert_eq!(value["stages"].as_array().unwrap().len(), 5);
    }

    #[test]
    fn modal_deck_and_eigenvalue_parsing() {
        let deck = build_calculix_modal_deck(MESH, &[1, 2, 4], 6, 68_900.0, 0.33, 2.7);
        assert!(deck.contains("*MATERIAL, NAME=DAWNMAT\n*ELASTIC\n6.890000e4, 3.300000e-1\n"));
        assert!(deck.contains("*DENSITY\n2.700000e-9\n"));
        assert!(deck.contains("*BOUNDARY\n1, 1, 3, 0.0\n2, 1, 3, 0.0\n4, 1, 3, 0.0\n"));
        assert!(deck.contains("*STEP\n*FREQUENCY\n6\n*NODE FILE\nU\n*END STEP\n"));
        assert!(!deck.contains("*CLOAD"));

        let dat = "\
     E I G E N V A L U E   O U T P U T

 MODE NO    EIGENVALUE                       FREQUENCY   
                                     REAL PART            IMAGINARY PART
                           (RAD/TIME)      (CYCLES/TIME     (RAD/TIME)

      1   0.4074365E+09   0.2018506E+05   0.3212552E+04   0.0000000E+00
      2   0.4077127E+09   0.2019190E+05   0.3213640E+04   0.0000000E+00
      3   0.8416112E+10   0.9173937E+05   0.1460077E+05   0.0000000E+00

     P A R T I C I P A T I O N   F A C T O R S

MODE NO.   X-COMPONENT     Y-COMPONENT     Z-COMPONENT
      1  -0.2855251E-02  -0.2898561E-03  -0.2301854E-07
";
        let modes = parse_modal_dat(dat);
        assert_eq!(modes.len(), 3);
        assert_eq!(modes[0], ModalModeRecord { mode: 1, frequency_hz: 3212.552 });
        assert_eq!(modes[1].mode, 2);
        assert!((modes[1].frequency_hz - 3213.640).abs() < 1e-6);
        assert_eq!(modes[2].mode, 3);
        assert!((modes[2].frequency_hz - 14_600.77).abs() < 1e-2);
        assert!(parse_modal_dat("").is_empty());
    }

    #[test]
    fn buckling_deck_and_factor_parsing() {
        let deck = build_calculix_buckling_deck(
            MESH,
            &[1],
            &[2, 3],
            200.0,
            [0.0, 0.0, -1.0],
            68_900.0,
            0.33,
        );
        assert!(deck.contains("*STEP\n*BUCKLE\n3\n*CLOAD\n"));
        let buckle_position = deck.find("*BUCKLE").unwrap();
        let cload_position = deck.find("*CLOAD").unwrap();
        let node_file_position = deck.find("*NODE FILE").unwrap();
        assert!(buckle_position < cload_position);
        assert!(cload_position < node_file_position);
        assert!(deck.contains("2, 3, -1.000000000e2"));
        assert!(deck.contains("3, 3, -1.000000000e2"));
        assert!(deck.contains("*NODE FILE\nU\n*END STEP\n"));

        let dat = "
                        S T E P       1


     B U C K L I N G   F A C T O R   O U T P U T

 MODE NO       BUCKLING
                FACTOR

      1   0.5566325E+02
      2   0.5569247E+02
      3   0.4013235E+03
";
        let factors = parse_buckling_dat(dat);
        assert_eq!(factors.len(), 3);
        assert!((factors[0] - 55.66325).abs() < 1e-6);
        assert!((factors[1] - 55.69247).abs() < 1e-6);
        assert!((factors[2] - 401.3235).abs() < 1e-6);
        let lowest_positive = factors
            .iter()
            .copied()
            .filter(|factor| *factor > 0.0)
            .reduce(f64::min);
        assert_eq!(lowest_positive, Some(55.66325));

        let negative = "\
     B U C K L I N G   F A C T O R   O U T P U T

 MODE NO       BUCKLING
                FACTOR

      1  -1.2500000E+00
      2  -3.5000000E+00
";
        assert_eq!(parse_buckling_dat(negative), vec![-1.25, -3.5]);
    }

    #[test]
    fn thermal_deck_and_ndtemperature_parsing() {
        let deck = build_calculix_thermal_deck(MESH, &[1], &[2, 3], 25.0, 15.0, 167.0);
        assert!(deck.contains("*MATERIAL, NAME=DAWNMAT\n*CONDUCTIVITY\n1.670000e2\n"));
        assert!(deck.contains("*BOUNDARY\n1, 11, 11, 2.500000e1\n"));
        assert!(deck.contains("*STEP\n*HEAT TRANSFER, STEADY STATE\n*CFLUX\n"));
        assert!(deck.contains("2, 11, 7.500000000e3"));
        assert!(deck.contains("3, 11, 7.500000000e3"));
        assert!(deck.contains("*NODE FILE\nNT\n*END STEP\n"));
        assert!(!deck.contains("*ELASTIC"));

        let frd = "\
 -4  NDTEMP      1    1
 -5  T           1    1    0    0
 -1         1 7.24139E+01
 -1         2 2.50000E+01
 -3
";
        let fields = parse_frd_fields(frd).unwrap();
        assert_eq!(fields.temperatures.len(), 2);
        assert!((fields.temperatures[&1] - 72.4139).abs() < 1e-4);
        assert!((fields.temperatures[&2] - 25.0).abs() < 1e-9);
        assert!(fields.displacements.is_empty());
        assert!(fields.stresses.is_empty());
        assert!(parse_frd_results(frd).is_err());
    }

    #[test]
    fn fatigue_goodman_and_basquin_math() {
        let uts = 310.0;
        let endurance = 0.78 * 0.35 * uts;
        let infinite = fatigue_assessment(10.0, uts, 0.0, true);
        assert!(infinite.infinite_life);
        assert!(infinite.estimated_cycles.is_none());
        assert!((infinite.endurance_limit_mpa - endurance).abs() < 1e-9);
        assert!((infinite.sigma_min_mpa).abs() < 1e-12);
        assert!((infinite.sigma_amplitude_mpa - 5.0).abs() < 1e-12);
        assert!((infinite.sigma_mean_mpa - 5.0).abs() < 1e-12);
        let expected_sf = 1.0 / (5.0 / endurance + 5.0 / uts);
        assert!((infinite.fatigue_safety_factor - expected_sf).abs() < 1e-9);

        let finite = fatigue_assessment(150.0, uts, 0.0, true);
        assert!(!finite.infinite_life);
        let amplitude = 75.0;
        let mean = 75.0;
        let reversed = amplitude / (1.0 - mean / uts);
        assert!((finite.equivalent_reversed_mpa - reversed).abs() < 1e-9);
        assert!(reversed > endurance);
        let b = -(1.0 / 3.0) * (0.9 * uts / endurance).log10();
        let a = (0.9 * uts).powi(2) / endurance;
        let expected_cycles = (reversed / a).powf(1.0 / b).clamp(1.0, 10_000_000.0).round() as u64;
        assert_eq!(finite.estimated_cycles, Some(expected_cycles));
        assert!(finite.estimated_cycles.unwrap() < 10_000_000);

        let reversed_load = fatigue_assessment(100.0, uts, -1.0, true);
        assert!((reversed_load.sigma_mean_mpa).abs() < 1e-12);
        assert!((reversed_load.sigma_min_mpa + 100.0).abs() < 1e-12);
        assert!((reversed_load.sigma_amplitude_mpa - 100.0).abs() < 1e-12);

        let high_strength_steel = fatigue_assessment(10.0, 2000.0, 0.0, false);
        assert!((high_strength_steel.endurance_limit_mpa - 0.78 * 700.0).abs() < 1e-9);
    }

    #[test]
    fn exterior_surface_field_removes_internal_faces_and_keeps_outward_winding() {
        let mesh = "\
*NODE
1, 0, 0, 0
2, 10, 0, 0
3, 0, 10, 0
4, 0, 5, 10
5, 0, 5, -10
*ELEMENT, TYPE=C3D4, ELSET=EALL
1, 1, 2, 3, 4
2, 1, 3, 2, 5
*END
";
        let nodes = parse_gmsh_inp_nodes(mesh);
        let blocks = parse_gmsh_inp_elements(mesh);
        let scalar: HashMap<u64, f64> =
            [(1, 0.0), (2, 10.0), (3, 20.0), (4, 30.0), (5, 40.0)].into_iter().collect();
        let displacements: HashMap<u64, [f64; 3]> = [(5, [1.0, 2.0, 3.0])].into_iter().collect();
        let field = extract_surface_field(
            &nodes,
            &blocks,
            &scalar,
            Some(&displacements),
            "Von Mises Stress",
            "MPa",
        )
        .unwrap();
        // Two tets with one shared internal face produce 6 exterior triangles.
        assert_eq!(field.indices.len(), 18);
        assert_eq!(field.positions.len(), 15);
        assert_eq!(field.values.len(), 5);
        assert_eq!(field.min_value, 0.0);
        assert_eq!(field.max_value, 40.0);
        assert_eq!(field.peak_location_mm, [0.0, 5.0, -10.0]);
        let deformed = field.displacements.as_ref().unwrap();
        assert_eq!(deformed.len(), 15);
        assert!(deformed.iter().any(|value| (*value - 3.0).abs() < 1e-6));

        // Interior point of the bipyramid; every exterior triangle normal must
        // point away from it.
        let interior = [2.5_f64, 3.75_f64, 0.0_f64];
        for triangle in field.indices.chunks_exact(3) {
            let p = |index: u32| {
                let offset = index as usize * 3;
                [
                    f64::from(field.positions[offset]),
                    f64::from(field.positions[offset + 1]),
                    f64::from(field.positions[offset + 2]),
                ]
            };
            let p0 = p(triangle[0]);
            let p1 = p(triangle[1]);
            let p2 = p(triangle[2]);
            let e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
            let e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
            let normal = [
                e1[1] * e2[2] - e1[2] * e2[1],
                e1[2] * e2[0] - e1[0] * e2[2],
                e1[0] * e2[1] - e1[1] * e2[0],
            ];
            let toward_interior = [
                interior[0] - p0[0],
                interior[1] - p0[1],
                interior[2] - p0[2],
            ];
            let dot = normal[0] * toward_interior[0]
                + normal[1] * toward_interior[1]
                + normal[2] * toward_interior[2];
            assert!(dot < 0.0, "triangle {triangle:?} faces inward (dot={dot})");
        }
    }

    #[test]
    fn modal_thermal_and_fatigue_validation_rules() {
        let mut request = valid_request();
        request.analysis_type = "modal".to_owned();
        request.load_face = request.fixed_face.clone();
        request.load_n = 0.0;
        request.load_direction = [0.0, 0.0, 0.0];
        request.num_modes = Some(99);
        let validated = validate_run_request(&request).unwrap();
        assert_eq!(validated.num_modes, 12);
        request.num_modes = Some(0);
        assert_eq!(validate_run_request(&request).unwrap().num_modes, 1);

        let mut request = valid_request();
        request.analysis_type = "thermal".to_owned();
        request.load_n = 0.0;
        request.load_direction = [0.0, 0.0, 0.0];
        let validated = validate_run_request(&request).unwrap();
        assert!((validated.ambient_temp_c - 25.0).abs() < 1e-12);
        assert!((validated.heat_load_w - 15.0).abs() < 1e-12);
        assert!(validated.max_temp_c.is_none());
        request.ambient_temp_c = Some(30.0);
        request.max_temp_c = Some(30.0);
        assert!(validate_run_request(&request).is_err());
        request.max_temp_c = Some(200.0);
        assert!(validate_run_request(&request).is_ok());
        request.ambient_temp_c = Some(-250.0);
        request.max_temp_c = None;
        assert!(validate_run_request(&request).is_err());
        request.ambient_temp_c = Some(25.0);
        request.heat_load_w = Some(0.0);
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.analysis_type = "fatigue".to_owned();
        request.stress_ratio_r = Some(2.0);
        let validated = validate_run_request(&request).unwrap();
        assert!((validated.stress_ratio_r - 0.9).abs() < 1e-12);
        assert_eq!(validated.target_cycles, 1_000_000);
        request.stress_ratio_r = Some(-3.0);
        assert!((validate_run_request(&request).unwrap().stress_ratio_r + 1.0).abs() < 1e-12);
        request.target_cycles = Some(0);
        assert!(validate_run_request(&request).is_err());

        let mut request = valid_request();
        request.analysis_type = "vibration".to_owned();
        assert!(validate_run_request(&request).is_err());
    }

    #[test]
    fn stage_traces_record_every_pipeline_stage() {
        let started = Instant::now();
        let trace = stage_trace(
            "gmsh_mesh",
            "Gmsh tetrahedral mesh",
            "done",
            started,
            "Meshed 10 nodes and 4 elements".to_owned(),
        );
        assert_eq!(trace.id, "gmsh_mesh");
        assert_eq!(trace.label, "Gmsh tetrahedral mesh");
        assert_eq!(trace.status, "done");
        assert_eq!(trace.detail, "Meshed 10 nodes and 4 elements");

        let request = valid_request();
        let result = unavailable_result(&request, "6061-T6", 0);
        let ids: Vec<&str> = result.stages.iter().map(|stage| stage.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "step_load",
                "gmsh_mesh",
                "boundary_setup",
                "calculix_solve",
                "post_process",
            ]
        );
        assert!(result.stages.iter().all(|stage| stage.status == "skipped"));
        assert!(result.stages.iter().all(|stage| !stage.detail.is_empty()));
    }

    #[test]
    fn solver_log_excerpt_keeps_key_lines_and_caps_length() {
        let gmsh = "Info    : Reading 'mesh.geo'\nInfo    : 3D Meshing 1 volume\nInfo    : 1234 nodes and 5678 elements\n";
        let ccx = "CalculiX Version 2.24\nSTEP 1\nFactoring the system of equations\nJob finished\n";
        let excerpt = build_solver_log_excerpt(gmsh, ccx).unwrap();
        assert!(excerpt.contains("3D Meshing 1 volume"));
        assert!(excerpt.contains("CalculiX Version 2.24"));
        assert!(excerpt.contains("Job finished"));
        assert!(!excerpt.contains("Reading"));

        let long_log = "CalculiX step line with enough text to repeat\n".repeat(200);
        let capped = build_solver_log_excerpt("", &long_log).unwrap();
        assert!(capped.chars().count() <= SOLVER_LOG_LIMIT);
        assert!(build_solver_log_excerpt("", "").is_none());
    }

    #[test]
    fn c3d4_and_c3d10_mesh_parsing_and_surface_extraction_work_together() {
        let mesh = "\
*NODE
1, 0, 0, 0
2, 10, 0, 0
3, 0, 10, 0
4, 0, 0, 10
5, 20, 0, 0
6, 30, 0, 0
7, 20, 10, 0
8, 20, 0, 10
9, 25, 0, 0
10, 25, 5, 0
11, 25, 0, 5
12, 20, 5, 0
13, 20, 5, 5
14, 20, 0, 5
*ELEMENT, TYPE=C3D4, ELSET=linear
1, 1, 2, 3, 4
*ELEMENT, TYPE=C3D10, ELSET=quadratic
2, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14
*END
";
        assert_eq!(parse_gmsh_inp_nodes(mesh).len(), 14);
        let blocks = parse_gmsh_inp_elements(mesh);
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].element_type, "C3D4");
        assert_eq!(blocks[0].elements, vec![(1, vec![1, 2, 3, 4])]);
        assert_eq!(blocks[1].element_type, "C3D10");
        assert_eq!(blocks[1].elements[0].1.len(), 10);
        assert_eq!(count_gmsh_elements(mesh), 2);

        let deck = build_calculix_deck(mesh, &[1], &[6], 100.0, [0.0, 0.0, -1.0], 68_900.0, 0.33);
        assert!(deck.contains("*ELEMENT, TYPE=C3D4, ELSET=EALL"));
        assert!(deck.contains("*ELEMENT, TYPE=C3D10, ELSET=EALL"));

        let nodes = parse_gmsh_inp_nodes(mesh);
        let scalar: HashMap<u64, f64> = nodes
            .iter()
            .map(|(id, point)| (*id, point[0] + point[1] + point[2]))
            .collect();
        let field = extract_surface_field(&nodes, &blocks, &scalar, None, "Probe", "MPa").unwrap();
        // Two disconnected tetrahedra (one C3D4, one C3D10) produce 8 exterior triangles.
        assert_eq!(field.indices.len(), 24);
        assert_eq!(field.positions.len(), 8 * 3);
        assert_eq!(field.values.len(), 8);
    }

    #[test]
    fn solver_auto_repair_strategies_and_trace_are_deterministic() {
        let strategies = solver_attempt_strategies();
        assert_eq!(strategies.len(), 3);
        assert_eq!(strategies[0].id, "standard");
        assert_eq!(strategies[1].id, "refined_mesh");
        assert_eq!(strategies[2].id, "linear_c3d4");
        assert_eq!(strategies[0].mesh_scale, 1.0);
        assert_eq!(strategies[1].mesh_scale, 0.65);
        assert_eq!(strategies[2].mesh_scale, 0.85);
        assert_eq!(strategies[0].element_order, 2);
        assert_eq!(strategies[1].element_order, 2);
        assert_eq!(strategies[2].element_order, 1);
        assert_eq!(strategies[0].face_tol_fraction, 0.02);
        assert_eq!(strategies[1].face_tol_fraction, 0.05);
        assert_eq!(strategies[2].face_tol_fraction, 0.06);

        let nodes = parse_gmsh_inp_nodes(MESH);
        let narrow = face_band_tolerance(&nodes, "max_z", strategies[0].face_tol_fraction);
        let wide = face_band_tolerance(&nodes, "max_z", strategies[1].face_tol_fraction);
        let widest = face_band_tolerance(&nodes, "max_z", strategies[2].face_tol_fraction);
        assert!(narrow < wide && wide < widest);

        let repaired = solver_auto_repair_trace(
            &strategies[1],
            "gmsh produced no tetrahedral mesh",
            1_250,
        );
        assert_eq!(repaired.id, "solver_auto_repair");
        assert_eq!(repaired.label, "Solver auto-repair");
        assert_eq!(repaired.status, "done");
        assert_eq!(repaired.elapsed_ms, 1_250);
        assert!(repaired.detail.contains("Initial C3D10 solve failed"));
        assert!(repaired.detail.contains("refined mesh & 5% face tolerance"));
        assert!(solver_auto_repair_warning(&strategies[1]).contains("refined C3D10 mesh"));

        let fallback =
            solver_auto_repair_trace(&strategies[2], "negative jacobian", 2_750);
        assert_eq!(fallback.id, "solver_auto_repair");
        assert_eq!(fallback.status, "done");
        assert_eq!(fallback.elapsed_ms, 2_750);
        assert!(fallback.detail.contains("linear C3D4 mesh fallback"));
        assert!(
            solver_auto_repair_warning(&strategies[2])
                .contains("linear C3D4 elements after quadratic C3D10 failed")
        );
    }

    #[test]
    fn every_failing_mode_produces_a_physics_specific_revision_prompt() {
        let peak = Some([1.25, -2.5, 3.75]);

        // static_structural
        let mut request = valid_request();
        request.analysis_type = "static_structural".to_owned();
        let validated = validate_run_request(&request).unwrap();
        let static_result = analysis_result_from_measurements(
            &validated,
            validated.material.name.clone(),
            Some("test".to_owned()),
            8,
            2,
            0.5,
            600.0,
            10,
            peak,
        );
        assert_eq!(static_result.status, "fail");
        let prompt = static_result.revision_prompt.as_deref().unwrap();
        assert!(prompt.contains("600.0 MPa"));
        assert!(prompt.contains("[1.25, -2.50, 3.75] mm"));
        assert!(prompt.contains("target SF 2.00"));
        assert!(prompt.contains("200 N"));
        assert!(prompt.contains("max_z face"));
        assert!(prompt.contains("fillet"));
        assert!(prompt.contains("gusset rib"));

        // modal with an operating frequency
        let mut request = valid_request();
        request.analysis_type = "modal".to_owned();
        request.operating_freq_hz = Some(100.0);
        let validated = validate_run_request(&request).unwrap();
        let modal_result = modal_result_from_measurements(
            &validated,
            validated.material.name.clone(),
            Some("test".to_owned()),
            8,
            2,
            vec![ModalModeRecord {
                mode: 1,
                frequency_hz: 80.0,
            }],
            0.25,
            10,
            peak,
        );
        assert_eq!(modal_result.status, "fail");
        let prompt = modal_result.revision_prompt.as_deref().unwrap();
        assert!(prompt.contains("Mode 1 frequency 80.00 Hz"));
        assert!(prompt.contains("125.00 Hz"));
        assert!(prompt.contains("100.00 Hz operating frequency"));
        assert!(prompt.contains("25% resonance margin"));
        assert!(prompt.contains("stiffening rib"));
        assert!(prompt.contains("thicken the root wall"));
        assert!(prompt.contains("trim tip mass"));

        // modal without operating frequency and no resolved modes must still prompt
        let mut request = valid_request();
        request.analysis_type = "modal".to_owned();
        let validated = validate_run_request(&request).unwrap();
        let modal_no_modes = modal_result_from_measurements(
            &validated,
            validated.material.name.clone(),
            Some("test".to_owned()),
            8,
            2,
            Vec::new(),
            0.0,
            10,
            None,
        );
        assert_eq!(modal_no_modes.status, "fail");
        let prompt = modal_no_modes.revision_prompt.as_deref().unwrap();
        assert!(!prompt.is_empty());
        assert!(prompt.contains("Mode 1 frequency"));

        // buckling with a positive factor
        let mut request = valid_request();
        request.analysis_type = "buckling".to_owned();
        let validated = validate_run_request(&request).unwrap();
        let buckling_result = buckling_result_from_measurements(
            &validated,
            validated.material.name.clone(),
            Some("test".to_owned()),
            8,
            2,
            &[1.5],
            0.3,
            10,
            peak,
        );
        assert_eq!(buckling_result.status, "fail");
        let prompt = buckling_result.revision_prompt.as_deref().unwrap();
        assert!(prompt.contains("BLF 1.500"));
        assert!(prompt.contains("300.0 N"));
        assert!(prompt.contains("200 N applied load"));
        assert!(prompt.contains("target BLF 2.00"));
        assert!(prompt.contains("second moment of area"));
        assert!(prompt.contains("web stiffener"));
        assert!(prompt.contains("slender wall"));

        // buckling with no positive factor must still prompt
        let buckling_negative = buckling_result_from_measurements(
            &validated,
            validated.material.name.clone(),
            Some("test".to_owned()),
            8,
            2,
            &[-1.0, -2.0],
            0.0,
            10,
            peak,
        );
        assert_eq!(buckling_negative.status, "fail");
        let prompt = buckling_negative.revision_prompt.as_deref().unwrap();
        assert!(!prompt.is_empty());
        assert!(prompt.contains("second moment of area"));

        // thermal
        let mut request = valid_request();
        request.analysis_type = "thermal".to_owned();
        request.heat_load_w = Some(100.0);
        let validated = validate_run_request(&request).unwrap();
        let temperatures: HashMap<u64, f64> = [(1, 200.0), (2, 25.0)].into_iter().collect();
        let thermal_result = thermal_result_from_measurements(
            &validated,
            validated.material.name.clone(),
            Some("test".to_owned()),
            ThermalMeasurements {
                node_count: 8,
                element_count: 2,
                temperatures: &temperatures,
                elapsed: 10,
                peak_location: peak,
            },
        );
        assert_eq!(thermal_result.status, "fail");
        let prompt = thermal_result.revision_prompt.as_deref().unwrap();
        assert!(prompt.contains("200.0 °C"));
        assert!(prompt.contains("[1.25, -2.50, 3.75] mm"));
        assert!(prompt.contains("ΔT 175.0 °C"));
        assert!(prompt.contains("heat load 100.0 W"));
        assert!(prompt.contains("max service temperature limit 150.0 °C"));
        assert!(prompt.contains("conduction cross-section"));
        assert!(prompt.contains("heat-input face"));
        assert!(prompt.contains("heat-sink face"));
        assert!(prompt.contains("fins"));

        // fatigue
        let mut request = valid_request();
        request.analysis_type = "fatigue".to_owned();
        request.stress_ratio_r = Some(0.2);
        request.target_cycles = Some(1_000_000);
        let validated = validate_run_request(&request).unwrap();
        let fatigue_result = fatigue_result_from_measurements(
            &validated,
            validated.material.name.clone(),
            Some("test".to_owned()),
            8,
            2,
            0.5,
            200.0,
            10,
            peak,
        );
        assert_eq!(fatigue_result.status, "fail");
        let prompt = fatigue_result.revision_prompt.as_deref().unwrap();
        assert!(prompt.contains("200.0 MPa"));
        assert!(prompt.contains("[1.25, -2.50, 3.75] mm"));
        assert!(prompt.contains("R=0.20"));
        assert!(prompt.contains("Goodman fatigue safety factor"));
        assert!(prompt.contains("target SF 2.00"));
        assert!(prompt.contains("endurance limit Se"));
        assert!(prompt.contains("cycles vs target 1000000 cycles"));
        assert!(prompt.contains("larger fillets"));
        assert!(prompt.contains("thicker load path"));
        assert!(prompt.contains("stiffening rib"));
    }
}
