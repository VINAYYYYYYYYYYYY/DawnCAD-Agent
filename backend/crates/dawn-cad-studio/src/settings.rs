//! Studio settings and credential store.
//!
//! The store is `studio-settings.json` inside the Studio data directory:
//!
//! ```json
//! {
//!   "keys": {"openai": "sk-..."},
//!   "provider_options": {"bedrock": {"region": "eu-central-1"}}
//! }
//! ```
//!
//! The on-disk format, atomic replacement and `0o600` mode follow the Python
//! implementation; `keys` is the current member name and the legacy
//! `api_keys` member is still read, so an existing installation keeps its
//! keys. Unknown members — including old CLI provider entries — are ignored,
//! never fatal. Stored keys are overlaid on the environment at request time
//! and are never echoed in a response.
//!
//! Values use [`dawn_cad_json::JsonText`] code points rather than Rust strings:
//! Python's `json.loads` accepts an escaped lone surrogate (`"\ud800"`) in a
//! stored key, and `json.dumps(..., ensure_ascii=True)` writes it back
//! unchanged. A Rust `String` cannot hold it, so the store preserves the
//! exact code points and only converts to UTF-8 for the paths that can carry
//! one (a missing conversion means the source would raise `UnicodeEncodeError`
//! while sending a header, which the route reports as a sanitized 500).

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use dawn_cad_json::{CanonicalValue, JsonText, Limits};

use crate::boundary::TOKEN_FILE_MODE;
use crate::providers::registry::{self, OptionSpec, ProviderKind, ProviderSpec};
use crate::providers::remote::validate_option_value;
use crate::pytext;
use crate::settings_json::{SettingsDocument, SettingsProjection};

pub use crate::providers::registry::{PROVIDER_ENV_VARS, SUPPORTED_CREDENTIAL_PROVIDERS};

pub const STUDIO_SETTINGS_FILE_NAME: &str = "studio-settings.json";
pub const MAX_API_KEY_LENGTH: usize = 256;

/// Validated stored provider keys with Python code-point fidelity.
///
/// Every value has already passed [`validate_api_key_text`].
pub type StoredKeys = BTreeMap<&'static str, JsonText>;

/// Validated provider option values, keyed by provider and option name.
pub type StoredOptions = BTreeMap<&'static str, BTreeMap<&'static str, String>>;

/// One settings read: the keys and the provider options.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct StoredSettings {
    pub keys: StoredKeys,
    pub options: StoredOptions,
}

/// Parse limits for the reviewed fallback reader.
///
/// `json.loads` on a settings file has no byte, depth, string or collection
/// cap; only CPython's 4,300-digit integer conversion limit applies. The
/// reviewed parsers therefore run unbounded except for that integer limit.
const SETTINGS_PARSE_LIMITS: Limits = Limits {
    max_json_bytes: usize::MAX,
    max_string_length: usize::MAX,
    max_collection_items: usize::MAX,
    max_key_length: usize::MAX,
    max_json_depth: usize::MAX,
    max_integer_digits: 4_300,
};

/// A credential row for `GET /api/studio/settings`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CredentialStatus {
    pub provider: &'static str,
    pub env_var: &'static str,
    pub configured: bool,
    pub source: CredentialSource,
}

/// Where the active key comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CredentialSource {
    None,
    Environment,
    Stored,
}

impl CredentialSource {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Environment => "environment",
            Self::Stored => "stored",
        }
    }
}

/// Python `str.isspace()` for one code point.
fn cp_is_space(point: u32) -> bool {
    char::from_u32(point).is_some_and(pytext::is_space)
}

/// Validate one stored credential with Python code-point semantics.
///
/// The submitted value is never included in an error message.
///
/// # Errors
///
/// Returns the Python `ValueError` text for an over-long key, a control
/// character or embedded whitespace.
pub fn validate_api_key_text(value: &JsonText) -> Result<Option<JsonText>, String> {
    let points = value.code_points();
    let start = points
        .iter()
        .position(|point| !cp_is_space(*point))
        .unwrap_or(points.len());
    let end = points
        .iter()
        .rposition(|point| !cp_is_space(*point))
        .map_or(start, |index| index + 1);
    let trimmed = &points[start..end];
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_API_KEY_LENGTH {
        return Err("API key exceeds maximum length".to_owned());
    }
    if trimmed.iter().any(|point| *point < 32 || *point == 127) {
        return Err("API key contains unsupported control characters".to_owned());
    }
    if trimmed.iter().any(|point| cp_is_space(*point)) {
        return Err("API key must not contain whitespace".to_owned());
    }
    match JsonText::from_code_points(trimmed.to_vec()) {
        Ok(text) => Ok(Some(text)),
        Err(_) => Err("API key is not valid Unicode".to_owned()),
    }
}

/// Validate and normalise an API key submitted over HTTP; the empty string
/// clears it.
///
/// # Errors
///
/// Returns the Python `ValueError` text for an over-long key, a control
/// character or embedded whitespace.
pub fn validate_api_key(value: Option<&str>) -> Result<String, String> {
    let Some(value) = value else {
        return Ok(String::new());
    };
    let text = JsonText::new(value);
    match validate_api_key_text(&text)? {
        Some(cleaned) => cleaned
            .to_utf8()
            .map_err(|_| "API key cannot be encoded as UTF-8".to_owned()),
        None => Ok(String::new()),
    }
}

/// A stored-settings file whose bytes are not UTF-8.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SettingsDecodeError {
    message: String,
}

impl SettingsDecodeError {
    /// The CPython `UnicodeDecodeError` text (without the outer quotes).
    #[must_use]
    pub fn python_message(&self) -> &str {
        &self.message
    }
}

impl std::fmt::Display for SettingsDecodeError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for SettingsDecodeError {}

/// A stored-settings read that the source read would raise on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SettingsReadError {
    /// `Path.read_text(encoding="utf-8")` raised `UnicodeDecodeError`.
    Decode(SettingsDecodeError),
    /// `json.loads` raised `ValueError` from CPython's integer conversion
    /// limit; the text is the exact CPython message.
    IntegerLimit(String),
}

