//! Dawn CAD — bounded, rotating, scrubbed backend log.
//!
//! Behavioural parity with `ui/shell/backend-log.cjs`: the backend is a child
//! process whose stdout/stderr feed this rotating log (five files of at most
//! 1 MiB each). The bearer token and launch nonce are scrubbed before every
//! write, ANSI colour sequences are removed, and the renderer can only read a
//! bounded tail — never a path and never a write handle. A log that cannot be
//! written must never take the application down.

use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

pub const DEFAULT_MAX_BYTES: u64 = 1024 * 1024;
pub const DEFAULT_MAX_FILES: usize = 5;
pub const DEFAULT_NAME: &str = "backend.log";
pub const REDACTION: &str = "[redacted]";
pub const DEFAULT_RECENT_LINES: usize = 200;
pub const DIALOG_TAIL_LINES: usize = 20;
pub const DEFAULT_READ_BYTES: usize = 256 * 1024;
pub const MAX_TAIL_BYTES: usize = 1024 * 1024;
const TAIL_READ_WINDOW: u64 = 64 * 1024;

/// The read-only snapshot exposed to `getBackendLog()`.
///
/// Serialized as `{ text, bytes, truncated, maxBytes }` to match
/// `ui/shell/backend-log.cjs` and `ui/shell/preload.cjs`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendLogSnapshot {
    pub text: String,
    pub bytes: usize,
    pub truncated: bool,
    pub max_bytes: usize,
}

fn strip_ansi(input: &str) -> String {
    if !input.as_bytes().contains(&0x1b) {
        return input.to_string();
    }
    let bytes = input.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == 0x1b && index + 1 < bytes.len() && bytes[index + 1] == b'[' {
            // CSI: ESC [ parameter-bytes intermediate-bytes final-byte
            let mut cursor = index + 2;
            while cursor < bytes.len() && matches!(bytes[cursor], b'0'..=b'9' | b';' | b'?') {
                cursor += 1;
            }
            while cursor < bytes.len() && (0x20..=0x2f).contains(&bytes[cursor]) {
                cursor += 1;
            }
            if cursor < bytes.len() && (0x40..=0x7e).contains(&bytes[cursor]) {
                index = cursor + 1;
                continue;
            }
        }
        output.push(bytes[index]);
        index += 1;
    }
    // ESC sequences are ASCII; copying the remaining validated UTF-8 bytes is
    // safe because only whole ASCII escape sequences were removed.
    String::from_utf8_lossy(&output).into_owned()
}

fn find_ascii_case_insensitive(haystack: &str, needle: &str, from: usize) -> Option<usize> {
    let haystack_bytes = haystack.as_bytes();
    let needle_bytes = needle.as_bytes();
    if needle_bytes.is_empty() || from > haystack_bytes.len() {
        return None;
    }
    if needle_bytes.len() > haystack_bytes.len() - from {
        return None;
    }
    for start in from..=(haystack_bytes.len() - needle_bytes.len()) {
        let mut matched = true;
        for offset in 0..needle_bytes.len() {
            if haystack_bytes[start + offset].to_ascii_lowercase()
                != needle_bytes[offset].to_ascii_lowercase()
            {
                matched = false;
                break;
            }
        }
        if matched {
            return Some(start);
        }
    }
    None
}

fn skip_whitespace(text: &str, from: usize) -> usize {
    for (offset, ch) in text[from..].char_indices() {
        if !ch.is_whitespace() {
            return from + offset;
        }
    }
    text.len()
}

fn skip_non_whitespace(text: &str, from: usize) -> usize {
    for (offset, ch) in text[from..].char_indices() {
        if ch.is_whitespace() {
            return from + offset;
        }
    }
    text.len()
}

