//! Disk-usage accounting and hash-chain-safe artifact pruning for Dawn CAD Studio.
//!
//! The session journal (`studio-journal.sqlite3`) is append-only and hash-chained,
//! so pruning **never** deletes journal rows. Instead, it:
//!
//! 1. protects every `design_id` referenced by any workspace (committed model,
//!    undo/redo stack, or pending proposal), every caller-pinned `design_id`,
//!    and the latest `keep_latest` recorded designs;
//! 2. always preserves `script` JSON artifacts (small and sufficient to audit or
//!    re-derive past designs);
//! 3. reclaims large binary blobs (`step`, `fcstd`, `stl`) and unreferenced
//!    orphan files under `artifacts/objects/` whose designs fall outside the
//!    protected set.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde_json::{Value, json};

use crate::client_state::CLIENT_STATE_DB_NAME;
use crate::errors::FlatError;
use crate::keychain::{ActiveCredentialBackend, CredentialStoreMode, WINDOWS_DPAPI_FILE_NAME};
use crate::schemas::valid_design_id;
use crate::settings::STUDIO_SETTINGS_FILE_NAME;

/// Optional environment variable configuring a soft storage quota in bytes.
pub const STORAGE_QUOTA_ENV_VAR: &str = "DAWN_CAD_STUDIO_STORAGE_QUOTA_BYTES";
/// Default number of most recent designs whose binary artifacts are retained.
pub const DEFAULT_KEEP_LATEST_DESIGNS: usize = 20;
/// Maximum value accepted for `keep_latest`.
pub const MAX_KEEP_LATEST_DESIGNS: usize = 1_000;
/// Maximum number of explicitly pinned design IDs per prune request.
pub const MAX_PINNED_DESIGN_IDS: usize = 256;

const STUDIO_JOURNAL_DB_NAME: &str = "studio-journal.sqlite3";

/// Validated parameters for `POST /api/studio/storage/prune`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PruneRequest {
    pub keep_latest: usize,
    pub pinned_design_ids: Vec<String>,
    pub dry_run: bool,
}

impl Default for PruneRequest {
    fn default() -> Self {
        Self {
            keep_latest: DEFAULT_KEEP_LATEST_DESIGNS,
            pinned_design_ids: Vec::new(),
            dry_run: false,
        }
    }
}

/// Parse and validate a prune request JSON object.
///
/// # Errors
///
/// Returns `422 invalid_request` for unknown fields or out-of-range parameters.
pub fn parse_prune_request(
    map: &serde_json::Map<String, Value>,
) -> Result<PruneRequest, FlatError> {
    let invalid = |detail: String| {
        FlatError::new(
            422,
            "invalid_request",
            "the storage prune request is not valid",
            vec![detail],
        )
    };
    for key in map.keys() {
        if !matches!(
            key.as_str(),
            "keep_latest" | "pinned_design_ids" | "dry_run"
        ) {
            return Err(invalid(format!("unknown field '{key}'")));
        }
    }
    let keep_latest = match map.get("keep_latest") {
        None | Some(Value::Null) => DEFAULT_KEEP_LATEST_DESIGNS,
        Some(value) => {
            let Some(n) = value.as_u64() else {
                return Err(invalid(
                    "keep_latest must be a non-negative integer".to_owned(),
                ));
            };
            let n = usize::try_from(n).unwrap_or(usize::MAX);
            if n > MAX_KEEP_LATEST_DESIGNS {
                return Err(invalid(format!(
                    "keep_latest must be at most {MAX_KEEP_LATEST_DESIGNS}"
                )));
            }
            n
        }
    };
    let dry_run = match map.get("dry_run") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(_) => return Err(invalid("dry_run must be a boolean".to_owned())),
    };
    let mut pinned_design_ids = Vec::new();
    if let Some(raw_pins) = map.get("pinned_design_ids") {
        let Some(items) = raw_pins.as_array() else {
            return Err(invalid(
                "pinned_design_ids must be a list of design ids".to_owned(),
            ));
        };
        if items.len() > MAX_PINNED_DESIGN_IDS {
            return Err(invalid(format!(
                "pinned_design_ids may list at most {MAX_PINNED_DESIGN_IDS} ids"
            )));
        }
        for item in items {
            let Some(id) = item.as_str() else {
                return Err(invalid(
                    "every pinned_design_ids entry must be a string".to_owned(),
                ));
            };
            if !valid_design_id(id) {
                return Err(invalid(
                    "every pinned_design_ids entry must be a sha256 design id".to_owned(),
                ));
            }
            pinned_design_ids.push(id.to_owned());
        }
    }
    Ok(PruneRequest {
        keep_latest,
        pinned_design_ids,
        dry_run,
    })
}

