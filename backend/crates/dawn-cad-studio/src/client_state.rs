//! Persistent SQLite store for Studio client conversations and UI preferences.
//!
//! Desktop launches pick a fresh ephemeral loopback port on every start, which
//! changes the browser origin (`http://127.0.0.1:<port>`) and orphans browser
//! `IndexedDB` / `localStorage` partitions. Storing conversations and UI
//! preferences in `<data_dir>/studio-state.sqlite3` guarantees that threads,
//! drafts, appearance choices, selected providers and the one-time engineering
//! safety acknowledgement survive restarts and updates across every platform.
//!
//! No bearer tokens, API keys or geometry blobs are ever persisted here: secret
//! field names are refused on write as defense-in-depth.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};
use tokio::sync::Mutex;

use crate::boundary::TOKEN_FILE_MODE;
use crate::errors::FlatError;

/// SQLite database filename under the Studio data directory.
pub const CLIENT_STATE_DB_NAME: &str = "studio-state.sqlite3";
/// Maximum number of conversations retained in the local store.
pub const MAX_CONVERSATIONS: usize = 500;
/// Maximum serialised JSON size of a single conversation record (2 MiB).
pub const MAX_CONVERSATION_BYTES: usize = 2 * 1024 * 1024;
/// Maximum serialised JSON size of the preferences document (64 KiB).
pub const MAX_PREFERENCES_BYTES: usize = 64 * 1024;

const FORBIDDEN_PREF_SUBSTRINGS: &[&str] = &[
    "api_key",
    "apikey",
    "secret",
    "password",
    "bearer",
    "token",
    "credential",
    "private_key",
];

fn flat_error(status: u16, code: &'static str, message: &'static str) -> FlatError {
    FlatError::new(status, code, message, Vec::new())
}

fn storage_error() -> FlatError {
    flat_error(
        503,
        "client_state_unavailable",
        "the local studio state database could not be read or updated",
    )
}

/// Conversation identifiers are opaque slugs, never filesystem paths.
#[must_use]
pub fn valid_conversation_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        && !id.starts_with('.')
        && !id.contains("..")
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn contains_forbidden_secret_key(value: &Value) -> bool {
    match value {
        Value::Object(map) => map.iter().any(|(key, child)| {
            let lowered = key.to_ascii_lowercase();
            FORBIDDEN_PREF_SUBSTRINGS
                .iter()
                .any(|needle| lowered.contains(needle))
                || contains_forbidden_secret_key(child)
        }),
        Value::Array(items) => items.iter().any(contains_forbidden_secret_key),
        _ => false,
    }
}

/// Thread-safe handle to `<data_dir>/studio-state.sqlite3`.
pub struct ClientStateStore {
    path: PathBuf,
    gate: Mutex<()>,
}

impl ClientStateStore {
    /// Prepare a store rooted at `data_dir`. The database file is created on
    /// first read or write so constructing the store never mutates disk early.
    #[must_use]
    pub fn new(data_dir: &Path) -> Self {
        Self {
            path: data_dir.join(CLIENT_STATE_DB_NAME),
            gate: Mutex::new(()),
        }
    }

    /// Path to the SQLite database file.
    #[must_use]
    pub fn database_path(&self) -> &Path {
        &self.path
    }

