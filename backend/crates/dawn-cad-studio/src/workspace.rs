//! Persistent, optimistic transactions over immutable CAD design artifacts.
//!
//! Building a candidate is a preview. Only approval changes the workspace's
//! current design. A single atomic file holds the proposal, history and head,
//! so a failed save cannot partially commit a model change.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::errors::FlatError;
use crate::schemas::valid_design_id;

const MAX_HISTORY: usize = 128;
const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;

fn error(status: u16, code: &'static str, message: &'static str) -> FlatError {
    FlatError::new(status, code, message, Vec::new())
}

fn storage_error() -> FlatError {
    error(
        503,
        "workspace_storage_unavailable",
        "the workspace could not be read or saved; the committed model was not changed",
    )
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// Workspace identifiers are names, never filesystem paths.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

/// One approved model state. The initial state has no model.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ModelState {
    pub design_id: Option<String>,
    pub features: Vec<Value>,
    #[serde(default)]
    pub bom: Option<crate::bom::AssemblyBom>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Proposal {
    pub id: String,
    pub base_revision: u64,
    pub status: String,
    pub created_at: u64,
    pub model: ModelState,
    pub checks: Value,
    pub warnings: Value,
    #[serde(default)]
    pub bom: Option<crate::bom::AssemblyBom>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Workspace {
    pub schema_version: u32,
    pub id: String,
    pub revision: u64,
    pub units: String,
    states: Vec<ModelState>,
    cursor: usize,
    pub proposal: Option<Proposal>,
    history: Vec<Value>,
    #[serde(default)]
    pub bom: Option<crate::bom::AssemblyBom>,
}

impl Workspace {
    fn new(id: &str) -> Self {
        Self {
            schema_version: 1,
            id: id.into(),
            revision: 0,
            units: "mm".into(),
            states: vec![ModelState::default()],
            cursor: 0,
            proposal: None,
            history: vec![],
            bom: None,
        }
    }

    pub fn model(&self) -> &ModelState {
        &self.states[self.cursor]
    }

    fn active_bom(&self) -> Option<&crate::bom::AssemblyBom> {
        if let Some(proposal) = &self.proposal {
            if proposal.status == "pending" {
                if let Some(bom) = proposal.bom.as_ref() {
                    return Some(bom);
                }
            }
        }
        self.model().bom.as_ref()
    }

    pub fn snapshot(&self) -> Value {
        json!({"id": self.id, "revision": self.revision, "units": self.units,
            "model": self.model(), "proposal": self.proposal, "history": self.history,
            "bom": self.active_bom(),
            "can_undo": self.cursor > 0, "can_redo": self.cursor + 1 < self.states.len(),
            "capabilities": {"proposal_preview": true, "approve_reject": true,
                "undo_redo": true, "feature_parameters": true, "feature_tree": true,
                "assemblies_and_mates": true, "sketch_constraint_solver": false,
                "feature_suppression": false, "feature_reorder": false}})
    }

    pub fn check_revision(&self, expected: u64) -> Result<(), FlatError> {
        if self.revision != expected {
            return Err(error(
                409,
                "workspace_revision_conflict",
                "the model changed; refresh the workspace and review a new proposal",
            ));
        }
        Ok(())
    }

    fn record(&mut self, action: &str) -> Result<(), FlatError> {
        if self.history.len() >= MAX_HISTORY {
            return Err(error(
                409,
                "workspace_history_full",
                "this workspace reached its transaction limit; create a new workspace",
            ));
        }
        self.revision = self.revision.checked_add(1).ok_or_else(storage_error)?;
        self.history.push(json!({"revision":self.revision, "action":action, "actor":"user", "timestamp":now(), "design_id":self.model().design_id}));
        Ok(())
    }
}

/// Serializes updates and saves each workspace using atomic replacement.
/// A preview build happens outside this mutex; its revision is checked again
/// before it is staged, preventing a racing edit from authorizing old work.
pub struct WorkspaceStore {
    directory: PathBuf,
    gate: Mutex<()>,
}

impl WorkspaceStore {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            directory: data_dir.join("workspaces"),
            gate: Mutex::new(()),
        }
    }

    fn load(&self, id: &str) -> Result<Workspace, FlatError> {
        if !valid_id(id) {
            return Err(error(
                422,
                "invalid_workspace_id",
                "use 1–64 letters, digits, underscores or hyphens for the workspace id",
            ));
        }
        let path = self.directory.join(format!("{id}.json"));
        let file = match std::fs::File::open(path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Workspace::new(id)),
            Err(_) => return Err(storage_error()),
        };
        let mut bytes = Vec::new();
        file.take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| storage_error())?;
        if bytes.len() as u64 > MAX_FILE_BYTES {
            return Err(storage_error());
        }
        let mut state: Workspace = serde_json::from_slice(&bytes).map_err(|_| storage_error())?;
        if state.id != id
            || state.schema_version != 1
            || state.states.is_empty()
            || state.cursor >= state.states.len()
            || state.history.len() > MAX_HISTORY
            || state.states.len() > MAX_HISTORY + 1
        {
            return Err(storage_error());
        }
        let pending_proposal_owns_bom = state
            .proposal
            .as_ref()
            .is_some_and(|proposal| proposal.status == "pending" && proposal.bom.is_some());
        if state.model().bom.is_none()
            && !pending_proposal_owns_bom
            && state.model().design_id.is_some()
        {
            if let Some(legacy_bom) = state.bom.clone() {
                state.states[state.cursor].bom = Some(legacy_bom);
            }
        }
        Ok(state)
    }

    fn save(&self, state: &Workspace) -> Result<(), FlatError> {
        std::fs::create_dir_all(&self.directory).map_err(|_| storage_error())?;
        let mut persisted = state.clone();
        persisted.bom = state.active_bom().cloned();
        let bytes = serde_json::to_vec(&persisted).map_err(|_| storage_error())?;
        if bytes.len() as u64 > MAX_FILE_BYTES {
            return Err(storage_error());
        }
        let mut file =
            tempfile::NamedTempFile::new_in(&self.directory).map_err(|_| storage_error())?;
        file.write_all(&bytes)
            .and_then(|_| file.as_file().sync_all())
            .map_err(|_| storage_error())?;
        file.persist(self.directory.join(format!("{}.json", state.id)))
            .map_err(|_| storage_error())?;
        // The replacement is already committed. Directory fsync is best effort
        // on filesystems/platforms that cannot sync directories.
        if let Ok(dir) = std::fs::File::open(&self.directory) {
            let _ = dir.sync_all();
        }
        Ok(())
    }

    pub async fn read(&self, id: &str) -> Result<Workspace, FlatError> {
        let _guard = self.gate.lock().await;
        self.load(id)
    }

    pub async fn stage(
        &self,
        id: &str,
        revision: u64,
        design: &Value,
        script: &Value,
    ) -> Result<Value, FlatError> {
        let _guard = self.gate.lock().await;
        let mut state = self.load(id)?;
        state.check_revision(revision)?;
        let design_id = design
            .get("design_id")
            .and_then(Value::as_str)
            .filter(|s| valid_design_id(s))
            .ok_or_else(|| {
                error(
                    502,
                    "invalid_preview",
                    "the geometry backend did not return a valid preview identifier",
                )
            })?;
        if design.get("verified").and_then(Value::as_bool) != Some(true) {
            return Err(error(
                422,
                "preview_checks_failed",
                "the preview did not pass its geometry checks; the committed model was not changed",
            ));
        }
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).map_err(|_| storage_error())?;
        let proposal_id: String = random.iter().map(|v| format!("{v:02x}")).collect();
        let mut candidate_bom = state.model().bom.clone().unwrap_or_default();
        crate::bom::sync_bom_from_script(&mut candidate_bom, script, design);
        state.proposal = Some(Proposal {
            id: proposal_id,
            base_revision: revision,
            status: "pending".into(),
            created_at: now(),
            model: ModelState {
                design_id: Some(design_id.into()),
                features: feature_tree(script)?,
                bom: None,
            },
            checks: design.get("checks").cloned().unwrap_or(json!([])),
            warnings: design.get("warnings").cloned().unwrap_or(json!([])),
            bom: Some(candidate_bom),
        });
        self.save(&state)?;
        Ok(state.snapshot())
    }

    async fn mutate_bom<F>(
        &self,
        id: &str,
        revision: u64,
        action: &str,
        mutate: F,
    ) -> Result<Value, FlatError>
    where
        F: FnOnce(&mut crate::bom::AssemblyBom) -> Result<(), String>,
    {
        let _guard = self.gate.lock().await;
        let mut state = self.load(id)?;
        state.check_revision(revision)?;
        let pending = state
            .proposal
            .as_ref()
            .is_some_and(|proposal| proposal.status == "pending" && proposal.base_revision == state.revision);
        let committed_bom = state.model().bom.clone().unwrap_or_default();
        if pending {
            {
                let proposal = state.proposal.as_mut().expect("pending proposal checked");
                let bom = proposal.bom.get_or_insert(committed_bom);
                mutate(bom).map_err(|detail| {
                    FlatError::new(
                        422,
                        "invalid_bom_action",
                        "the bill of materials action was refused; the workspace was not changed",
                        vec![detail],
                    )
                })?;
            }
            state.record(action)?;
            let new_revision = state.revision;
            let mirrored = {
                let proposal = state.proposal.as_mut().expect("pending proposal checked");
                proposal.base_revision = new_revision;
                proposal.bom.clone()
            };
            state.bom = mirrored;
        } else {
            {
                let bom = state.states[state.cursor]
                    .bom
                    .get_or_insert_with(Default::default);
                mutate(bom).map_err(|detail| {
                    FlatError::new(
                        422,
                        "invalid_bom_action",
                        "the bill of materials action was refused; the workspace was not changed",
                        vec![detail],
                    )
                })?;
            }
            state.record(action)?;
            state.bom = state.model().bom.clone();
        }
        self.save(&state)?;
        Ok(state.snapshot())
    }

    pub async fn freeze_part(
        &self,
        id: &str,
        revision: u64,
        part: &str,
    ) -> Result<Value, FlatError> {
        self.mutate_bom(id, revision, "freeze_part", |bom| {
            crate::bom::freeze_part(bom, part)
        })
        .await
    }

    pub async fn unfreeze_part(
        &self,
        id: &str,
        revision: u64,
        part: &str,
    ) -> Result<Value, FlatError> {
        self.mutate_bom(id, revision, "unfreeze_part", |bom| {
            crate::bom::unfreeze_part(bom, part)
        })
        .await
    }

    pub async fn set_part_material(
        &self,
        id: &str,
        revision: u64,
        part: &str,
        material: Option<String>,
    ) -> Result<Value, FlatError> {
        self.mutate_bom(id, revision, "set_part_material", |bom| {
            crate::bom::set_part_material(bom, part, material)
        })
        .await
    }

    pub async fn add_mate(
        &self,
        id: &str,
        revision: u64,
        mate: crate::bom::MateConstraint,
    ) -> Result<Value, FlatError> {
        self.mutate_bom(id, revision, "add_mate", |bom| {
            crate::bom::add_mate(bom, mate)
        })
        .await
    }

    pub async fn remove_mate(
        &self,
        id: &str,
        revision: u64,
        mate_id: &str,
    ) -> Result<Value, FlatError> {
        self.mutate_bom(id, revision, "remove_mate", |bom| {
            crate::bom::remove_mate(bom, mate_id)
        })
        .await
    }

    pub async fn transact(
        &self,
        id: &str,
        revision: u64,
        action: &str,
        proposal_id: Option<&str>,
    ) -> Result<Value, FlatError> {
        let _guard = self.gate.lock().await;
        let mut state = self.load(id)?;
        state.check_revision(revision)?;
        match action {
            "approve" | "reject" => {
                let proposal = state.proposal.as_ref().filter(|p| Some(p.id.as_str()) == proposal_id)
                    .ok_or_else(|| error(409, "proposal_not_current", "the proposal was replaced or does not exist; review the current proposal"))?;
                if proposal.status != "pending" || proposal.base_revision != state.revision {
                    return Err(error(
                        409,
                        "proposal_not_pending",
                        "the proposal was already resolved or the model changed; generate a new proposal",
                    ));
                }
                if action == "approve" {
                    let mut model = proposal.model.clone();
                    model.bom = proposal.bom.clone();
                    state.states.truncate(state.cursor + 1);
                    state.states.push(model);
                    state.cursor += 1;
                    state.record("approve")?;
                }
                state.proposal.as_mut().expect("proposal checked").status =
                    if action == "approve" {
                        "approved"
                    } else {
                        "rejected"
                    }
                    .into();
            }
            "undo" => {
                if state.cursor == 0 {
                    return Err(error(
                        409,
                        "nothing_to_undo",
                        "there is no committed operation to undo",
                    ));
                }
                state.cursor -= 1;
                state.record("undo")?;
                if let Some(p) = &mut state.proposal {
                    p.status = "stale".into();
                }
            }
            "redo" => {
                if state.cursor + 1 >= state.states.len() {
                    return Err(error(
                        409,
                        "nothing_to_redo",
                        "there is no operation to redo",
                    ));
                }
                state.cursor += 1;
                state.record("redo")?;
                if let Some(p) = &mut state.proposal {
                    p.status = "stale".into();
                }
            }
            _ => {
                return Err(error(
                    422,
                    "invalid_workspace_action",
                    "choose propose, edit_feature, chat, approve, reject, undo or redo",
                ));
            }
        }
        state.bom = state.model().bom.clone();
        self.save(&state)?;
        Ok(state.snapshot())
    }
}