/// Resolve the optional configured storage quota in bytes.
#[must_use]
pub fn quota_bytes_from_environ(environ: &BTreeMap<String, String>) -> Option<u64> {
    let raw = environ.get(STORAGE_QUOTA_ENV_VAR)?.trim();
    if raw.is_empty() {
        return None;
    }
    raw.parse::<u64>().ok().filter(|value| *value > 0)
}

/// Summary of every digest belonging to a recorded design.
#[derive(Default)]
struct JournalArtifactIndex {
    /// Designs ordered oldest -> newest by last seen journal sequence.
    ordered_designs: Vec<String>,
    /// All script digests (always preserved).
    script_digests: BTreeSet<String>,
    /// Binary artifact digests (`step`, `fcstd`, `stl`) per design_id.
    design_binary_digests: BTreeMap<String, BTreeSet<String>>,
}

/// Inspect current storage usage and prunable reclaimable space.
/// # Errors
///
/// Returns an error when an existing `studio-journal.sqlite3` cannot be
/// opened or queried, so an unreadable journal is never mistaken for an empty
/// one.
pub fn inspect_storage(
    data_dir: &Path,
    quota_bytes: Option<u64>,
    credential_mode: CredentialStoreMode,
    active_credential_backend: ActiveCredentialBackend,
    keep_latest_preview: usize,
) -> Result<Value, FlatError> {
    let journal_bytes = sqlite_family_bytes(&data_dir.join(STUDIO_JOURNAL_DB_NAME));
    let client_state_bytes = sqlite_family_bytes(&data_dir.join(CLIENT_STATE_DB_NAME));
    let settings_bytes = file_len(&data_dir.join(STUDIO_SETTINGS_FILE_NAME))
        + file_len(&data_dir.join(WINDOWS_DPAPI_FILE_NAME));
    let workspaces_bytes = dir_tree_bytes(&data_dir.join("workspaces"));
    let plans_bytes = dir_tree_bytes(&data_dir.join("plans"));
    let artifact_files = list_artifact_blobs(data_dir);
    let artifacts_bytes: u64 = artifact_files.values().map(|(_, size)| *size).sum();
    let total_bytes = journal_bytes
        + client_state_bytes
        + settings_bytes
        + workspaces_bytes
        + plans_bytes
        + artifacts_bytes;

    let workspace_designs = active_workspace_designs(data_dir);
    let index = index_journal_artifacts(data_dir).map_err(journal_read_error)?;
    let protected_designs = compute_protected_designs(
        &index.ordered_designs,
        &workspace_designs,
        &[],
        keep_latest_preview,
    );
    let prunable = compute_prunable_blobs(&artifact_files, &index, &protected_designs);
    let prunable_bytes: u64 = prunable.iter().map(|(_, _, size)| *size).sum();

    Ok(json!({
        "data_dir": data_dir.to_string_lossy(),
        "total_bytes": total_bytes,
        "quota_bytes": quota_bytes,
        "over_quota": quota_bytes.is_some_and(|limit| total_bytes > limit),
        "categories": {
            "journal_bytes": journal_bytes,
            "artifacts_bytes": artifacts_bytes,
            "artifact_count": artifact_files.len(),
            "workspaces_bytes": workspaces_bytes,
            "plans_bytes": plans_bytes,
            "client_state_bytes": client_state_bytes,
            "settings_bytes": settings_bytes,
        },
        "designs": {
            "total_recorded": index.ordered_designs.len(),
            "active_workspace_designs": workspace_designs.into_iter().collect::<Vec<_>>(),
            "default_keep_latest": keep_latest_preview,
            "prunable_artifacts": prunable.len(),
            "prunable_bytes": prunable_bytes,
        },
        "credential_store": {
            "mode": credential_mode.as_str(),
            "active_backend": active_credential_backend.as_str(),
        },
    }))
}