    fn open(&self) -> Result<Connection, FlatError> {
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent).map_err(|_| storage_error())?;
        }
        let existed = self.path.exists();
        let conn = Connection::open(&self.path).map_err(|_| storage_error())?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|_| storage_error())?;
        conn.pragma_update(None, "synchronous", "FULL")
            .map_err(|_| storage_error())?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS conversations (
                id TEXT PRIMARY KEY,
                updated_at TEXT NOT NULL,
                payload_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_conversations_updated_at
                ON conversations(updated_at DESC);
            CREATE TABLE IF NOT EXISTS preferences (
                singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
                updated_at INTEGER NOT NULL,
                payload_json TEXT NOT NULL
            );",
        )
        .map_err(|_| storage_error())?;
        if !existed {
            set_restrictive_mode(&self.path);
        }
        Ok(conn)
    }

    /// List all stored conversations, newest first.
    ///
    /// # Errors
    ///
    /// Returns `503 client_state_unavailable` if SQLite cannot be opened/read.
    pub async fn list_conversations(&self) -> Result<Vec<Value>, FlatError> {
        let _guard = self.gate.lock().await;
        if !self.path.exists() {
            return Ok(Vec::new());
        }
        let conn = self.open()?;
        let mut stmt = conn
            .prepare("SELECT payload_json FROM conversations ORDER BY updated_at DESC, id ASC")
            .map_err(|_| storage_error())?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|_| storage_error())?;
        let mut out = Vec::new();
        for row in rows {
            let raw = row.map_err(|_| storage_error())?;
            if let Ok(parsed @ Value::Object(_)) = serde_json::from_str::<Value>(&raw) {
                out.push(parsed);
            }
        }
        Ok(out)
    }

    /// Read a single conversation by id.
    ///
    /// # Errors
    ///
    /// Returns `422` for an invalid id, `404` when absent, or `503` on I/O failure.
    pub async fn get_conversation(&self, id: &str) -> Result<Value, FlatError> {
        if !valid_conversation_id(id) {
            return Err(flat_error(
                422,
                "invalid_conversation_id",
                "conversation id must be 1 to 64 safe identifier characters",
            ));
        }
        let _guard = self.gate.lock().await;
        if !self.path.exists() {
            return Err(flat_error(
                404,
                "conversation_not_found",
                "the requested conversation does not exist",
            ));
        }
        let conn = self.open()?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT payload_json FROM conversations WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| storage_error())?;
        let Some(raw) = raw else {
            return Err(flat_error(
                404,
                "conversation_not_found",
                "the requested conversation does not exist",
            ));
        };
        serde_json::from_str(&raw).map_err(|_| storage_error())
    }

    /// Upsert one conversation record.
    ///
    /// # Errors
    ///
    /// Returns `422` for malformed or mismatched conversation payloads, `409`
    /// when the conversation cap is reached, or `503` on storage error.
    pub async fn put_conversation(
        &self,
        id: &str,
        mut payload: Map<String, Value>,
    ) -> Result<Value, FlatError> {
        if !valid_conversation_id(id) {
            return Err(flat_error(
                422,
                "invalid_conversation_id",
                "conversation id must be 1 to 64 safe identifier characters",
            ));
        }
        if let Some(body_id) = payload.get("id").and_then(Value::as_str) {
            if body_id != id {
                return Err(flat_error(
                    422,
                    "conversation_id_mismatch",
                    "the conversation body id must match the URL id",
                ));
            }
        } else {
            payload.insert("id".to_owned(), Value::String(id.to_owned()));
        }
        let updated_at = payload
            .get("updatedAt")
            .or_else(|| payload.get("updated_at"))
            .and_then(Value::as_str)
            .filter(|text| !text.trim().is_empty() && text.len() <= 64)
            .map_or_else(|| now_unix_secs().to_string(), str::to_owned);
        let value = Value::Object(payload);
        let serialised = serde_json::to_string(&value).map_err(|_| storage_error())?;
        if serialised.len() > MAX_CONVERSATION_BYTES {
            return Err(flat_error(
                413,
                "conversation_too_large",
                "the conversation exceeds the maximum stored size",
            ));
        }

        let _guard = self.gate.lock().await;
        let conn = self.open()?;
        let exists: bool = conn
            .query_row(
                "SELECT 1 FROM conversations WHERE id = ?1",
                params![id],
                |_| Ok(true),
            )
            .optional()
            .map_err(|_| storage_error())?
            .unwrap_or(false);
        if !exists {
            let count: i64 = conn
                .query_row("SELECT COUNT(*) FROM conversations", [], |row| row.get(0))
                .map_err(|_| storage_error())?;
            if usize::try_from(count).unwrap_or(usize::MAX) >= MAX_CONVERSATIONS {
                return Err(flat_error(
                    409,
                    "conversation_limit_reached",
                    "the local conversation store reached its limit; delete old conversations first",
                ));
            }
        }
        conn.execute(
            "INSERT INTO conversations (id, updated_at, payload_json)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET
               updated_at = excluded.updated_at,
               payload_json = excluded.payload_json",
            params![id, updated_at, serialised],
        )
        .map_err(|_| storage_error())?;
        Ok(value)
    }

    /// Delete a single conversation by id.
    ///
    /// # Errors
    ///
    /// Returns `422` for an invalid id or `503` on storage failure.
    pub async fn delete_conversation(&self, id: &str) -> Result<bool, FlatError> {
        if !valid_conversation_id(id) {
            return Err(flat_error(
                422,
                "invalid_conversation_id",
                "conversation id must be 1 to 64 safe identifier characters",
            ));
        }
        let _guard = self.gate.lock().await;
        if !self.path.exists() {
            return Ok(false);
        }
        let conn = self.open()?;
        let changed = conn
            .execute("DELETE FROM conversations WHERE id = ?1", params![id])
            .map_err(|_| storage_error())?;
        Ok(changed > 0)
    }

    /// Delete every stored conversation and checkpoint the WAL.
    ///
    /// # Errors
    ///
    /// Returns `503` on storage failure.
    pub async fn clear_conversations(&self) -> Result<usize, FlatError> {
        let _guard = self.gate.lock().await;
        if !self.path.exists() {
            return Ok(0);
        }
        let conn = self.open()?;
        let deleted = conn
            .execute("DELETE FROM conversations", [])
            .map_err(|_| storage_error())?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        Ok(deleted)
    }

    /// Read persisted UI preferences (empty object if none saved yet).
    ///
    /// # Errors
    ///
    /// Returns `503` on storage failure.
    pub async fn get_preferences(&self) -> Result<Value, FlatError> {
        let _guard = self.gate.lock().await;
        if !self.path.exists() {
            return Ok(json!({ "preferences": {}, "updated_at": null }));
        }
        let conn = self.open()?;
        let row: Option<(i64, String)> = conn
            .query_row(
                "SELECT updated_at, payload_json FROM preferences WHERE singleton = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|_| storage_error())?;
        let Some((updated_at, raw)) = row else {
            return Ok(json!({ "preferences": {}, "updated_at": null }));
        };
        let parsed: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!({}));
        Ok(json!({ "preferences": parsed, "updated_at": updated_at }))
    }

    /// Merge or replace persisted UI preferences. Secret-shaped keys are refused.
    ///
    /// # Errors
    ///
    /// Returns `422` if secret-like keys are supplied, `413` if oversized, or
    /// `503` on storage failure.
    pub async fn put_preferences(
        &self,
        incoming: Map<String, Value>,
        merge: bool,
    ) -> Result<Value, FlatError> {
        let incoming_value = Value::Object(incoming.clone());
        if contains_forbidden_secret_key(&incoming_value) {
            return Err(flat_error(
                422,
                "secret_field_refused",
                "preferences must not store credentials, tokens or secrets",
            ));
        }
        let _guard = self.gate.lock().await;
        let conn = self.open()?;
        let mut next = if merge {
            conn.query_row(
                "SELECT payload_json FROM preferences WHERE singleton = 1",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|_| storage_error())?
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|value| value.as_object().cloned())
            .unwrap_or_default()
        } else {
            Map::new()
        };
        for (key, value) in incoming {
            next.insert(key, value);
        }
        let next_value = Value::Object(next);
        let serialised = serde_json::to_string(&next_value).map_err(|_| storage_error())?;
        if serialised.len() > MAX_PREFERENCES_BYTES {
            return Err(flat_error(
                413,
                "preferences_too_large",
                "the preferences payload exceeds the bounded size",
            ));
        }
        let updated_at = i64::try_from(now_unix_secs()).unwrap_or(0);
        conn.execute(
            "INSERT INTO preferences (singleton, updated_at, payload_json)
             VALUES (1, ?1, ?2)
             ON CONFLICT(singleton) DO UPDATE SET
               updated_at = excluded.updated_at,
               payload_json = excluded.payload_json",
            params![updated_at, serialised],
        )
        .map_err(|_| storage_error())?;
        Ok(json!({ "preferences": next_value, "updated_at": updated_at }))
    }

    /// Checkpoint WAL so reclaimed disk space is returned to the filesystem.
    pub async fn checkpoint(&self) {
        let _guard = self.gate.lock().await;
        if !self.path.exists() {
            return;
        }
        if let Ok(conn) = self.open() {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
    }
}