/// A stable tree over the supported construction script. Dependencies are
/// explicitly conservative: every operation depends on its preceding step.
pub fn feature_tree(script: &Value) -> Result<Vec<Value>, FlatError> {
    let components = script
        .get("components")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            error(
                502,
                "invalid_preview_script",
                "the preview has no readable construction script",
            )
        })?;
    let mut tree = Vec::new();
    for (ci, component) in components.iter().enumerate() {
        let steps = component
            .get("steps")
            .and_then(Value::as_array)
            .ok_or_else(|| {
                error(
                    502,
                    "invalid_preview_script",
                    "the preview component has no feature steps",
                )
            })?;
        let features: Vec<Value> = steps.iter().enumerate().map(|(si, step)| {
            let parameters = step.as_object().map(|m| m.iter().filter(|(k,_)| k.as_str() != "op").map(|(k,v)| (k.clone(),v.clone())).collect::<serde_json::Map<_,_>>()).unwrap_or_default();
            json!({"id":format!("component-{ci}/step-{si}"), "component_index":ci, "step_index":si,
                "operation":step.get("op"), "parameters":parameters,
                "depends_on":if si == 0 {vec![]} else {vec![format!("component-{ci}/step-{}",si-1)]}})
        }).collect();
        tree.push(json!({"id":format!("component-{ci}"),"name":component.get("name"),"features":features}));
    }
    Ok(tree)
}