fn replace_env_assignment(input: &str, key: &str) -> String {
    let bytes = input.as_bytes();
    let mut result = String::with_capacity(input.len());
    let mut last = 0;
    let mut search = 0;
    while let Some(hit) = find_ascii_case_insensitive(input, key, search) {
        let after_key = hit + key.len();
        let equals_pos = skip_whitespace(input, after_key);
        if equals_pos < bytes.len() && (bytes[equals_pos] == b'=' || bytes[equals_pos] == b':') {
            let value_start = skip_whitespace(input, equals_pos + 1);
            let value_end = skip_non_whitespace(input, value_start);
            if value_end > value_start {
                result.push_str(&input[last..value_start]);
                result.push_str(REDACTION);
                last = value_end;
                search = value_end;
                continue;
            }
        }
        search = after_key;
    }
    result.push_str(&input[last..]);
    result
}

fn replace_authorization_bearer(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut result = String::with_capacity(input.len());
    let mut last = 0;
    let mut search = 0;
    while let Some(hit) = find_ascii_case_insensitive(input, "authorization", search) {
        let after_key = hit + "authorization".len();
        let colon_pos = skip_whitespace(input, after_key);
        if colon_pos < bytes.len() && bytes[colon_pos] == b':' {
            let bearer_start = skip_whitespace(input, colon_pos + 1);
            if let Some(bearer_hit) =
                find_ascii_case_insensitive(input, "bearer", bearer_start)
            {
                if bearer_hit == bearer_start {
                    let after_bearer = bearer_start + "bearer".len();
                    let value_start = skip_whitespace(input, after_bearer);
                    if value_start > after_bearer && value_start < bytes.len() {
                        let value_end = skip_non_whitespace(input, value_start);
                        if value_end > value_start {
                            result.push_str(&input[last..value_start]);
                            result.push_str(REDACTION);
                            last = value_end;
                            search = value_end;
                            continue;
                        }
                    }
                }
            }
        }
        search = after_key;
    }
    result.push_str(&input[last..]);
    result
}

/// Remove secrets and ANSI colour sequences from a chunk of backend output.
///
/// `secrets` holds literal values (the bearer token, the launch nonce) that
/// must never reach the log or a dialog. The generic expressions cover the
/// shapes a backend or a library could echo: an environment assignment and an
/// `Authorization` header.
pub fn scrub_secrets(text: &str, secrets: &[String]) -> String {
    let mut scrubbed = strip_ansi(text);
    let mut literals: Vec<&str> = secrets
        .iter()
        .map(String::as_str)
        .filter(|value| value.len() >= 8)
        .collect();
    literals.sort_by(|left, right| right.len().cmp(&left.len()).then_with(|| left.cmp(right)));
    literals.dedup();
    for secret in literals {
        scrubbed = scrubbed.replace(secret, REDACTION);
    }
    scrubbed = replace_env_assignment(&scrubbed, "DAWN_CAD_STUDIO_TOKEN");
    scrubbed = replace_env_assignment(&scrubbed, "DAWN_CAD_STUDIO_LAUNCH_NONCE");
    scrubbed = replace_authorization_bearer(&scrubbed);
    scrubbed
}

fn positive_integer(value: u64, fallback: u64, minimum: u64) -> u64 {
    if value < minimum {
        fallback
    } else {
        value
    }
}

fn split_lines(text: &str) -> Vec<String> {
    text.split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line).to_string())
        .collect()
}

struct LogState {
    recent: VecDeque<String>,
    recent_lines: usize,
    bytes: u64,
    failed: Option<String>,
}

/// A bounded, rotating text log shared safely between backend reader threads
/// and the Tauri IPC handler (`Arc<Mutex<...>>`).
///
/// Rotation keeps at most `max_files` files: `backend.log`,
/// `backend.log.1` … `backend.log.<max_files - 1>`.
#[derive(Clone)]
pub struct RotatingLog {
    dir: PathBuf,
    name: String,
    max_bytes: u64,
    max_files: usize,
    secrets: Vec<String>,
    state: Arc<Mutex<LogState>>,
}

impl RotatingLog {
    pub fn new(dir: impl Into<PathBuf>, secrets: Vec<String>) -> Self {
        Self::with_config(
            dir,
            DEFAULT_NAME,
            DEFAULT_MAX_BYTES,
            DEFAULT_MAX_FILES,
            secrets,
            DEFAULT_RECENT_LINES,
        )
    }