/// Execute (or dry-run) safe binary artifact pruning while keeping the session
/// journal hash chain 100% intact.
///
/// # Errors
///
/// Returns an error without deleting anything when an existing
/// `studio-journal.sqlite3` cannot be opened or queried. Pruning must never
/// proceed with an empty protection set inferred from a broken journal.
pub fn prune_storage(
    data_dir: &Path,
    request: &PruneRequest,
    quota_bytes: Option<u64>,
    credential_mode: CredentialStoreMode,
    active_credential_backend: ActiveCredentialBackend,
) -> Result<Value, FlatError> {
    let artifact_files = list_artifact_blobs(data_dir);
    let workspace_designs = active_workspace_designs(data_dir);
    let index = index_journal_artifacts(data_dir).map_err(journal_read_error)?;
    let protected_designs = compute_protected_designs(
        &index.ordered_designs,
        &workspace_designs,
        &request.pinned_design_ids,
        request.keep_latest,
    );
    let prunable = compute_prunable_blobs(&artifact_files, &index, &protected_designs);

    let mut removed_blobs = 0usize;
    let mut reclaimed_bytes = 0u64;
    if request.dry_run {
        removed_blobs = prunable.len();
        reclaimed_bytes = prunable.iter().map(|(_, _, size)| *size).sum();
    } else {
        for (_digest, path, size) in &prunable {
            if fs::remove_file(path).is_ok() {
                removed_blobs += 1;
                reclaimed_bytes += *size;
                if let Some(parent) = path.parent() {
                    let _ = fs::remove_dir(parent);
                }
            }
        }
    }
    let storage = inspect_storage(
        data_dir,
        quota_bytes,
        credential_mode,
        active_credential_backend,
        request.keep_latest,
    )?;
    Ok(json!({
        "dry_run": request.dry_run,
        "keep_latest": request.keep_latest,
        "removed_blobs": removed_blobs,
        "reclaimed_bytes": reclaimed_bytes,
        "protected_designs": protected_designs.len(),
        "journal_chain_preserved": true,
        "storage": storage,
    }))
}

fn compute_protected_designs(
    ordered_designs: &[String],
    workspace_designs: &BTreeSet<String>,
    pinned: &[String],
    keep_latest: usize,
) -> BTreeSet<String> {
    let mut protected = workspace_designs.clone();
    for id in pinned {
        protected.insert(id.clone());
    }
    for id in ordered_designs.iter().rev().take(keep_latest) {
        protected.insert(id.clone());
    }
    protected
}

fn compute_prunable_blobs(
    artifact_files: &BTreeMap<String, (PathBuf, u64)>,
    index: &JournalArtifactIndex,
    protected_designs: &BTreeSet<String>,
) -> Vec<(String, PathBuf, u64)> {
    let mut protected_digests = index.script_digests.clone();
    for design_id in protected_designs {
        if let Some(digests) = index.design_binary_digests.get(design_id) {
            protected_digests.extend(digests.iter().cloned());
        }
    }
    artifact_files
        .iter()
        .filter(|(digest, _)| !protected_digests.contains(*digest))
        .map(|(digest, (path, size))| (digest.clone(), path.clone(), *size))
        .collect()
}

fn file_len(path: &Path) -> u64 {
    fs::metadata(path).map_or(0, |meta| if meta.is_file() { meta.len() } else { 0 })
}

fn sqlite_family_bytes(db_path: &Path) -> u64 {
    let base = db_path.to_string_lossy();
    file_len(db_path)
        + file_len(Path::new(&format!("{base}-wal")))
        + file_len(Path::new(&format!("{base}-shm")))
}

fn dir_tree_bytes(dir: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            total += dir_tree_bytes(&path);
        } else if path.is_file() {
            total += file_len(&path);
        }
    }
    total
}

fn list_artifact_blobs(data_dir: &Path) -> BTreeMap<String, (PathBuf, u64)> {
    let mut blobs = BTreeMap::new();
    let objects_root = data_dir.join("artifacts").join("objects");
    let Ok(buckets) = fs::read_dir(objects_root) else {
        return blobs;
    };
    for bucket in buckets.flatten() {
        let bucket_path = bucket.path();
        if !bucket_path.is_dir() {
            continue;
        }
        let Ok(files) = fs::read_dir(&bucket_path) else {
            continue;
        };
        for file in files.flatten() {
            let path = file.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if valid_design_id(name) {
                blobs.insert(name.to_owned(), (path.clone(), file_len(&path)));
            }
        }
    }
    blobs
}

fn active_workspace_designs(data_dir: &Path) -> BTreeSet<String> {
    let mut designs = BTreeSet::new();
    let Ok(entries) = fs::read_dir(data_dir.join("workspaces")) else {
        return designs;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = fs::read(&path) else {
            continue;
        };
        let Ok(doc) = serde_json::from_slice::<Value>(&raw) else {
            continue;
        };
        if let Some(states) = doc.get("states").and_then(Value::as_array) {
            for state in states {
                if let Some(id) = state.get("design_id").and_then(Value::as_str) {
                    if valid_design_id(id) {
                        designs.insert(id.to_owned());
                    }
                }
            }
        }
        if let Some(id) = doc
            .pointer("/proposal/model/design_id")
            .and_then(Value::as_str)
        {
            if valid_design_id(id) {
                designs.insert(id.to_owned());
            }
        }
    }
    designs
}