/// Numeric feature edits use the exact stored script; structural changes go
/// through a complete new proposal and the same CAD validator/rebuilder.
pub fn edit_parameters(
    script: &mut Value,
    component: usize,
    step: usize,
    parameters: &serde_json::Map<String, Value>,
) -> Result<(), FlatError> {
    let target = script
        .get_mut("components")
        .and_then(Value::as_array_mut)
        .and_then(|v| v.get_mut(component))
        .and_then(|c| c.get_mut("steps"))
        .and_then(Value::as_array_mut)
        .and_then(|v| v.get_mut(step))
        .and_then(Value::as_object_mut)
        .ok_or_else(|| {
            error(
                422,
                "feature_not_found",
                "select a feature in the current model",
            )
        })?;
    if parameters.is_empty()
        || parameters.iter().any(|(k, v)| {
            k == "op" || !target.get(k).is_some_and(Value::is_number) || !v.is_number()
        })
    {
        return Err(error(
            422,
            "invalid_feature_parameters",
            "edit existing numeric parameters only; dimensions are in millimetres",
        ));
    }
    for (key, value) in parameters {
        target.insert(key.clone(), value.clone());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn design() -> Value {
        json!({"design_id":"a".repeat(64),"verified":true,"checks":[],"warnings":[]})
    }
    fn script() -> Value {
        json!({"components":[{"name":"plate","steps":[{"op":"sketch","width":40,"height":30},{"op":"extrude","length":5}]}]})
    }

    #[tokio::test]
    async fn replaced_and_unverified_proposals_cannot_commit() {
        let dir = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::new(dir.path());
        let first = store.stage("part", 0, &design(), &script()).await.unwrap();
        let second = store.stage("part", 0, &design(), &script()).await.unwrap();
        assert_ne!(first["proposal"]["id"], second["proposal"]["id"]);
        assert!(
            store
                .transact("part", 0, "approve", first["proposal"]["id"].as_str())
                .await
                .is_err()
        );
        let mut bad = design();
        bad["verified"] = json!(false);
        assert!(store.stage("part", 0, &bad, &script()).await.is_err());
        assert_eq!(
            store.read("part").await.unwrap().snapshot()["proposal"]["id"],
            second["proposal"]["id"]
        );
    }

    #[tokio::test]
    async fn failed_save_and_corrupt_data_fail_closed() {
        let dir = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::new(dir.path());
        let preview = store.stage("part", 0, &design(), &script()).await.unwrap();
        // A directory at the destination forces atomic replacement to fail,
        // independently of Unix permissions or whether tests run as root.
        std::fs::create_dir(store.directory.join("blocked.json")).unwrap();
        let mut unsaved = store.read("part").await.unwrap();
        unsaved.id = "blocked".into();
        unsaved.revision = 1;
        assert!(store.save(&unsaved).is_err());
        assert_eq!(store.read("part").await.unwrap().revision, 0);
        assert_eq!(
            store.read("part").await.unwrap().proposal.unwrap().id,
            preview["proposal"]["id"].as_str().unwrap()
        );
        std::fs::write(store.directory.join("part.json"), b"broken json").unwrap();
        assert!(store.read("part").await.is_err());
        assert!(store.read("../outside").await.is_err());
    }

    #[test]
    fn parameter_edits_do_not_change_operation_or_references() {
        let mut source = script();
        assert!(edit_parameters(&mut source, 0, 0, json!({"op":2}).as_object().unwrap()).is_err());
        assert!(
            edit_parameters(
                &mut source,
                0,
                0,
                json!({"width":"12 cm"}).as_object().unwrap()
            )
            .is_err()
        );
        edit_parameters(&mut source, 0, 0, json!({"width":55}).as_object().unwrap()).unwrap();
        assert_eq!(source["components"][0]["steps"][0]["width"], 55);
        assert_eq!(
            feature_tree(&source).unwrap()[0]["features"][1]["depends_on"],
            json!(["component-0/step-0"])
        );
    }

    #[test]
    fn legacy_workspace_json_without_bom_reads_cleanly() {
        let legacy = json!({
            "schema_version": 1,
            "id": "part",
            "revision": 0,
            "units": "mm",
            "states": [{"design_id": null, "features": []}],
            "cursor": 0,
            "proposal": null,
            "history": []
        });
        let state: Workspace = serde_json::from_value(legacy).unwrap();
        assert!(state.bom.is_none());
        let snapshot = state.snapshot();
        assert_eq!(snapshot["bom"], Value::Null);
        assert_eq!(snapshot["capabilities"]["assemblies_and_mates"], true);
    }

    #[tokio::test]
    async fn bom_stage_actions_and_persistence_round_trip() {
        use crate::bom::{MateConstraint, MateKind, PartStatus};

        let dir = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::new(dir.path());
        let script = json!({
            "summary": "stacked plates",
            "components": [
                {
                    "name": "plate",
                    "steps": [
                        {"op": "sketch", "width": 40, "height": 30},
                        {"op": "extrude", "length": 5}
                    ]
                },
                {
                    "name": "cover",
                    "steps": [
                        {"op": "sketch", "width": 40, "height": 30},
                        {"op": "extrude", "length": 2}
                    ]
                }
            ],
            "assembly": [
                {"op": "place", "component": "plate", "x": 0, "y": 0, "z": 0},
                {"op": "place", "component": "cover", "x": 0, "y": 0, "z": 5}
            ]
        });
        let staged = store.stage("bom", 0, &design(), &script).await.unwrap();
        assert_eq!(staged["capabilities"]["assemblies_and_mates"], true);
        assert_eq!(staged["bom"]["parts"].as_array().unwrap().len(), 2);
        assert_eq!(staged["bom"]["parts"][0]["name"], "plate");
        assert_eq!(staged["bom"]["parts"][0]["status"], "planned");

        let snap = store.freeze_part("bom", 0, "plate").await.unwrap();
        assert_eq!(snap["revision"], 1);
        assert_eq!(snap["bom"]["parts"][0]["status"], "frozen");

        let snap = store
            .set_part_material("bom", 1, "plate", Some("6061-T6".to_owned()))
            .await
            .unwrap();
        assert_eq!(snap["revision"], 2);
        assert_eq!(snap["bom"]["parts"][0]["material"], "6061-T6");

        let snap = store
            .add_mate(
                "bom",
                2,
                MateConstraint {
                    id: String::new(),
                    kind: MateKind::Coaxial,
                    part_a: "plate".to_owned(),
                    datum_a: "center_axis".to_owned(),
                    part_b: "cover".to_owned(),
                    datum_b: "center_axis".to_owned(),
                    offset_mm: 0.0,
                    status: String::new(),
                    detail: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(snap["revision"], 3);
        assert_eq!(snap["bom"]["mates"][0]["status"], "resolved");
        let mate_id = snap["bom"]["mates"][0]["id"].as_str().unwrap().to_owned();

        let snap = store.unfreeze_part("bom", 3, "plate").await.unwrap();
        assert_eq!(snap["revision"], 4);
        assert_eq!(snap["bom"]["parts"][0]["status"], "review");
        assert_eq!(snap["bom"]["parts"][1]["status"], "stale");
        assert_eq!(
            snap["bom"]["parts"][1]["stale_reason"],
            "Mated part 'plate' was unfrozen for revision"
        );

        let snap = store.remove_mate("bom", 4, &mate_id).await.unwrap();
        assert_eq!(snap["revision"], 5);
        assert!(snap["bom"]["mates"].as_array().unwrap().is_empty());

        let reloaded = store.read("bom").await.unwrap();
        let bom = reloaded.bom.as_ref().unwrap();
        assert_eq!(bom.parts[0].material.as_deref(), Some("6061-T6"));
        assert_eq!(bom.parts[1].status, PartStatus::Stale);
        assert_eq!(reloaded.snapshot()["revision"], 5);

        assert!(store.freeze_part("bom", 0, "plate").await.is_err());
        assert!(store.freeze_part("bom", 5, "ghost").await.is_err());
        assert_eq!(store.read("bom").await.unwrap().revision, 5);
    }

    #[tokio::test]
    async fn rejecting_staged_proposal_restores_committed_bom() {
        use crate::bom::PartStatus;

        let dir = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::new(dir.path());
        let staged = store.stage("bom", 0, &design(), &script()).await.unwrap();
        let first_pid = staged["proposal"]["id"].as_str().unwrap().to_owned();
        store
            .transact("bom", 0, "approve", Some(&first_pid))
            .await
            .unwrap();
        let frozen = store.freeze_part("bom", 1, "plate").await.unwrap();
        assert_eq!(frozen["revision"], 2);
        assert_eq!(frozen["bom"]["parts"][0]["status"], "frozen");

        let mut changed = design();
        changed["design_id"] = json!("b".repeat(64));
        let staged = store.stage("bom", 2, &changed, &script()).await.unwrap();
        let proposal_id = staged["proposal"]["id"].as_str().unwrap().to_owned();
        assert_eq!(staged["bom"]["parts"][0]["status"], "review");
        assert_eq!(staged["model"]["bom"]["parts"][0]["status"], "frozen");

        let rejected = store
            .transact("bom", 2, "reject", Some(&proposal_id))
            .await
            .unwrap();
        assert_eq!(rejected["bom"]["parts"][0]["status"], "frozen");
        assert_eq!(rejected["model"]["bom"]["parts"][0]["status"], "frozen");
        let reloaded = store.read("bom").await.unwrap();
        assert_eq!(
            reloaded.model().bom.as_ref().unwrap().parts[0].status,
            PartStatus::Frozen
        );
        assert_eq!(
            reloaded.bom.as_ref().unwrap().parts[0].status,
            PartStatus::Frozen
        );
    }

    #[tokio::test]
    async fn bom_mutation_on_pending_proposal_keeps_it_approvable() {
        use crate::bom::PartStatus;

        let dir = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::new(dir.path());
        let staged = store.stage("bom", 0, &design(), &script()).await.unwrap();
        let proposal_id = staged["proposal"]["id"].as_str().unwrap().to_owned();

        let snap = store.freeze_part("bom", 0, "plate").await.unwrap();
        assert_eq!(snap["revision"], 1);
        assert_eq!(snap["bom"]["parts"][0]["status"], "frozen");
        assert_eq!(snap["proposal"]["status"], "pending");
        assert_eq!(snap["proposal"]["base_revision"], 1);

        let snap = store
            .set_part_material("bom", 1, "plate", Some("6061-T6".to_owned()))
            .await
            .unwrap();
        assert_eq!(snap["revision"], 2);
        assert_eq!(snap["bom"]["parts"][0]["material"], "6061-T6");
        assert_eq!(snap["proposal"]["base_revision"], 2);

        let approved = store
            .transact("bom", 2, "approve", Some(&proposal_id))
            .await
            .unwrap();
        assert_eq!(approved["proposal"]["status"], "approved");
        assert_eq!(approved["revision"], 3);
        assert_eq!(approved["bom"]["parts"][0]["status"], "frozen");
        assert_eq!(approved["bom"]["parts"][0]["material"], "6061-T6");
        assert_eq!(approved["model"]["bom"]["parts"][0]["status"], "frozen");

        let reloaded = store.read("bom").await.unwrap();
        assert_eq!(
            reloaded.model().bom.as_ref().unwrap().parts[0].status,
            PartStatus::Frozen
        );
        assert_eq!(
            reloaded.bom.as_ref().unwrap().parts[0].material.as_deref(),
            Some("6061-T6")
        );
    }

    #[tokio::test]
    async fn undo_and_redo_restore_bom_of_each_revision() {
        use crate::bom::PartStatus;

        let dir = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::new(dir.path());
        let staged = store.stage("bom", 0, &design(), &script()).await.unwrap();
        let first_pid = staged["proposal"]["id"].as_str().unwrap().to_owned();
        let approved = store
            .transact("bom", 0, "approve", Some(&first_pid))
            .await
            .unwrap();
        assert_eq!(approved["revision"], 1);
        assert_eq!(approved["bom"]["parts"][0]["status"], "planned");

        let frozen = store.freeze_part("bom", 1, "plate").await.unwrap();
        assert_eq!(frozen["revision"], 2);
        assert_eq!(frozen["bom"]["parts"][0]["status"], "frozen");

        let mut changed = design();
        changed["design_id"] = json!("b".repeat(64));
        let staged = store.stage("bom", 2, &changed, &script()).await.unwrap();
        let second_pid = staged["proposal"]["id"].as_str().unwrap().to_owned();
        assert_eq!(staged["bom"]["parts"][0]["status"], "review");
        let approved = store
            .transact("bom", 2, "approve", Some(&second_pid))
            .await
            .unwrap();
        assert_eq!(approved["revision"], 3);
        assert_eq!(approved["bom"]["parts"][0]["status"], "review");

        let undone = store.transact("bom", 3, "undo", None).await.unwrap();
        assert_eq!(undone["revision"], 4);
        assert_eq!(undone["bom"]["parts"][0]["status"], "frozen");
        assert_eq!(undone["model"]["bom"]["parts"][0]["status"], "frozen");
        assert_eq!(
            store.read("bom").await.unwrap().model().bom.as_ref().unwrap().parts[0].status,
            PartStatus::Frozen
        );

        let redone = store.transact("bom", 4, "redo", None).await.unwrap();
        assert_eq!(redone["revision"], 5);
        assert_eq!(redone["bom"]["parts"][0]["status"], "review");
        assert_eq!(redone["model"]["bom"]["parts"][0]["status"], "review");
    }

    #[tokio::test]
    async fn legacy_workspace_bom_hydrates_committed_model_bom() {
        use crate::bom::PartStatus;

        let dir = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::new(dir.path());
        let staged = store.stage("legacy", 0, &design(), &script()).await.unwrap();
        let pid = staged["proposal"]["id"].as_str().unwrap().to_owned();
        store
            .transact("legacy", 0, "approve", Some(&pid))
            .await
            .unwrap();
        let path = store.directory.join("legacy.json");
        let mut saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(saved["bom"]["parts"].is_array());
        for state in saved["states"].as_array_mut().unwrap() {
            state.as_object_mut().unwrap().remove("bom");
        }
        std::fs::write(&path, serde_json::to_vec(&saved).unwrap()).unwrap();

        let loaded = store.read("legacy").await.unwrap();
        assert_eq!(
            loaded.model().bom.as_ref().unwrap().parts[0].status,
            PartStatus::Planned
        );
        assert_eq!(loaded.snapshot()["bom"]["parts"][0]["name"], "plate");
    }

    #[tokio::test]
    async fn first_proposal_reject_and_undo_to_empty_leave_bom_empty() {
        let dir = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::new(dir.path());

        // Rejecting the very first staged proposal must leave the empty workspace BOM null.
        let staged = store.stage("fresh", 0, &design(), &script()).await.unwrap();
        let first_pid = staged["proposal"]["id"].as_str().unwrap().to_owned();
        let rejected = store
            .transact("fresh", 0, "reject", Some(&first_pid))
            .await
            .unwrap();
        assert!(rejected["model"]["design_id"].is_null());
        assert!(rejected["bom"].is_null(), "rejected first proposal leaked BOM: {rejected}");
        assert!(store.read("fresh").await.unwrap().model().bom.is_none());

        // Approving a first proposal and undoing back to cursor 0 must also clear the BOM.
        let rev_after_reject = rejected["revision"].as_u64().unwrap();
        let staged = store
            .stage("fresh", rev_after_reject, &design(), &script())
            .await
            .unwrap();
        let second_pid = staged["proposal"]["id"].as_str().unwrap().to_owned();
        let approved = store
            .transact("fresh", rev_after_reject, "approve", Some(&second_pid))
            .await
            .unwrap();
        assert_eq!(approved["bom"]["parts"].as_array().unwrap().len(), 1);

        let rev_after_approve = approved["revision"].as_u64().unwrap();
        let undone = store
            .transact("fresh", rev_after_approve, "undo", None)
            .await
            .unwrap();
        assert!(undone["model"]["design_id"].is_null());
        assert!(undone["bom"].is_null(), "undo back to empty workspace leaked BOM: {undone}");
        assert!(store.read("fresh").await.unwrap().model().bom.is_none());
    }
}