impl SettingsReadError {
    /// The Python error message (`str(error)`).
    #[must_use]
    pub fn python_message(&self) -> &str {
        match self {
            Self::Decode(error) => error.python_message(),
            Self::IntegerLimit(message) => message,
        }
    }

    /// The Python exception class name the source logs for this failure.
    #[must_use]
    pub fn python_exception_name(&self) -> &'static str {
        match self {
            Self::Decode(_) => "UnicodeDecodeError",
            Self::IntegerLimit(_) => "ValueError",
        }
    }
}

impl std::fmt::Display for SettingsReadError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.python_message())
    }
}

impl std::error::Error for SettingsReadError {}

fn utf8_error_message(raw: &[u8], error: std::str::Utf8Error) -> String {
    let start = error.valid_up_to();
    let lead = raw.get(start).copied().unwrap_or(0);
    match error.error_len() {
        None => {
            let tail = &raw[start..];
            if tail.len() <= 1 {
                format!(
                    "'utf-8' codec can't decode byte 0x{lead:02x} in position {start}: unexpected end of data"
                )
            } else {
                format!(
                    "'utf-8' codec can't decode bytes in position {start}-{}: unexpected end of data",
                    start + tail.len() - 1
                )
            }
        }
        Some(_) if (0xC2..=0xF4).contains(&lead) => format!(
            "'utf-8' codec can't decode byte 0x{lead:02x} in position {start}: invalid continuation byte"
        ),
        Some(_) => format!(
            "'utf-8' codec can't decode byte 0x{lead:02x} in position {start}: invalid start byte"
        ),
    }
}

/// The new or legacy key map of one serde document.
fn key_map_from_serde(
    value: &serde_json::Value,
) -> Option<&serde_json::Map<String, serde_json::Value>> {
    value
        .get("keys")
        .or_else(|| value.get("api_keys"))
        .and_then(serde_json::Value::as_object)
}

/// Extract validated keys and options from a `serde_json` document.
fn settings_from_serde(value: &serde_json::Value) -> StoredSettings {
    let mut settings = StoredSettings::default();
    if let Some(api_keys) = key_map_from_serde(value) {
        for provider in SUPPORTED_CREDENTIAL_PROVIDERS.iter().copied() {
            let Some(candidate) = api_keys.get(provider).and_then(serde_json::Value::as_str) else {
                continue;
            };
            if let Ok(Some(cleaned)) = validate_api_key_text(&JsonText::new(candidate)) {
                settings.keys.insert(provider, cleaned);
            }
        }
    }
    if let Some(options) = value
        .get("provider_options")
        .and_then(serde_json::Value::as_object)
    {
        for (provider, values) in options {
            let Some(spec) = registry::spec(provider) else {
                continue;
            };
            let Some(values) = values.as_object() else {
                continue;
            };
            for (name, value) in values {
                let (Some(option), Some(raw)) = (
                    registry::option_spec(spec, name),
                    value.as_str().map(pytext::trim),
                ) else {
                    continue;
                };
                if let Ok(Some(normalized)) = validate_option_value(spec, option, raw) {
                    settings
                        .options
                        .entry(spec.id)
                        .or_default()
                        .insert(option.name, normalized);
                }
            }
        }
    }
    settings
}

/// Extract validated settings from a codepoint-fidelity canonical document.
fn settings_from_canonical(value: &CanonicalValue) -> StoredSettings {
    let mut settings = StoredSettings::default();
    let CanonicalValue::Object(root) = value else {
        return settings;
    };
    let key_map = root
        .get(&JsonText::new("keys"))
        .or_else(|| root.get(&JsonText::new("api_keys")));
    if let Some(CanonicalValue::Object(api_keys)) = key_map {
        for provider in SUPPORTED_CREDENTIAL_PROVIDERS.iter().copied() {
            let Some(CanonicalValue::Text(candidate)) = api_keys.get(&JsonText::new(provider))
            else {
                continue;
            };
            if let Ok(Some(cleaned)) = validate_api_key_text(candidate) {
                settings.keys.insert(provider, cleaned);
            }
        }
    }
    if let Some(CanonicalValue::Object(options)) = root.get(&JsonText::new("provider_options")) {
        for (provider_key, values) in options {
            let Some(provider) = provider_key.to_utf8().ok() else {
                continue;
            };
            let Some(spec) = registry::spec(&provider) else {
                continue;
            };
            let CanonicalValue::Object(values) = values else {
                continue;
            };
            for (name, value) in values {
                let (Ok(name), CanonicalValue::Text(raw)) = (name.to_utf8(), value) else {
                    continue;
                };
                let (Some(option), Ok(raw)) = (registry::option_spec(spec, &name), raw.to_utf8())
                else {
                    continue;
                };
                if let Ok(Some(normalized)) = validate_option_value(spec, option, &raw) {
                    settings
                        .options
                        .entry(spec.id)
                        .or_default()
                        .insert(option.name, normalized);
                }
            }
        }
    }
    settings
}

/// Extract validated settings from a codepoint-fidelity projection.
fn settings_from_projection(projection: SettingsProjection) -> StoredSettings {
    let mut settings = StoredSettings::default();
    for (provider, candidate) in projection.keys {
        if let Some(candidate) = candidate {
            if let Ok(Some(cleaned)) = validate_api_key_text(&candidate) {
                settings.keys.insert(provider, cleaned);
            }
        }
    }
    for (provider, values) in projection.options {
        let Some(spec) = registry::spec(provider) else {
            continue;
        };
        for (name, candidate) in values {
            let Some(option) = registry::option_spec(spec, name) else {
                continue;
            };
            let Some(candidate) = candidate else {
                continue;
            };
            let Ok(text) = candidate.to_utf8() else {
                continue;
            };
            if let Ok(Some(normalized)) = validate_option_value(spec, option, &text) {
                settings
                    .options
                    .entry(spec.id)
                    .or_default()
                    .insert(option.name, normalized);
            }
        }
    }
    settings
}