fn journal_read_error(detail: String) -> FlatError {
    FlatError::new(
        500,
        "internal_error",
        "the studio journal could not be read",
        vec![detail],
    )
}

fn index_journal_artifacts(data_dir: &Path) -> Result<JournalArtifactIndex, String> {
    let mut index = JournalArtifactIndex::default();
    let db_path = data_dir.join(STUDIO_JOURNAL_DB_NAME);
    if !db_path.is_file() {
        return Ok(index);
    }
    let conn = Connection::open_with_flags(
        &db_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| format!("the studio journal could not be opened: {error}"))?;
    let mut stmt =
        conn.prepare("SELECT event_type, payload_json FROM studio_events ORDER BY sequence ASC")
            .map_err(|error| format!("the studio journal could not be queried: {error}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| format!("the studio journal could not be queried: {error}"))?;
    let mut design_order: Vec<String> = Vec::new();
    for row in rows {
        let (event_type, raw_payload) =
            row.map_err(|error| format!("the studio journal could not be read: {error}"))?;
        let Ok(payload) = serde_json::from_str::<Value>(&raw_payload) else {
            continue;
        };
        let design_id = payload
            .get("design_id")
            .and_then(Value::as_str)
            .filter(|id| valid_design_id(id))
            .map(str::to_owned);
        if let Some(id) = &design_id {
            if let Some(pos) = design_order.iter().position(|seen| seen == id) {
                design_order.remove(pos);
            }
            design_order.push(id.clone());
        }
        if event_type == "artifact.stored" {
            let kind = payload.get("kind").and_then(Value::as_str).unwrap_or("");
            let digest = payload
                .get("sha256")
                .or_else(|| payload.get("digest"))
                .and_then(Value::as_str)
                .filter(|d| valid_design_id(d));
            if let Some(digest) = digest {
                if kind == "script" {
                    index.script_digests.insert(digest.to_owned());
                } else if let Some(id) = &design_id {
                    index
                        .design_binary_digests
                        .entry(id.clone())
                        .or_default()
                        .insert(digest.to_owned());
                }
            }
        } else if event_type == "provider.build.completed" || event_type == "design.compiled" {
            if let Some(id) = &design_id {
                if let Some(script_sha) = payload
                    .get("script_sha256")
                    .and_then(Value::as_str)
                    .filter(|d| valid_design_id(d))
                {
                    index.script_digests.insert(script_sha.to_owned());
                }
                for key in ["step_sha256", "native_sha256", "stl_sha256"] {
                    if let Some(digest) = payload
                        .get(key)
                        .and_then(Value::as_str)
                        .filter(|d| valid_design_id(d))
                    {
                        index
                            .design_binary_digests
                            .entry(id.clone())
                            .or_default()
                            .insert(digest.to_owned());
                    }
                }
            }
        }
    }
    index.ordered_designs = design_order;
    Ok(index)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_blob(root: &Path, digest: &str, bytes: &[u8]) {
        let dir = root.join("artifacts").join("objects").join(&digest[..2]);
        fs::create_dir_all(&dir).expect("mkdir");
        fs::write(dir.join(digest), bytes).expect("write");
    }

    #[test]
    fn prune_keeps_scripts_recent_and_pinned_and_reclaims_old_binary_blobs() {
        let dir = tempfile::tempdir().expect("tempdir");
        let old_design = "a".repeat(64);
        let new_design = "b".repeat(64);
        let old_script = "1".repeat(64);
        let old_step = "2".repeat(64);
        let new_step = "3".repeat(64);
        let orphan_blob = "4".repeat(64);

        write_blob(dir.path(), &old_script, b"{\"script\":{}}");
        write_blob(dir.path(), &old_step, &[0u8; 4096]);
        write_blob(dir.path(), &new_step, &[1u8; 2048]);
        write_blob(dir.path(), &orphan_blob, &[2u8; 1024]);

        let conn = Connection::open(dir.path().join(STUDIO_JOURNAL_DB_NAME)).expect("open db");
        conn.execute(
            "CREATE TABLE studio_events (sequence INTEGER PRIMARY KEY, event_type TEXT, payload_json TEXT)",
            [],
        )
        .expect("create");
        conn.execute(
            "INSERT INTO studio_events VALUES (1, 'artifact.stored', ?1)",
            [
                json!({"design_id": old_design, "kind": "script", "sha256": old_script})
                    .to_string(),
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO studio_events VALUES (2, 'artifact.stored', ?1)",
            [json!({"design_id": old_design, "kind": "step", "sha256": old_step}).to_string()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO studio_events VALUES (3, 'artifact.stored', ?1)",
            [json!({"design_id": new_design, "kind": "step", "sha256": new_step}).to_string()],
        )
        .unwrap();
        drop(conn);

        // Dry run removes nothing.
        let dry = prune_storage(
            dir.path(),
            &PruneRequest {
                keep_latest: 1,
                pinned_design_ids: Vec::new(),
                dry_run: true,
            },
            Some(10_000),
            CredentialStoreMode::File,
            ActiveCredentialBackend::File,
        )
        .expect("dry prune");
        assert_eq!(dry["removed_blobs"], json!(2)); // old_step + orphan_blob
        assert_eq!(dry["reclaimed_bytes"], json!(4096 + 1024));

        // Real run removes old_step and orphan_blob, preserves old_script and new_step.
        let pruned = prune_storage(
            dir.path(),
            &PruneRequest {
                keep_latest: 1,
                pinned_design_ids: Vec::new(),
                dry_run: false,
            },
            Some(10_000),
            CredentialStoreMode::File,
            ActiveCredentialBackend::File,
        )
        .expect("prune");
        assert_eq!(pruned["removed_blobs"], json!(2));
        assert_eq!(pruned["reclaimed_bytes"], json!(5120));
        assert!(
            dir.path()
                .join("artifacts/objects/11")
                .join(&old_script)
                .exists()
        );
        assert!(
            dir.path()
                .join("artifacts/objects/33")
                .join(&new_step)
                .exists()
        );
        assert!(
            !dir.path()
                .join("artifacts/objects/22")
                .join(&old_step)
                .exists()
        );
        assert!(
            !dir.path()
                .join("artifacts/objects/44")
                .join(&orphan_blob)
                .exists()
        );
    }
    #[test]
    fn missing_journal_db_still_prunes_and_corrupt_journal_refuses_to_delete_blobs() {
        let dir = tempfile::tempdir().expect("tempdir");
        let orphan_blob = "5".repeat(64);
        write_blob(dir.path(), &orphan_blob, &[9u8; 512]);

        // A brand-new data dir has no journal yet; pruning proceeds safely.
        let missing = prune_storage(
            dir.path(),
            &PruneRequest {
                keep_latest: 0,
                pinned_design_ids: Vec::new(),
                dry_run: true,
            },
            None,
            CredentialStoreMode::File,
            ActiveCredentialBackend::File,
        )
        .expect("missing journal is allowed");
        assert_eq!(missing["removed_blobs"], json!(1));

        // A corrupt journal must never be treated as empty: pruning fails and
        // the blob remains on disk.
        let journal = dir.path().join(STUDIO_JOURNAL_DB_NAME);
        fs::write(&journal, b"this is not a sqlite database").expect("write corrupt journal");
        let error = prune_storage(
            dir.path(),
            &PruneRequest {
                keep_latest: 0,
                pinned_design_ids: Vec::new(),
                dry_run: false,
            },
            None,
            CredentialStoreMode::File,
            ActiveCredentialBackend::File,
        )
        .expect_err("corrupt journal must refuse pruning");
        assert!(
            error.message.contains("journal"),
            "unexpected error message: {}",
            error.message
        );
        assert!(dir.path().join("artifacts/objects/55").join(&orphan_blob).exists());

        // A readable SQLite DB without studio_events is also a query error.
        let _ = fs::remove_file(&journal);
        let conn = Connection::open(&journal).expect("open sqlite");
        conn.execute("CREATE TABLE wrong_table (id INTEGER PRIMARY KEY)", [])
            .expect("create wrong table");
        drop(conn);
        let error = prune_storage(
            dir.path(),
            &PruneRequest {
                keep_latest: 0,
                pinned_design_ids: Vec::new(),
                dry_run: true,
            },
            None,
            CredentialStoreMode::File,
            ActiveCredentialBackend::File,
        )
        .expect_err("missing studio_events must refuse pruning");
        assert!(
            error.details.iter().any(|detail| detail.contains("studio_events")),
            "unexpected error details: {:?}",
            error.details
        );
    }

}