    pub fn with_config(
        dir: impl Into<PathBuf>,
        name: &str,
        max_bytes: u64,
        max_files: usize,
        secrets: Vec<String>,
        recent_lines: usize,
    ) -> Self {
        let raw_dir = dir.into();
        let dir = std::path::absolute(&raw_dir).unwrap_or(raw_dir);
        let max_bytes = positive_integer(max_bytes, DEFAULT_MAX_BYTES, 1024);
        let max_files = max_files.max(1);
        let recent_lines = recent_lines.max(1);

        let mut failed = None;
        if let Err(error) = create_private_dir(&dir) {
            failed = Some(error.to_string());
        }
        let log = Self {
            dir,
            name: name.to_string(),
            max_bytes,
            max_files,
            secrets: secrets
                .into_iter()
                .filter(|value| !value.is_empty())
                .collect(),
            state: Arc::new(Mutex::new(LogState {
                recent: VecDeque::new(),
                recent_lines,
                bytes: 0,
                failed,
            })),
        };
        let size = log.current_size();
        if let Ok(mut state) = log.state.lock() {
            state.bytes = size;
        }
        log
    }

    /// The absolute path of the file that is currently being written.
    pub fn file_path(&self) -> PathBuf {
        self.dir.join(&self.name)
    }

    /// The absolute paths of every file this log owns, newest first.
    pub fn file_paths(&self) -> Vec<PathBuf> {
        let base = self.file_path();
        let mut files = Vec::with_capacity(self.max_files);
        files.push(base.clone());
        for index in 1..self.max_files {
            files.push(PathBuf::from(format!(
                "{}.{}",
                base.to_string_lossy(),
                index
            )));
        }
        files
    }

    pub fn max_bytes(&self) -> u64 {
        self.max_bytes
    }

    pub fn max_files(&self) -> usize {
        self.max_files
    }

    pub fn secrets(&self) -> &[String] {
        &self.secrets
    }

    fn current_size(&self) -> u64 {
        fs::metadata(self.file_path())
            .map(|metadata| metadata.len())
            .unwrap_or(0)
    }

    /// Rotate the log so the current file starts empty again.
    fn rotate_locked(&self, state: &mut LogState) {
        let files = self.file_paths();
        if files.len() == 1 {
            let _ = fs::remove_file(&files[0]);
            state.bytes = 0;
            return;
        }
        if let Some(last) = files.last() {
            let _ = fs::remove_file(last);
        }
        for index in (1..files.len() - 1).rev() {
            rename_replace(&files[index], &files[index + 1]);
        }
        rename_replace(&files[0], &files[1]);
        state.bytes = 0;
    }

    /// Append a chunk of text after scrubbing it.
    pub fn write(&self, chunk: &str) {
        let text = scrub_secrets(chunk, &self.secrets);
        if text.is_empty() {
            return;
        }
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        remember(&mut state, &text);
        if state.failed.is_some() {
            return;
        }
        let bytes = text.as_bytes();
        let mut offset = 0;
        while offset < bytes.len() {
            if state.bytes >= self.max_bytes {
                self.rotate_locked(&mut state);
            }
            let room = (self.max_bytes - state.bytes) as usize;
            let end = bytes.len().min(offset + room);
            match append_bytes(&self.file_path(), &bytes[offset..end]) {
                Ok(()) => {
                    state.bytes += (end - offset) as u64;
                    offset = end;
                    if offset < bytes.len() {
                        self.rotate_locked(&mut state);
                    }
                }
                Err(error) => {
                    state.failed = Some(error.to_string());
                    break;
                }
            }
        }
    }