/// The reviewed parsers as a safety net for documents the projection rejects.
fn parse_settings_reviewed_fallback(text: &str) -> StoredSettings {
    let Ok(normalised) = crate::json_input::normalise_python_values(text) else {
        return StoredSettings::default();
    };
    if let Ok(value) = serde_json::from_slice::<serde_json::Value>(&normalised) {
        return settings_from_serde(&value);
    }
    match dawn_cad_json::parse_strict(&normalised, &SETTINGS_PARSE_LIMITS) {
        Ok(value) => settings_from_canonical(&value),
        Err(_) => StoredSettings::default(),
    }
}

/// Parse a settings document with Python `json.loads` semantics.
///
/// # Errors
///
/// Returns the CPython `ValueError` text when the document contains an
/// integer literal the source cannot convert.
fn parse_settings_document(text: &str) -> Result<StoredSettings, String> {
    match crate::settings_json::parse_settings_document(text) {
        SettingsDocument::Parsed(projection) => Ok(settings_from_projection(projection)),
        SettingsDocument::IntegerLimit(message) => Err(message),
        SettingsDocument::Malformed => Ok(parse_settings_reviewed_fallback(text)),
    }
}

/// Read validated stored settings, surfacing the source's read failures.
///
/// Missing, unreadable and malformed-JSON files are empty settings, exactly
/// as in the Python source; only the failures the source does not catch — a
/// UTF-8 decoding error and the integer conversion limit — are reported.
///
/// # Errors
///
/// Returns [`SettingsReadError::Decode`] when the file is not valid UTF-8 and
/// [`SettingsReadError::IntegerLimit`] when it holds an integer literal past
/// CPython's 4,300-digit conversion limit.
pub fn read_stored_settings_checked(
    data_dir: Option<&Path>,
) -> Result<StoredSettings, SettingsReadError> {
    let Some(data_dir) = data_dir else {
        return Ok(StoredSettings::default());
    };
    let path = data_dir.join(STUDIO_SETTINGS_FILE_NAME);
    // The source `Path.read_text` has no size cap: a valid stored key must
    // survive legal trailing JSON whitespace beyond any arbitrary threshold.
    let Ok(metadata) = fs::metadata(&path) else {
        return Ok(StoredSettings::default());
    };
    if !metadata.is_file() {
        return Ok(StoredSettings::default());
    }
    let Ok(raw) = fs::read(&path) else {
        return Ok(StoredSettings::default());
    };
    let text = match std::str::from_utf8(&raw) {
        Ok(text) => text,
        Err(error) => {
            return Err(SettingsReadError::Decode(SettingsDecodeError {
                message: utf8_error_message(&raw, error),
            }));
        }
    };
    parse_settings_document(text).map_err(SettingsReadError::IntegerLimit)
}

/// Read validated stored settings; failures are empty settings for callers
/// that cannot surface them.
#[must_use]
pub fn read_stored_settings(data_dir: Option<&Path>) -> StoredSettings {
    read_stored_settings_checked(data_dir).unwrap_or_default()
}

/// Read only the validated stored keys.
///
/// # Errors
///
/// Returns the read failure [`read_stored_settings_checked`] reports.
pub fn read_stored_keys_checked(data_dir: Option<&Path>) -> Result<StoredKeys, SettingsReadError> {
    read_stored_settings_checked(data_dir).map(|settings| settings.keys)
}

/// Read only the validated stored keys, treating a read failure as empty.
#[must_use]
pub fn read_stored_keys(data_dir: Option<&Path>) -> StoredKeys {
    read_stored_keys_checked(data_dir).unwrap_or_default()
}

/// Validate one submitted provider option and return its normalised value.
///
/// # Errors
///
/// Returns a message that names the provider and the option, never the value.
pub fn validate_provider_option(
    spec: &ProviderSpec,
    option: &OptionSpec,
    value: &str,
) -> Result<Option<String>, String> {
    crate::providers::remote::validate_option_value(spec, option, value)
}

/// What one settings write says about the stored key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyUpdate<'a> {
    /// The request did not name a key: keep the stored one.
    Absent,
    /// The request cleared the key.
    Clear,
    /// The request stored this key.
    Set(&'a str),
}

/// Store or clear one provider's key and options and return the resulting
/// settings.
///
/// [`KeyUpdate::Absent`] keeps the stored key, so saving only an option
/// cannot silently forget it. An option whose value is `None` (or an empty
/// string) is cleared. A provider without options rejects an `options` entry
/// instead of ignoring it.
///
/// # Errors
///
/// Returns the sanitized validation error for an unsupported provider or
/// option, an invalid key or option value, or the I/O error from the atomic
/// writer.
pub fn write_provider_settings(
    data_dir: &Path,
    provider: &str,
    key: KeyUpdate<'_>,
    options: Option<&BTreeMap<String, Option<String>>>,
) -> Result<StoredSettings, WriteKeyError> {
    let Some(spec) = registry::spec(provider) else {
        return Err(unsupported_provider(provider));
    };
    if spec.kind == ProviderKind::Builtin {
        return Err(WriteKeyError::Validation(format!(
            "provider '{provider}' has no API key or option settings"
        )));
    }
    let cleaned = match key {
        KeyUpdate::Absent => None,
        KeyUpdate::Clear => Some(String::new()),
        KeyUpdate::Set(value) => {
            Some(validate_api_key(Some(value)).map_err(WriteKeyError::Validation)?)
        }
    };
    if spec.kind == ProviderKind::Local && cleaned.as_deref().is_some_and(|value| !value.is_empty())
    {
        return Err(WriteKeyError::Validation(format!(
            "provider '{provider}' does not use an API key"
        )));
    }
    let mut current = read_stored_settings_checked(Some(data_dir))
        .map_err(|error| WriteKeyError::Validation(error.python_message().to_owned()))?;
    if spec.kind == ProviderKind::ApiKey {
        if let Some(cleaned) = cleaned {
            if cleaned.is_empty() {
                current.keys.remove(spec.id);
            } else {
                current.keys.insert(spec.id, JsonText::new(&cleaned));
            }
        }
    }
    if let Some(options) = options {
        for (name, value) in options {
            let Some(option) = registry::option_spec(spec, name) else {
                return Err(WriteKeyError::Validation(format!(
                    "provider '{provider}' has no option '{name}'"
                )));
            };
            let normalized = match value {
                Some(raw) => validate_provider_option(spec, option, raw)
                    .map_err(WriteKeyError::Validation)?,
                None => None,
            };
            match normalized {
                Some(value) => {
                    current
                        .options
                        .entry(spec.id)
                        .or_default()
                        .insert(option.name, value);
                }
                None => {
                    if let Some(values) = current.options.get_mut(spec.id) {
                        values.remove(option.name);
                        if values.is_empty() {
                            current.options.remove(spec.id);
                        }
                    }
                }
            }
        }
    }
    let text = render_settings(&current.keys, &current.options);
    atomic_write_text(
        &data_dir.join(STUDIO_SETTINGS_FILE_NAME),
        &text,
        TOKEN_FILE_MODE,
    )
    .map_err(WriteKeyError::Io)?;
    Ok(current)
}