fn set_restrictive_mode(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(TOKEN_FILE_MODE));
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn conversations_and_preferences_persist_across_reopens() {
        let dir = tempfile::tempdir().expect("tempdir");
        {
            let store = ClientStateStore::new(dir.path());
            let mut conv = Map::new();
            conv.insert("id".to_owned(), json!("conv-1"));
            conv.insert("title".to_owned(), json!("Bracket design"));
            conv.insert("updatedAt".to_owned(), json!("2026-12-16T10:00:00Z"));
            conv.insert(
                "messages".to_owned(),
                json!([{"id":"m1","role":"user","text":"hello"}]),
            );
            store
                .put_conversation("conv-1", conv)
                .await
                .expect("put conv");

            let mut prefs = Map::new();
            prefs.insert("theme".to_owned(), json!("dark"));
            prefs.insert("cadProviderId".to_owned(), json!("freecad"));
            prefs.insert("safetyDisclaimerVersion".to_owned(), json!("1.0"));
            store.put_preferences(prefs, true).await.expect("put prefs");
        }

        // Reopen on the same data_dir (simulating a fresh restart on a new port).
        let reopened = ClientStateStore::new(dir.path());
        let list = reopened.list_conversations().await.expect("list");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["title"], json!("Bracket design"));

        let prefs = reopened.get_preferences().await.expect("prefs");
        assert_eq!(prefs["preferences"]["theme"], json!("dark"));
        assert_eq!(prefs["preferences"]["cadProviderId"], json!("freecad"));
        assert_eq!(
            prefs["preferences"]["safetyDisclaimerVersion"],
            json!("1.0")
        );

        // Merge preserves untouched keys.
        let mut patch = Map::new();
        patch.insert("density".to_owned(), json!("compact"));
        let merged = reopened.put_preferences(patch, true).await.expect("merge");
        assert_eq!(merged["preferences"]["theme"], json!("dark"));
        assert_eq!(merged["preferences"]["density"], json!("compact"));

        assert!(reopened.delete_conversation("conv-1").await.expect("del"));
        assert!(
            reopened
                .list_conversations()
                .await
                .expect("empty")
                .is_empty()
        );
    }

    #[tokio::test]
    async fn preferences_reject_secret_like_keys_and_invalid_ids() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = ClientStateStore::new(dir.path());
        let mut bad = Map::new();
        bad.insert("openai_api_key".to_owned(), json!("sk-test"));
        let err = store.put_preferences(bad, true).await.unwrap_err();
        assert_eq!(err.status, 422);
        assert_eq!(err.code, "secret_field_refused");

        let err = store
            .put_conversation("../escape", Map::new())
            .await
            .unwrap_err();
        assert_eq!(err.status, 422);
        assert_eq!(err.code, "invalid_conversation_id");
    }
}