    /// The last `count` lines. Reads the current file so lines written by a
    /// previous run still appear in the startup-failure dialog; the in-memory
    /// ring buffer is the fallback when the file cannot be read.
    pub fn tail(&self, count: usize) -> Vec<String> {
        if count == 0 {
            return Vec::new();
        }
        let mut lines: Vec<String> = Vec::new();
        if let Ok(mut file) = File::open(self.file_path()) {
            if let Ok(size) = file.metadata().map(|metadata| metadata.len()) {
                let start = size.saturating_sub(TAIL_READ_WINDOW);
                if file.seek(SeekFrom::Start(start)).is_ok() {
                    let mut buffer = Vec::new();
                    if file.read_to_end(&mut buffer).is_ok() {
                        let text = String::from_utf8_lossy(&buffer);
                        lines = split_lines(&text);
                        if start > 0 && !lines.is_empty() {
                            lines.remove(0);
                        }
                        if lines.last().map(|line| line.is_empty()).unwrap_or(false) {
                            lines.pop();
                        }
                    }
                }
            }
        }
        if lines.is_empty() {
            if let Ok(state) = self.state.lock() {
                lines = state.recent.iter().cloned().collect();
            }
        }
        let start = lines.len().saturating_sub(count);
        lines[start..].to_vec()
    }

    /// A read-only snapshot for `getBackendLog()`. `text` is the last
    /// `max_bytes` bytes of the current file; `truncated` says the snapshot
    /// starts after the beginning. Nothing outside this object is exposed.
    pub fn read_tail(&self, max_bytes: usize) -> BackendLogSnapshot {
        let fallback_limit = DEFAULT_READ_BYTES;
        let parsed = positive_integer(max_bytes as u64, fallback_limit as u64, 1024) as usize;
        let limit = parsed.min(MAX_TAIL_BYTES);
        let file_path = self.file_path();
        let mut file = match File::open(&file_path) {
            Ok(file) => file,
            Err(_) => {
                return BackendLogSnapshot {
                    text: String::new(),
                    bytes: 0,
                    truncated: false,
                    max_bytes: limit,
                };
            }
        };
        let size = match file.metadata() {
            Ok(metadata) => metadata.len(),
            Err(_) => {
                return BackendLogSnapshot {
                    text: String::new(),
                    bytes: 0,
                    truncated: false,
                    max_bytes: limit,
                };
            }
        };
        let mut start = size.saturating_sub(limit as u64);
        let mut text = String::new();
        if size > start {
            if file.seek(SeekFrom::Start(start)).is_ok() {
                let mut buffer = Vec::with_capacity((size - start) as usize);
                if file.read_to_end(&mut buffer).is_ok() {
                    text = String::from_utf8_lossy(&buffer).into_owned();
                }
            }
        }
        if start > 0 {
            if let Some(newline) = text.find('\n') {
                text = text[newline + 1..].to_string();
            } else {
                start = size;
                text.clear();
            }
        }
        let bytes = text.len();
        BackendLogSnapshot {
            text,
            bytes,
            truncated: start > 0,
            max_bytes: limit,
        }
    }

    /// The files this log owns that exist on disk, newest first.
    pub fn existing_files(&self) -> Vec<PathBuf> {
        self.file_paths()
            .into_iter()
            .filter(|candidate| {
                fs::metadata(candidate)
                    .map(|metadata| metadata.is_file())
                    .unwrap_or(false)
            })
            .collect()
    }

    /// The most recent scrubbed lines, for startup failure reporting.
    pub fn recent_lines(&self, count: usize) -> Vec<String> {
        self.tail(count)
    }
}

fn remember(state: &mut LogState, text: &str) {
    let mut lines = split_lines(text);
    if lines.last().map(|line| line.is_empty()).unwrap_or(false) {
        lines.pop();
    }
    for line in lines {
        state.recent.push_back(line);
    }
    while state.recent.len() > state.recent_lines {
        state.recent.pop_front();
    }
}

fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true).mode(0o700);
        builder.create(dir)
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(dir)
    }
}

fn append_bytes(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let existed = path.exists();
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    if !existed {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
        }
    }
    file.write_all(bytes)
}

fn rename_replace(from: &Path, to: &Path) {
    #[cfg(windows)]
    {
        let _ = fs::remove_file(to);
    }
    let _ = fs::rename(from, to);
}