/// Read stored settings using the configured credential store policy.
///
/// In [`CredentialStoreMode::Auto`] or [`CredentialStoreMode::Keychain`], when
/// `vault` is available:
/// * keys are read from `vault`, overlaid with any legacy keys still present in
///   `studio-settings.json`;
/// * legacy plaintext keys found on disk are migrated into `vault` and scrubbed
///   from `studio-settings.json` (preserving `provider_options`).
///
/// # Errors
///
/// Propagates file decoding errors from [`read_stored_settings_checked`].
pub fn read_stored_settings_with_vault(
    data_dir: Option<&Path>,
    mode: crate::keychain::CredentialStoreMode,
    vault: Option<&dyn crate::keychain::CredentialVault>,
) -> Result<(StoredSettings, crate::keychain::ActiveCredentialBackend), SettingsReadError> {
    let mut file_settings = read_stored_settings_checked(data_dir)?;
    let (Some(data_dir), Some(vault)) = (data_dir, vault) else {
        return Ok((
            file_settings,
            crate::keychain::ActiveCredentialBackend::File,
        ));
    };
    if mode == crate::keychain::CredentialStoreMode::File || !vault.is_available() {
        return Ok((
            file_settings,
            crate::keychain::ActiveCredentialBackend::File,
        ));
    }
    let scope = crate::keychain::scope_for_data_dir(data_dir);
    let Ok(mut vault_keys) = crate::keychain::read_all_from_vault(vault, &scope) else {
        return Ok((
            file_settings,
            crate::keychain::ActiveCredentialBackend::File,
        ));
    };
    let mut migrated_any = false;
    let mut all_migrated = true;
    for (provider, value) in &file_settings.keys {
        if let Ok(utf8) = value.to_utf8() {
            if !vault_keys.contains_key(provider) {
                if vault.set(&scope, provider, &utf8).is_ok() {
                    vault_keys.insert(*provider, value.clone());
                    migrated_any = true;
                } else {
                    all_migrated = false;
                }
            } else {
                migrated_any = true;
            }
        } else {
            all_migrated = false;
        }
    }
    if migrated_any && all_migrated && !file_settings.keys.is_empty() {
        // Scrub migrated plaintext keys from disk while preserving options.
        let empty_keys = StoredKeys::new();
        let text = render_settings(&empty_keys, &file_settings.options);
        let _ = atomic_write_text(
            &data_dir.join(STUDIO_SETTINGS_FILE_NAME),
            &text,
            TOKEN_FILE_MODE,
        );
    }
    file_settings.keys = vault_keys;
    Ok((file_settings, vault.backend()))
}

/// Write provider settings using the configured credential store policy.
///
/// In `Auto` / `Keychain` mode when `vault` is available, API keys are written
/// exclusively to the OS keychain and never persisted in `studio-settings.json`,
/// while non-secret `provider_options` remain in `studio-settings.json`.
///
/// # Errors
///
/// Returns validation errors or I/O failures (including vault unavailability
/// when `CredentialStoreMode::Keychain` is explicitly required).
pub fn write_provider_settings_with_vault(
    data_dir: &Path,
    provider: &str,
    key: KeyUpdate<'_>,
    options: Option<&BTreeMap<String, Option<String>>>,
    mode: crate::keychain::CredentialStoreMode,
    vault: Option<&dyn crate::keychain::CredentialVault>,
) -> Result<(StoredSettings, crate::keychain::ActiveCredentialBackend), WriteKeyError> {
    if mode == crate::keychain::CredentialStoreMode::File {
        let written = write_provider_settings(data_dir, provider, key, options)?;
        return Ok((written, crate::keychain::ActiveCredentialBackend::File));
    }
    let vault_ready = vault.filter(|v| v.is_available());
    let Some(vault) = vault_ready else {
        if mode == crate::keychain::CredentialStoreMode::Keychain {
            return Err(WriteKeyError::Io(io::Error::new(
                io::ErrorKind::Unsupported,
                "the OS credential keychain is unavailable",
            )));
        }
        let written = write_provider_settings(data_dir, provider, key, options)?;
        return Ok((written, crate::keychain::ActiveCredentialBackend::File));
    };

    let Some(spec) = registry::spec(provider) else {
        return Err(unsupported_provider(provider));
    };
    if spec.kind == ProviderKind::Builtin {
        return Err(WriteKeyError::Validation(format!(
            "provider '{provider}' has no API key or option settings"
        )));
    }
    let cleaned = match key {
        KeyUpdate::Absent => None,
        KeyUpdate::Clear => Some(String::new()),
        KeyUpdate::Set(value) => {
            Some(validate_api_key(Some(value)).map_err(WriteKeyError::Validation)?)
        }
    };
    if spec.kind == ProviderKind::Local && cleaned.as_deref().is_some_and(|value| !value.is_empty())
    {
        return Err(WriteKeyError::Validation(format!(
            "provider '{provider}' does not use an API key"
        )));
    }
    let (mut current, backend) = read_stored_settings_with_vault(Some(data_dir), mode, Some(vault))
        .map_err(|error| WriteKeyError::Validation(error.python_message().to_owned()))?;
    let scope = crate::keychain::scope_for_data_dir(data_dir);

    if spec.kind == ProviderKind::ApiKey {
        if let Some(cleaned) = cleaned {
            if cleaned.is_empty() {
                vault
                    .delete(&scope, spec.id)
                    .map_err(|err| WriteKeyError::Io(io::Error::other(err.to_string())))?;
                current.keys.remove(spec.id);
            } else {
                vault
                    .set(&scope, spec.id, &cleaned)
                    .map_err(|err| WriteKeyError::Io(io::Error::other(err.to_string())))?;
                current.keys.insert(spec.id, JsonText::new(&cleaned));
            }
        }
    }
    if let Some(options) = options {
        for (name, value) in options {
            let Some(option) = registry::option_spec(spec, name) else {
                return Err(WriteKeyError::Validation(format!(
                    "provider '{provider}' has no option '{name}'"
                )));
            };
            let normalized = match value {
                Some(raw) => validate_provider_option(spec, option, raw)
                    .map_err(WriteKeyError::Validation)?,
                None => None,
            };
            match normalized {
                Some(value) => {
                    current
                        .options
                        .entry(spec.id)
                        .or_default()
                        .insert(option.name, value);
                }
                None => {
                    if let Some(values) = current.options.get_mut(spec.id) {
                        values.remove(option.name);
                        if values.is_empty() {
                            current.options.remove(spec.id);
                        }
                    }
                }
            }
        }
    }
    // Keep only non-secret provider_options in studio-settings.json; keys stay in OS keychain.
    let empty_keys = StoredKeys::new();
    let text = render_settings(&empty_keys, &current.options);
    atomic_write_text(
        &data_dir.join(STUDIO_SETTINGS_FILE_NAME),
        &text,
        TOKEN_FILE_MODE,
    )
    .map_err(WriteKeyError::Io)?;
    Ok((current, backend))
}

