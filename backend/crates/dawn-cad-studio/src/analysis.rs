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
    #[serde(default = "default_material")]
    pub material: String,
    pub fixed_face: String,
    pub load_face: String,
    pub load_n: f64,
    #[serde(default = "default_load_dir")]
    pub load_direction: [f64; 3],
    #[serde(default = "default_target_sf")]
    pub target_safety_factor: f64,
    #[serde(default)]
    pub mesh_size_mm: Option<f64>,
}

fn default_material() -> String {
    "6061-T6".to_owned()
}

fn default_load_dir() -> [f64; 3] {
    [0.0, 0.0, -1.0]
}

fn default_target_sf() -> f64 {
    2.0
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AnalysisRunResult {
    pub solver: String,
    pub solver_version: Option<String>,
    pub design_id: String,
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
}

/// Material properties resolved through the shared handbook table.
#[derive(Clone, Debug, PartialEq)]
pub struct MaterialProperties {
    pub name: String,
    pub e_mpa: f64,
    pub nu: f64,
    pub yield_mpa: f64,
}

/// A request that passed every validation check, with a normalised load
/// direction and resolved material properties.
#[derive(Clone, Debug, PartialEq)]
pub struct ValidatedAnalysisRequest {
    pub design_id: String,
    pub material: MaterialProperties,
    pub fixed_face: String,
    pub load_face: String,
    pub load_n: f64,
    pub load_direction: [f64; 3],
    pub target_safety_factor: f64,
    pub mesh_size_mm: Option<f64>,
}

#[derive(Clone, Debug)]
struct ResolvedSolvers {
    gmsh: PathBuf,
    ccx: PathBuf,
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
    let e_mpa = e_gpa * 1000.0;
    if !e_mpa.is_finite()
        || e_mpa <= 0.0
        || !nu.is_finite()
        || !yield_mpa.is_finite()
        || yield_mpa <= 0.0
    {
        return Err(format!("material '{name}' has unusable elastic properties"));
    }
    Ok(MaterialProperties {
        name: canonical.to_owned(),
        e_mpa,
        nu,
        yield_mpa,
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
    if !VALID_FACES.contains(&request.fixed_face.as_str()) {
        return Err(format!(
            "fixed_face must be one of {}",
            VALID_FACES.join(", ")
        ));
    }
    if !VALID_FACES.contains(&request.load_face.as_str()) {
        return Err(format!(
            "load_face must be one of {}",
            VALID_FACES.join(", ")
        ));
    }
    if request.fixed_face == request.load_face {
        return Err("fixed_face and load_face must be different boundary faces".to_owned());
    }
    if !request.load_n.is_finite() || request.load_n <= 0.0 || request.load_n > 1e7 {
        return Err("load_n must be a finite positive force no greater than 1e7 N".to_owned());
    }
    let direction = request.load_direction;
    if direction.iter().any(|component| !component.is_finite()) {
        return Err("load_direction components must be finite numbers".to_owned());
    }
    let norm =
        (direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2])
            .sqrt();
    if !norm.is_finite() || norm <= 0.0 {
        return Err("load_direction must be a non-zero finite vector".to_owned());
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
    let material = material_properties(&request.material)?;
    Ok(ValidatedAnalysisRequest {
        design_id: request.design_id.clone(),
        material,
        fixed_face: request.fixed_face.clone(),
        load_face: request.load_face.clone(),
        load_n: request.load_n,
        load_direction: [
            direction[0] / norm,
            direction[1] / norm,
            direction[2] / norm,
        ],
        target_safety_factor: request.target_safety_factor,
        mesh_size_mm: request.mesh_size_mm,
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
    match paths {
        Some(paths) => AnalysisSolverRecord {
            id: ANALYSIS_SOLVER_ID.to_owned(),
            name: ANALYSIS_SOLVER_NAME.to_owned(),
            available: true,
            version: solver_version_string(&paths).await,
            reason: None,
            capabilities: vec!["static_structural".to_owned()],
        },
        None => AnalysisSolverRecord {
            id: ANALYSIS_SOLVER_ID.to_owned(),
            name: ANALYSIS_SOLVER_NAME.to_owned(),
            available: false,
            version: None,
            reason: Some(SOLVER_UNAVAILABLE_REASON.to_owned()),
            capabilities: vec!["static_structural".to_owned()],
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
    let load_nodes = free_load_nodes(fixed_nodes, load_nodes);
    let mut deck = String::new();
    deck.push_str("*HEADING\nDawn CAD CalculiX static structural analysis\n");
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
    deck.push_str("*MATERIAL, NAME=DAWNMAT\n*ELASTIC\n");
    let _ = writeln!(deck, "{youngs_mpa:.6e}, {poisson:.6e}");
    deck.push_str("*SOLID SECTION, ELSET=EALL, MATERIAL=DAWNMAT\n");
    if !fixed_nodes.is_empty() {
        deck.push_str("*BOUNDARY\n");
        for node in fixed_nodes {
            let _ = writeln!(deck, "{node}, 1, 3, 0.0");
        }
    }
    let norm = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]).sqrt();
    let unit = if norm.is_finite() && norm > 0.0 {
        [dir[0] / norm, dir[1] / norm, dir[2] / norm]
    } else {
        [0.0, 0.0, 0.0]
    };
    let per_node = if load_nodes.is_empty() {
        0.0
    } else {
        load_n / load_nodes.len() as f64
    };
    deck.push_str("*STEP\n*STATIC\n");
    if !load_nodes.is_empty() && norm > 0.0 && load_n != 0.0 {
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
    deck.push_str("*NODE FILE\nU\n*EL FILE\nS\n*END STEP\n");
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

fn parse_frd_nodal_values(rest: &str) -> Option<Vec<f64>> {
    let trimmed = rest.trim_start();
    let id_length = trimmed
        .bytes()
        .take_while(|byte| byte.is_ascii_digit())
        .count();
    if id_length == 0 {
        return None;
    }
    Some(parse_frd_floats(&trimmed[id_length..]))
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
}

/// Parse peak displacement (mm) and peak Von Mises stress (MPa) from a real
/// CalculiX ASCII `.frd` result file.
///
/// # Errors
///
/// Returns a message when the file has no nodal DISP or STRESS records.
pub fn parse_frd_results(frd: &str) -> Result<(f64, f64), String> {
    let mut block = FrdBlock::None;
    let mut max_displacement: Option<f64> = None;
    let mut max_stress: Option<f64> = None;
    for raw in frd.lines() {
        let trimmed = raw.trim_start();
        if let Some(rest) = trimmed.strip_prefix("-4") {
            if rest.is_empty() || rest.chars().next().is_some_and(char::is_whitespace) {
                let name = rest.split_whitespace().next().unwrap_or("");
                block = match name.to_ascii_uppercase().as_str() {
                    "DISP" => FrdBlock::Disp,
                    "STRESS" => FrdBlock::Stress,
                    _ => FrdBlock::None,
                };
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
                    if let Some(values) = parse_frd_nodal_values(rest)
                        && values.len() >= 3
                    {
                        let [dx, dy, dz] = [values[0], values[1], values[2]];
                        let magnitude = (dx * dx + dy * dy + dz * dz).sqrt();
                        if magnitude.is_finite() {
                            max_displacement = Some(
                                max_displacement
                                    .map_or(magnitude, |current| current.max(magnitude)),
                            );
                        }
                    }
                }
                FrdBlock::Stress => {
                    if let Some(values) = parse_frd_nodal_values(rest)
                        && values.len() >= 6
                    {
                        let stress = von_mises_mpa(
                            values[0], values[1], values[2], values[3], values[4], values[5],
                        );
                        if stress.is_finite() {
                            max_stress =
                                Some(max_stress.map_or(stress, |current| current.max(stress)));
                        }
                    }
                }
            }
        }
    }
    let displacement = max_displacement
        .ok_or_else(|| "the CalculiX .frd file contains no nodal DISP records".to_owned())?;
    let stress = max_stress
        .ok_or_else(|| "the CalculiX .frd file contains no nodal STRESS records".to_owned())?;
    Ok((displacement, stress))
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
    }
}

fn unavailable_result(
    request: &AnalysisRunRequest,
    material_name: &str,
    elapsed: u64,
) -> AnalysisRunResult {
    let reason = SOLVER_UNAVAILABLE_REASON.to_owned();
    unsolved_result(
        request,
        material_name,
        None,
        "solver_unavailable",
        reason.clone(),
        vec![reason],
        elapsed,
    )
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

/// Run the full STEP -> Gmsh tet mesh -> CalculiX solve -> `.frd` parse
/// pipeline. Solver unavailability is reported honestly with no metrics.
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

    let directory = match tempfile::tempdir() {
        Ok(directory) => directory,
        Err(error) => {
            return error_result(
                request,
                &material_name,
                version,
                elapsed_ms(started),
                &format!("could not create a temporary analysis directory: {error}"),
            );
        }
    };
    if let Err(error) = std::fs::write(directory.path().join("model.step"), step_bytes) {
        return error_result(
            request,
            &material_name,
            version,
            elapsed_ms(started),
            &format!("could not write the STEP model: {error}"),
        );
    }
    let geo_script = build_gmsh_geo_script("model.step");
    if let Err(error) = std::fs::write(directory.path().join("mesh.geo"), geo_script) {
        return error_result(
            request,
            &material_name,
            version,
            elapsed_ms(started),
            &format!("could not write the Gmsh geometry wrapper: {error}"),
        );
    }

    let mut gmsh = AsyncCommand::new(&solvers.gmsh);
    gmsh.current_dir(directory.path())
        .arg("mesh.geo")
        .arg("-3")
        .arg("-order")
        .arg("2")
        .arg("-setnumber")
        .arg("Mesh.SecondOrderLinear")
        .arg("1")
        .arg("-format")
        .arg("inp")
        .arg("-o")
        .arg("mesh.inp")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    if let Some(size) = validated.mesh_size_mm {
        gmsh.arg("-clmax")
            .arg(format!("{size:.6}"))
            .arg("-clmin")
            .arg(format!("{:.6}", size * 0.25));
    }
    let gmsh_output = match run_stage(&mut gmsh).await {
        Ok(output) => output,
        Err(error) => {
            return error_result(
                request,
                &material_name,
                version,
                elapsed_ms(started),
                &format!("gmsh {error}"),
            );
        }
    };
    if !gmsh_output.status.success() {
        return error_result(
            request,
            &material_name,
            version,
            elapsed_ms(started),
            &process_failure("gmsh", &gmsh_output),
        );
    }

    let gmsh_log = format!(
        "{}\n{}",
        String::from_utf8_lossy(&gmsh_output.stdout),
        String::from_utf8_lossy(&gmsh_output.stderr)
    );
    let mesh_inp = match std::fs::read_to_string(directory.path().join("mesh.inp")) {
        Ok(mesh) => mesh,
        Err(error) => {
            return error_result(
                request,
                &material_name,
                version,
                elapsed_ms(started),
                &format!("gmsh did not produce mesh.inp: {error}"),
            );
        }
    };
    let nodes = parse_gmsh_inp_nodes(&mesh_inp);
    let element_blocks = parse_gmsh_inp_elements(&mesh_inp);
    let element_count: u64 = element_blocks
        .iter()
        .map(|block| block.elements.len() as u64)
        .sum();
    if nodes.is_empty() || element_count == 0 {
        return error_result(
            request,
            &material_name,
            version,
            elapsed_ms(started),
            &format!(
                "gmsh produced no tetrahedral mesh (nodes={}, elements={element_count})",
                nodes.len()
            ),
        );
    }
    let tolerance = face_tolerance(&nodes);
    let fixed_nodes = select_face_nodes(&nodes, &validated.fixed_face, tolerance);
    let load_nodes = select_face_nodes(&nodes, &validated.load_face, tolerance);
    if fixed_nodes.is_empty() || load_nodes.is_empty() {
        return error_result(
            request,
            &material_name,
            version,
            elapsed_ms(started),
            &format!(
                "could not select boundary nodes on fixed face '{}' ({}) or load face '{}' ({})",
                validated.fixed_face,
                fixed_nodes.len(),
                validated.load_face,
                load_nodes.len()
            ),
        );
    }
    let mut load_nodes = free_load_nodes(&fixed_nodes, &load_nodes);
    if load_nodes.is_empty() {
        return error_result(
            request,
            &material_name,
            version,
            elapsed_ms(started),
            &format!(
                "all nodes on load face '{}' are constrained by fixed_face '{}'; no free loaded nodes remain to apply the load",
                validated.load_face, validated.fixed_face
            ),
        );
    }
    let mut warnings = Vec::new();
    if gmsh_volume_count(&gmsh_log).is_some_and(|count| count > 1) {
        warnings.push(
            "Multi-part assembly solved with bonded conformal contact at touching faces."
                .to_owned(),
        );
    }
    let component_count =
        match verify_load_path_connected(&element_blocks, &fixed_nodes, &load_nodes) {
            Ok(count) => count,
            Err(detail) => {
                return error_result(
                    request,
                    &material_name,
                    version,
                    elapsed_ms(started),
                    &detail,
                );
            }
        };
    if component_count > 1 {
        warnings.push(
            "assembly contains detached volume(s) not structurally connected to the primary load path"
                .to_owned(),
        );
    }
    let reachable = reachable_nodes_from_fixed(&element_blocks, &fixed_nodes);
    load_nodes.retain(|node| reachable.contains(node));
    if load_nodes.is_empty() {
        return error_result(
            request,
            &material_name,
            version,
            elapsed_ms(started),
            "the loaded face is not structurally connected to the fixed face; ensure mating parts touch cleanly with no air gap",
        );
    }

    let (solved_nodes, solved_blocks, solved_element_count) = if component_count > 1 {
        let filtered_blocks: Vec<GmshElementBlock> = element_blocks
            .iter()
            .filter_map(|block| {
                let elements: Vec<(u64, Vec<u64>)> = block
                    .elements
                    .iter()
                    .filter(|(_, conn)| conn.iter().all(|node| reachable.contains(node)))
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

    let deck = build_calculix_deck_from_parsed(
        &solved_nodes,
        &solved_blocks,
        &fixed_nodes,
        &load_nodes,
        validated.load_n,
        validated.load_direction,
        validated.material.e_mpa,
        validated.material.nu,
    );
    if let Err(error) = std::fs::write(directory.path().join("job.inp"), deck) {
        return error_result(
            request,
            &material_name,
            version,
            elapsed_ms(started),
            &format!("could not write job.inp: {error}"),
        );
    }

    let mut ccx = AsyncCommand::new(&solvers.ccx);
    ccx.current_dir(directory.path())
        .arg("-i")
        .arg("job")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    let ccx_output = match run_stage(&mut ccx).await {
        Ok(output) => output,
        Err(error) => {
            return error_result(
                request,
                &material_name,
                version,
                elapsed_ms(started),
                &format!("ccx {error}"),
            );
        }
    };
    if !ccx_output.status.success() {
        return error_result(
            request,
            &material_name,
            version,
            elapsed_ms(started),
            &process_failure("ccx", &ccx_output),
        );
    }
    let frd_text = match std::fs::read_to_string(directory.path().join("job.frd")) {
        Ok(text) => text,
        Err(error) => {
            return error_result(
                request,
                &material_name,
                version,
                elapsed_ms(started),
                &format!("ccx completed without producing job.frd: {error}"),
            );
        }
    };
    let (max_displacement, max_von_mises) = match parse_frd_results(&frd_text) {
        Ok(pair) => pair,
        Err(detail) => {
            return error_result(
                request,
                &material_name,
                version,
                elapsed_ms(started),
                &detail,
            );
        }
    };

    let mut result = analysis_result_from_measurements(
        &validated,
        material_name,
        version,
        solved_nodes.len(),
        solved_element_count,
        max_displacement,
        max_von_mises,
        elapsed_ms(started),
    );
    result.warnings.extend(warnings);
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
) -> AnalysisRunResult {
    let yield_mpa = validated.material.yield_mpa;
    if validated.load_n > 0.0 && (!max_von_mises.is_finite() || max_von_mises <= 0.0) {
        let diagnostic = format!(
            "CalculiX returned zero or non-finite peak stress ({max_von_mises} MPa) under a positive load of {} N, indicating a disconnected mesh or over-constrained load boundary",
            validated.load_n
        );
        return AnalysisRunResult {
            solver: ANALYSIS_SOLVER_ID.to_owned(),
            solver_version: version,
            design_id: validated.design_id.clone(),
            material: material_name,
            status: "error".to_owned(),
            passed: false,
            target_safety_factor: validated.target_safety_factor,
            max_von_mises_mpa: Some(max_von_mises),
            max_displacement_mm: Some(max_displacement),
            safety_factor: None,
            yield_strength_mpa: Some(yield_mpa),
            node_count: Some(node_count as u64),
            element_count: Some(element_count),
            elapsed_ms: elapsed,
            summary: format!(
                "CalculiX static FEA did not produce a usable stress result: {diagnostic}."
            ),
            warnings: vec![diagnostic],
            revision_prompt: None,
        };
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
        Some(format!(
            "CalculiX static FEA reported peak Von Mises stress {:.1} MPa (SF = {:.2}, below target {:.2}) under {:.0} N on the {} face. Thicken the primary load-bearing wall or add a gusset rib to reach SF >= {:.2}.",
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

    AnalysisRunResult {
        solver: ANALYSIS_SOLVER_ID.to_owned(),
        solver_version: version,
        design_id: validated.design_id.clone(),
        material: material_name,
        status: status.to_owned(),
        passed,
        target_safety_factor: validated.target_safety_factor,
        max_von_mises_mpa: Some(max_von_mises),
        max_displacement_mm: Some(max_displacement),
        safety_factor,
        yield_strength_mpa: Some(yield_mpa),
        node_count: Some(node_count as u64),
        element_count: Some(element_count),
        elapsed_ms: elapsed,
        summary,
        warnings: Vec::new(),
        revision_prompt,
    }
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
            material: "6061-T6".to_owned(),
            fixed_face: "min_z".to_owned(),
            load_face: "max_z".to_owned(),
            load_n: 200.0,
            load_direction: [0.0, 0.0, -1.0],
            target_safety_factor: 2.0,
            mesh_size_mm: None,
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
        assert_eq!(record.capabilities, vec!["static_structural".to_owned()]);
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
        assert_eq!(request.material, "6061-T6");
        assert_eq!(request.load_direction, [0.0, 0.0, -1.0]);
        assert_eq!(request.target_safety_factor, 2.0);
        assert!(request.mesh_size_mm.is_none());

        let result = unavailable_result(&request, "6061-T6", 0);
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["status"], "solver_unavailable");
        assert_eq!(value["passed"], false);
        assert_eq!(value["solver_version"], serde_json::Value::Null);
        assert!(value.get("revision_prompt").is_none());
        assert!(value["warnings"].is_array());
        assert!(value["max_von_mises_mpa"].is_null());
    }
}