/// Build the plain-text body of the startup failure dialog.
pub fn format_startup_failure(
    reason: &str,
    log_path: Option<&str>,
    lines: &[String],
    tail_lines: usize,
    secrets: &[String],
) -> String {
    let mut parts: Vec<String> = Vec::new();
    let reason_text = scrub_secrets(reason.trim(), secrets);
    if reason_text.is_empty() {
        parts.push("Dawn CAD could not start.".to_string());
    } else {
        parts.push(reason_text);
    }
    if let Some(path) = log_path {
        if !path.is_empty() {
            parts.push(String::new());
            parts.push(format!("Log file: {path}"));
        }
    }
    let start = lines.len().saturating_sub(tail_lines);
    let shown = &lines[start..];
    if !shown.is_empty() {
        parts.push(String::new());
        parts.push(format!(
            "Last {} log line{}:",
            shown.len(),
            if shown.len() == 1 { "" } else { "s" }
        ));
        for line in shown {
            parts.push(scrub_secrets(line, secrets));
        }
    }
    parts.join("\n")
}

/// Report a startup failure on stderr with the scrubbed log tail. Never
/// panics; a headless machine without a dialog still gets the report.
pub fn report_startup_failure(
    logger: Option<&RotatingLog>,
    title: &str,
    reason: &str,
    tail_lines: usize,
) -> String {
    let log_path = logger.map(|log| log.file_path().to_string_lossy().into_owned());
    let lines = logger
        .map(|log| log.tail(tail_lines))
        .unwrap_or_default();
    let secrets: Vec<String> = logger.map(|log| log.secrets().to_vec()).unwrap_or_default();
    let body = format_startup_failure(
        reason,
        log_path.as_deref(),
        &lines,
        tail_lines,
        &secrets,
    );
    eprintln!("[dawn-cad-studio] {title}\n{body}");
    body
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_dir() -> PathBuf {
        let id = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "dawn-cad-backend-log-test-{}-{}-{}",
            std::process::id(),
            id,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir).expect("temp dir");
        dir
    }

    #[test]
    fn scrub_secrets_removes_literals_assignments_bearer_and_ansi() {
        let secret = "token-value-0123456789".to_string();
        let nonce = "nonce-value-0123456789".to_string();
        let input = format!(
            "token={secret}\nDAWN_CAD_STUDIO_TOKEN={secret}\nDAWN_CAD_STUDIO_LAUNCH_NONCE={nonce}\nAuthorization: Bearer {secret}\nplain {secret} and {nonce}\n\u{1b}[32;1mstats\u{1b}[0m\n"
        );
        let output = scrub_secrets(&input, &[secret.clone(), nonce.clone()]);
        assert!(!output.contains(&secret));
        assert!(!output.contains(&nonce));
        assert!(!output.contains("\u{1b}["));
        assert!(output.contains("stats"));
        assert!(output.matches(REDACTION).count() >= 5);
        // Case-insensitive header/environment forms are scrubbed too.
        let mixed = scrub_secrets(
            "authorization: bearer abcdef123456\nDAWN_CAD_STUDIO_TOKEN = supersecretvalue\n",
            &[],
        );
        assert!(!mixed.contains("abcdef123456"));
        assert!(!mixed.contains("supersecretvalue"));
    }

    #[test]
    fn rotating_log_rotates_at_limit_and_keeps_max_files() {
        let dir = temp_dir();
        let log = RotatingLog::with_config(&dir, DEFAULT_NAME, 1024, 3, Vec::new(), 200);
        for index in 0..12 {
            log.write(&format!(
                "line-{:02} {}\n",
                index,
                "x".repeat(400)
            ));
        }
        let files = log.existing_files();
        assert_eq!(files.len(), 3);
        for file in &files {
            let size = fs::metadata(file).unwrap().len();
            assert!(size <= 1024, "{:?} exceeds the limit: {size}", file);
        }
        let base = log.file_path();
        assert!(PathBuf::from(format!("{}.1", base.display())).exists());
        assert!(PathBuf::from(format!("{}.2", base.display())).exists());
        assert!(!PathBuf::from(format!("{}.3", base.display())).exists());
        let current = fs::read_to_string(&base).unwrap();
        assert!(current.contains("line-11"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&base).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rotating_log_scrubs_secrets_before_writing_and_in_tail() {
        let dir = temp_dir();
        let token = "TOKEN-abcdefghijklmnopqrstuvwxyz".to_string();
        let nonce = "NONCE-abcdefghijklmnopqrstuvwxyz".to_string();
        let log = RotatingLog::with_config(
            &dir,
            DEFAULT_NAME,
            4096,
            2,
            vec![token.clone(), nonce.clone()],
            200,
        );
        log.write(&format!("backend says {token} and {nonce}\n"));
        log.write(&format!("DAWN_CAD_STUDIO_TOKEN={token}\n"));
        log.write(&format!("Authorization: Bearer {token}\n"));
        log.write("\u{1b}[32;1mstats\u{1b}[0m\n");
        let contents = fs::read_to_string(log.file_path()).unwrap();
        assert!(!contents.contains(&token));
        assert!(!contents.contains(&nonce));
        assert!(!contents.contains("\u{1b}["));
        assert!(contents.contains("stats"));
        let tail = log.tail(10);
        assert!(!tail.iter().any(|line| line.contains(&token)));
        assert!(tail.iter().any(|line| line.contains(REDACTION)));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn read_tail_is_bounded_reports_truncation_and_serializes_camel_case() {
        let dir = temp_dir();
        let log = RotatingLog::new(&dir, Vec::new());
        log.write(&format!("{}\nnewest-marker\n", "a".repeat(4000)));
        let snapshot = log.read_tail(1024);
        assert!(snapshot.truncated);
        assert_eq!(snapshot.max_bytes, 1024);
        assert!(snapshot.bytes <= 1024);
        assert!(snapshot.text.contains("newest-marker"));
        assert!(!snapshot.text.contains("backend.log"));
        let json = serde_json::to_value(&snapshot).unwrap();
        let object = json.as_object().unwrap();
        let mut keys: Vec<&String> = object.keys().collect();
        keys.sort();
        assert_eq!(keys, vec!["bytes", "maxBytes", "text", "truncated"]);
        assert_eq!(object["maxBytes"], 1024);

        // Invalid bounds fall back to the 256 KiB default, capped at 1 MiB.
        assert_eq!(log.read_tail(10).max_bytes, DEFAULT_READ_BYTES);
        assert_eq!(log.read_tail(4 * 1024 * 1024).max_bytes, MAX_TAIL_BYTES);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn missing_log_reads_as_empty_snapshot_and_ring_buffer_retains_lines() {
        let dir = temp_dir();
        let log = RotatingLog::with_config(&dir, DEFAULT_NAME, 4096, 2, Vec::new(), 3);
        let snapshot = log.read_tail(4096);
        assert_eq!(
            snapshot,
            BackendLogSnapshot {
                text: String::new(),
                bytes: 0,
                truncated: false,
                max_bytes: 4096,
            }
        );
        for index in 0..5 {
            log.write(&format!("line-{index}\n"));
        }
        let recent: Vec<String> = log.recent_lines(3);
        assert_eq!(recent, vec!["line-2", "line-3", "line-4"]);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn format_startup_failure_names_log_and_hides_token() {
        let token = "TOKEN-abcdefghijklmnopqrstuvwxyz".to_string();
        let body = format_startup_failure(
            "The backend did not become ready.",
            Some("/home/user/.config/dawn-cad-studio/logs/backend.log"),
            &[
                "first".to_string(),
                format!("Authorization: Bearer {token}"),
                "last".to_string(),
            ],
            2,
            &[token.clone()],
        );
        assert!(body.contains("did not become ready"));
        assert!(body.contains("Log file: "));
        assert!(body.contains("last"));
        assert!(!body.contains(&token));
    }
}