fn unsupported_provider(provider: &str) -> WriteKeyError {
    WriteKeyError::Validation(format!(
        "unsupported provider for API key settings: '{provider}'"
    ))
}

/// Store or clear one provider key while leaving the options untouched.
///
/// # Errors
///
/// Returns the validation or I/O error of [`write_provider_settings`].
pub fn write_stored_key(
    data_dir: &Path,
    provider: &str,
    api_key: Option<&str>,
) -> Result<StoredKeys, WriteKeyError> {
    let key = match api_key {
        Some(value) => KeyUpdate::Set(value),
        None => KeyUpdate::Clear,
    };
    write_provider_settings(data_dir, provider, key, None).map(|settings| settings.keys)
}

/// Why a settings write failed.
#[derive(Debug)]
pub enum WriteKeyError {
    Validation(String),
    Io(io::Error),
}

impl std::fmt::Display for WriteKeyError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Validation(message) => formatter.write_str(message),
            Self::Io(error) => write!(formatter, "{error}"),
        }
    }
}

impl std::error::Error for WriteKeyError {}

/// Render the settings document with `json.dumps(indent=2, sort_keys=True)`.
fn render_settings(keys: &StoredKeys, options: &StoredOptions) -> String {
    let mut out = String::from("{\n  \"keys\": ");
    render_keys(keys, &mut out);
    out.push_str(",\n  \"provider_options\": ");
    render_options(options, &mut out);
    out.push_str("\n}\n");
    out
}

fn render_keys(keys: &StoredKeys, out: &mut String) {
    let present: Vec<&'static str> = SUPPORTED_CREDENTIAL_PROVIDERS
        .iter()
        .filter(|provider| keys.contains_key(**provider))
        .copied()
        .collect();
    if present.is_empty() {
        out.push_str("{}");
        return;
    }
    out.push_str("{\n");
    for provider in &present {
        let Some(value) = keys.get(*provider) else {
            continue;
        };
        out.push_str("    \"");
        out.push_str(provider);
        out.push_str("\": ");
        encode_code_points(value.code_points(), out);
        out.push_str(",\n");
    }
    out.pop();
    out.pop();
    out.push_str("\n  }");
}

fn render_options(options: &StoredOptions, out: &mut String) {
    if options.is_empty() {
        out.push_str("{}");
        return;
    }
    out.push_str("{\n");
    let providers: Vec<&'static str> = options.keys().copied().collect();
    for (index, provider) in providers.iter().enumerate() {
        let Some(values) = options.get(*provider) else {
            continue;
        };
        out.push_str("    \"");
        out.push_str(provider);
        out.push_str("\": {\n");
        let names: Vec<&'static str> = values.keys().copied().collect();
        for (option_index, name) in names.iter().enumerate() {
            let Some(value) = values.get(*name) else {
                continue;
            };
            out.push_str("      \"");
            out.push_str(name);
            out.push_str("\": ");
            encode_str(value, out);
            if option_index + 1 < names.len() {
                out.push(',');
            }
            out.push('\n');
        }
        out.push_str("    }");
        if index + 1 < providers.len() {
            out.push(',');
        }
        out.push('\n');
    }
    out.push_str("  }");
}

/// CPython `json.dumps(..., ensure_ascii=True)` string escaping for a Rust
/// string.
fn encode_str(value: &str, out: &mut String) {
    let points: Vec<u32> = value.chars().map(u32::from).collect();
    encode_code_points(&points, out);
}

/// CPython `json.dumps(..., ensure_ascii=True)` string escaping for code
/// points, including lone surrogates.
fn encode_code_points(points: &[u32], out: &mut String) {
    out.push('"');
    for point in points {
        match *point {
            0x22 => out.push_str("\\\""),
            0x5C => out.push_str("\\\\"),
            0x08 => out.push_str("\\b"),
            0x09 => out.push_str("\\t"),
            0x0A => out.push_str("\\n"),
            0x0C => out.push_str("\\f"),
            0x0D => out.push_str("\\r"),
            0x20..=0x7E => {
                out.push(char::from_u32(*point).unwrap_or('\u{fffd}'));
            }
            0x00..=0xFFFF => {
                out.push_str(&format!("\\u{point:04x}"));
            }
            _ => {
                let value = point - 0x1_0000;
                let high = 0xD800 + (value >> 10);
                let low = 0xDC00 + (value & 0x3FF);
                out.push_str(&format!("\\u{high:04x}\\u{low:04x}"));
            }
        }
    }
    out.push('"');
}

/// Merge stored keys over the base environment.
///
/// A stored value that contains a lone surrogate cannot be represented in a
/// Rust `String`; it is omitted here, and callers that report configured
/// state or dispatch a provider use the [`StoredKeys`] map directly so the
/// source semantics are preserved.
#[must_use]
pub fn effective_environ(
    base: &BTreeMap<String, String>,
    stored: &StoredKeys,
) -> BTreeMap<String, String> {
    let mut merged = base.clone();
    for (provider, env_name) in PROVIDER_ENV_VARS.iter() {
        if let Some(key) = stored.get(provider) {
            if let Ok(text) = key.to_utf8() {
                if !text.is_empty() {
                    merged.insert((*env_name).to_owned(), text);
                }
            }
        }
    }
    merged
}

/// Whether one provider has a non-empty stored key.
#[must_use]
pub fn stored_key_configured(stored: &StoredKeys, provider: &str) -> bool {
    stored
        .get(provider)
        .is_some_and(|value| !value.code_points().is_empty())
}

/// Return non-secret credential status rows in provider order.
///
/// There is one row per API-key provider. The row reports where the key comes
/// from; local providers never appear because they have no key.
#[must_use]
pub fn describe_provider_credentials(
    base: &BTreeMap<String, String>,
    stored: &StoredKeys,
) -> Vec<CredentialStatus> {
    let mut rows = Vec::with_capacity(SUPPORTED_CREDENTIAL_PROVIDERS.len());
    for provider in SUPPORTED_CREDENTIAL_PROVIDERS.iter().copied() {
        let env_var = PROVIDER_ENV_VARS
            .iter()
            .find(|(candidate, _)| *candidate == provider)
            .map(|(_, env_var)| *env_var)
            .unwrap_or("");
        let stored_key = stored.get(provider);
        let env_key = base
            .get(env_var)
            .map(|value| pytext::trim(value))
            .unwrap_or("");
        let (configured, source) =
            if stored_key.is_some_and(|value| !value.code_points().is_empty()) {
                (true, CredentialSource::Stored)
            } else if !env_key.is_empty() {
                (true, CredentialSource::Environment)
            } else {
                (false, CredentialSource::None)
            };
        rows.push(CredentialStatus {
            provider,
            env_var,
            configured,
            source,
        });
    }
    rows
}

/// Write text through a temporary file in the destination directory and an
/// atomic replacement, tightening the mode on POSIX.
///
/// # Errors
///
/// Returns the underlying I/O error and removes the temporary file on
/// failure.
pub fn atomic_write_text(path: &Path, content: &str, mode: u32) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut temporary =
        tempfile::NamedTempFile::new_in(path.parent().unwrap_or_else(|| Path::new(".")))?;
    #[cfg(windows)]
    {
        // Restrict the temporary file *before* the secret is written into it,
        // so it is never readable through the directory's inherited entries.
        // The replacement keeps the DACL, so the destination inherits it.
        dawn_cad_process::restrict_file_to_current_user(temporary.path())?;
    }
    temporary.write_all(content.as_bytes())?;
    temporary.flush()?;
    temporary.as_file().sync_all()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(mode));
    }
    temporary.persist(path).map_err(|error| error.error)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode));
    }
    Ok(())
}

/// The directory name the settings fallback carries under the per-user base.
const SETTINGS_DIRECTORY_NAME: &str = "dawn-cad-studio";

/// Return the per-user directory used by the POST settings route when the
/// server has no configured directory.
///
/// # Errors
///
/// Returns a message naming what is missing when no per-user base directory
/// can be resolved.
pub fn fallback_settings_dir() -> Result<PathBuf, String> {
    Ok(per_user_settings_base()?.join(SETTINGS_DIRECTORY_NAME))
}

/// Resolve the absolute per-user base directory for the settings fallback.
fn per_user_settings_base() -> Result<PathBuf, String> {
    #[cfg(windows)]
    const CANDIDATES: &[(&str, &str)] = &[("LOCALAPPDATA", ""), ("USERPROFILE", "AppData\\Local")];
    #[cfg(not(windows))]
    const CANDIDATES: &[(&str, &str)] = &[("XDG_STATE_HOME", ""), ("HOME", ".local/state")];
    for (name, suffix) in CANDIDATES {
        if let Some(base) = per_user_directory(name, suffix) {
            return Ok(base);
        }
    }
    Err(format!(
        "no per-user settings directory is configured; set {} or pass --data-dir",
        CANDIDATES
            .iter()
            .map(|(name, _)| *name)
            .collect::<Vec<_>>()
            .join(" or ")
    ))
}

/// Read one per-user base directory from the process environment.
fn per_user_directory(name: &str, suffix: &str) -> Option<PathBuf> {
    let raw = std::env::var_os(name)?;
    if raw.is_empty() {
        return None;
    }
    let mut base = PathBuf::from(raw);
    if !suffix.is_empty() {
        base = base.join(suffix);
    }
    (base.is_absolute() && base.parent().is_some()).then_some(base)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    fn utf8(keys: &StoredKeys, provider: &str) -> Option<String> {
        keys.get(provider).and_then(|value| value.to_utf8().ok())
    }

    #[test]
    fn key_validation_matches_python_messages() {
        assert_eq!(validate_api_key(None).unwrap(), "");
        assert_eq!(validate_api_key(Some("  ")).unwrap(), "");
        assert_eq!(validate_api_key(Some("  sk-x  ")).unwrap(), "sk-x");
        assert_eq!(
            validate_api_key(Some("has space")).unwrap_err(),
            "API key must not contain whitespace"
        );
        assert_eq!(
            validate_api_key(Some(&"x".repeat(257))).unwrap_err(),
            "API key exceeds maximum length"
        );
    }

    #[test]
    fn settings_file_round_trips_the_current_format() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(STUDIO_SETTINGS_FILE_NAME);
        write_stored_key(directory.path(), "openai", Some("sk-x")).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert_eq!(
            text,
            "{\n  \"keys\": {\n    \"openai\": \"sk-x\"\n  },\n  \"provider_options\": {}\n}\n"
        );
        #[cfg(unix)]
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            utf8(&read_stored_keys(Some(directory.path())), "openai").as_deref(),
            Some("sk-x")
        );
        write_stored_key(directory.path(), "openai", None).unwrap();
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "{\n  \"keys\": {},\n  \"provider_options\": {}\n}\n"
        );
    }

    #[test]
    fn options_round_trip_and_are_sorted() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(STUDIO_SETTINGS_FILE_NAME);
        let mut options = BTreeMap::new();
        options.insert("region".to_owned(), Some("eu-central-1".to_owned()));
        write_provider_settings(
            directory.path(),
            "bedrock",
            KeyUpdate::Set("bedrock-key"),
            Some(&options),
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "{\n  \"keys\": {\n    \"bedrock\": \"bedrock-key\"\n  },\n  \"provider_options\": {\n    \"bedrock\": {\n      \"region\": \"eu-central-1\"\n    }\n  }\n}\n"
        );
        let settings = read_stored_settings(Some(directory.path()));
        assert_eq!(
            settings.options["bedrock"]["region"],
            "eu-central-1".to_owned()
        );

        let mut clear = BTreeMap::new();
        clear.insert("region".to_owned(), None);
        write_provider_settings(directory.path(), "bedrock", KeyUpdate::Absent, Some(&clear))
            .unwrap();
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "{\n  \"keys\": {\n    \"bedrock\": \"bedrock-key\"\n  },\n  \"provider_options\": {}\n}\n"
        );
    }

    #[test]
    fn the_legacy_api_keys_member_keeps_working_and_unknown_entries_are_ignored() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(STUDIO_SETTINGS_FILE_NAME);
        fs::write(
            &path,
            r#"{"api_keys":{"openai":"sk-old","openrouter":"sk-or","codex_cli":"leftover"}}"#,
        )
        .unwrap();
        let keys = read_stored_keys(Some(directory.path()));
        assert_eq!(utf8(&keys, "openai").as_deref(), Some("sk-old"));
        assert_eq!(utf8(&keys, "openrouter").as_deref(), Some("sk-or"));
        assert!(!keys.contains_key("codex_cli"));
        // The next write migrates the document to the current `keys` member
        // and drops the unknown CLI entry instead of failing.
        write_stored_key(directory.path(), "openai", Some("sk-new")).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert_eq!(
            text,
            "{\n  \"keys\": {\n    \"openai\": \"sk-new\",\n    \"openrouter\": \"sk-or\"\n  },\n  \"provider_options\": {}\n}\n"
        );
    }

    #[test]
    fn the_settings_fallback_is_a_per_user_directory() {
        let fallback = fallback_settings_dir().expect("a per-user base is configured");
        assert!(fallback.is_absolute(), "{fallback:?}");
        assert!(fallback.ends_with("dawn-cad-studio"), "{fallback:?}");
        assert_ne!(fallback, std::env::temp_dir().join("dawn-cad-studio"));
        assert!(
            !fallback.starts_with(std::env::temp_dir()),
            "{fallback:?} must not live under the shared temporary directory"
        );
    }

    #[test]
    fn decode_error_messages_match_cpython() {
        let cases: [(&[u8], &str); 5] = [
            (
                b"\xff",
                "'utf-8' codec can't decode byte 0xff in position 0: invalid start byte",
            ),
            (
                b"\xe2\x28",
                "'utf-8' codec can't decode byte 0xe2 in position 0: invalid continuation byte",
            ),
            (
                b"a\xe2",
                "'utf-8' codec can't decode byte 0xe2 in position 1: unexpected end of data",
            ),
            (
                b"\xf0\x9f",
                "'utf-8' codec can't decode bytes in position 0-1: unexpected end of data",
            ),
            (
                b"\xf5\x80\x80\x80",
                "'utf-8' codec can't decode byte 0xf5 in position 0: invalid start byte",
            ),
        ];
        for (raw, expected) in cases {
            let error = std::str::from_utf8(raw).unwrap_err();
            assert_eq!(utf8_error_message(raw, error), expected);
        }
    }

    #[test]
    fn non_finite_unrelated_values_do_not_discard_valid_keys() {
        let directory = tempfile::tempdir().unwrap();
        fs::write(
            directory.path().join(STUDIO_SETTINGS_FILE_NAME),
            r#"{"keys":{"openai":"sk-x","other":NaN}}"#,
        )
        .unwrap();
        let keys = read_stored_keys(Some(directory.path()));
        assert_eq!(utf8(&keys, "openai").as_deref(), Some("sk-x"));
    }

    #[test]
    fn escaped_lone_surrogates_are_preserved_byte_for_byte() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(STUDIO_SETTINGS_FILE_NAME);
        fs::write(
            &path,
            br#"{"keys":{"openai":"sk-\ud800","openrouter":"sk-or"}}"#,
        )
        .unwrap();
        let keys = read_stored_keys(Some(directory.path()));
        let openai = keys.get("openai").expect("the surrogate key is stored");
        assert!(openai.has_surrogates());
        assert_eq!(openai.code_points(), &[0x73, 0x6B, 0x2D, 0xD800]);
        assert_eq!(utf8(&keys, "openrouter").as_deref(), Some("sk-or"));
        write_stored_key(directory.path(), "openrouter", Some("sk-new")).unwrap();
        assert_eq!(
            fs::read(&path).unwrap(),
            b"{\n  \"keys\": {\n    \"openai\": \"sk-\\ud800\",\n    \"openrouter\": \"sk-new\"\n  },\n  \"provider_options\": {}\n}\n"
        );
    }

    #[test]
    fn escaped_surrogate_in_a_key_breaks_utf8_conversion_only() {
        let points: Vec<u32> = vec![0xD800];
        let text = JsonText::from_code_points(points).unwrap();
        assert!(text.to_utf8().is_err());
        let cleaned = validate_api_key_text(&text).unwrap().expect("non-empty");
        assert_eq!(cleaned.code_points(), &[0xD800]);
    }

    #[test]
    fn escapes_non_ascii_like_cpython() {
        let directory = tempfile::tempdir().unwrap();
        write_stored_key(directory.path(), "openai", Some("clé")).unwrap();
        let text = fs::read_to_string(directory.path().join(STUDIO_SETTINGS_FILE_NAME)).unwrap();
        assert!(text.contains("cl\\u00e9"));
    }

    #[test]
    fn duplicate_and_non_object_documents_match_python() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(STUDIO_SETTINGS_FILE_NAME);
        fs::write(&path, r#"{"keys":{"openai":"first","openai":"second"}}"#).unwrap();
        assert_eq!(
            utf8(&read_stored_keys(Some(directory.path())), "openai").as_deref(),
            Some("second")
        );
        fs::write(&path, r#"[{"keys":{"openai":"x"}}]"#).unwrap();
        assert!(read_stored_keys(Some(directory.path())).is_empty());
        fs::write(&path, r#"{"keys":[]}"#).unwrap();
        assert!(read_stored_keys(Some(directory.path())).is_empty());
    }

    #[test]
    fn duplicate_and_surrogate_settings_survive_and_rewrite_like_python() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(STUDIO_SETTINGS_FILE_NAME);
        fs::write(
            &path,
            br#"{"keys":{},"keys":{"openai":"first","openai":"synthetic-review-key","openrouter":"sk-\ud800"},"unused":"\ud800"}"#,
        )
        .unwrap();
        let keys = read_stored_keys(Some(directory.path()));
        assert_eq!(
            utf8(&keys, "openai").as_deref(),
            Some("synthetic-review-key")
        );
        let openrouter = keys.get("openrouter").expect("surrogate key retained");
        assert!(openrouter.has_surrogates());
        assert_eq!(openrouter.code_points(), &[0x73, 0x6B, 0x2D, 0xD800]);

        write_stored_key(directory.path(), "openrouter", Some("sk-or-new")).unwrap();
        assert_eq!(
            fs::read(&path).unwrap(),
            b"{\n  \"keys\": {\n    \"openai\": \"synthetic-review-key\",\n    \"openrouter\": \"sk-or-new\"\n  },\n  \"provider_options\": {}\n}\n"
        );

        fs::write(
            &path,
            br#"{"keys":{},"keys":{"openai":"synthetic-review-key","openrouter":"sk-\ud800"},"unused":"\ud800"}"#,
        )
        .unwrap();
        write_stored_key(directory.path(), "openai", None).unwrap();
        assert_eq!(
            fs::read(&path).unwrap(),
            b"{\n  \"keys\": {\n    \"openrouter\": \"sk-\\ud800\"\n  },\n  \"provider_options\": {}\n}\n"
        );
    }

    #[test]
    fn integer_limited_settings_match_the_source_failure_class() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(STUDIO_SETTINGS_FILE_NAME);
        let digits = "7".repeat(4_301);
        let payload = format!(r#"{{"keys":{{"openai":"sk-x"}},"unused":{digits}}}"#);
        fs::write(&path, &payload).unwrap();

        let error = read_stored_settings_checked(Some(directory.path())).unwrap_err();
        assert_eq!(error.python_exception_name(), "ValueError");
        assert_eq!(
            error.python_message(),
            "Exceeds the limit (4300 digits) for integer string conversion: value has 4301 digits; use sys.set_int_max_str_digits() to increase the limit"
        );

        match write_stored_key(directory.path(), "openrouter", Some("sk-y")) {
            Err(WriteKeyError::Validation(message)) => assert_eq!(
                message,
                "Exceeds the limit (4300 digits) for integer string conversion: value has 4301 digits; use sys.set_int_max_str_digits() to increase the limit"
            ),
            other => panic!("expected the source ValueError class, got {other:?}"),
        }
        assert_eq!(fs::read(&path).unwrap(), payload.as_bytes());
    }

    #[test]
    fn deep_valid_documents_are_read_like_python() {
        let depth = 400;
        let mut document = String::from(r#"{"keys":{"openai":"sk-deep"},"other":"#);
        document.push_str(&"[".repeat(depth));
        document.push_str(&"]".repeat(depth));
        document.push('}');
        let directory = tempfile::tempdir().unwrap();
        fs::write(directory.path().join(STUDIO_SETTINGS_FILE_NAME), document).unwrap();
        assert_eq!(
            utf8(&read_stored_keys(Some(directory.path())), "openai").as_deref(),
            Some("sk-deep")
        );
    }

    #[test]
    fn option_validation_rejects_unknown_options_and_bad_values() {
        let directory = tempfile::tempdir().unwrap();
        let mut options = BTreeMap::new();
        options.insert("nope".to_owned(), Some("x".to_owned()));
        match write_provider_settings(
            directory.path(),
            "bedrock",
            KeyUpdate::Absent,
            Some(&options),
        ) {
            Err(WriteKeyError::Validation(message)) => {
                assert_eq!(message, "provider 'bedrock' has no option 'nope'");
            }
            other => panic!("expected a validation error, got {other:?}"),
        }
        let mut options = BTreeMap::new();
        options.insert("region".to_owned(), Some("us-east-1 extra".to_owned()));
        assert!(matches!(
            write_provider_settings(
                directory.path(),
                "bedrock",
                KeyUpdate::Absent,
                Some(&options)
            ),
            Err(WriteKeyError::Validation(_))
        ));
        let mut options = BTreeMap::new();
        options.insert(
            "base_url".to_owned(),
            Some("https://example.com".to_owned()),
        );
        assert!(matches!(
            write_provider_settings(
                directory.path(),
                "ollama",
                KeyUpdate::Absent,
                Some(&options)
            ),
            Err(WriteKeyError::Validation(_))
        ));
        // A local provider rejects a key, and the built-in helper has no
        // settings at all.
        assert!(matches!(
            write_provider_settings(directory.path(), "ollama", KeyUpdate::Set("k"), None),
            Err(WriteKeyError::Validation(_))
        ));
        assert!(matches!(
            write_provider_settings(directory.path(), "local", KeyUpdate::Absent, None),
            Err(WriteKeyError::Validation(_))
        ));
        assert!(matches!(
            write_provider_settings(directory.path(), "codex_cli", KeyUpdate::Absent, None),
            Err(WriteKeyError::Validation(_))
        ));
    }
}
