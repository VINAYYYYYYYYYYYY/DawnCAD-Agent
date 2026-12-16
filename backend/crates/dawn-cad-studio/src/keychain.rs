//! OS keychain credential vault with safe fallback and legacy plaintext migration.
//!
//! Secrets are never passed via process `argv` (which is visible to other local
//! users in `/proc` or `ps`) and never require `unsafe` Rust:
//!
//! * **Linux**: Freedesktop Secret Service via `secret-tool` (secret piped over
//!   `stdin`, scoped by service `dev.dawncad.studio` and a digest of the
//!   canonical `data_dir` so separate data directories never collide).
//! * **macOS**: Keychain Services via `/usr/bin/security -i` (interactive batch
//!   commands written over `stdin`, never `argv`).
//! * **Windows**: DPAPI `CurrentUser` encryption (`ProtectedData::Protect` /
//!   `Unprotect`) via PowerShell with secret piped over `stdin`, persisted in
//!   `<data_dir>/studio-credentials.dpapi.json`.
//!
//! Mode selection (`DAWN_CAD_STUDIO_CREDENTIAL_STORE`):
//!
//! * `file` (default when unset, preserving byte-exact parity for standalone
//!   CLI and Python↔Rust differential tests): reads/writes `studio-settings.json`
//!   with mode `0600`.
//! * `auto` (set by the Electron desktop shell): uses the OS keychain when
//!   available, automatically migrates any legacy plaintext keys from
//!   `studio-settings.json` into the keychain and scrubs them from disk, and
//!   falls back cleanly to `0600` file storage when no keyring daemon is active.
//! * `keychain`: requires the OS keychain and refuses writes if unavailable.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use dawn_cad_json::JsonText;
use sha2::{Digest, Sha256};

use crate::boundary::TOKEN_FILE_MODE;
use crate::providers::registry::SUPPORTED_CREDENTIAL_PROVIDERS;
use crate::settings::{StoredKeys, validate_api_key_text};

/// Environment variable selecting the credential storage mode.
pub const CREDENTIAL_STORE_ENV_VAR: &str = "DAWN_CAD_STUDIO_CREDENTIAL_STORE";
/// Reverse-DNS service identifier matching `ui/electron-builder.cjs` (`appId`).
pub const KEYCHAIN_SERVICE: &str = "dev.dawncad.studio";
/// Windows DPAPI-protected credential sidecar filename.
pub const WINDOWS_DPAPI_FILE_NAME: &str = "studio-credentials.dpapi.json";

/// Configured credential storage policy.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CredentialStoreMode {
    /// Use `studio-settings.json` (`0600`) only.
    #[default]
    File,
    /// Prefer the OS keychain, migrating plaintext keys when available, with
    /// graceful fallback to `0600` file storage if the OS keychain is absent.
    Auto,
    /// Require the OS keychain; do not fall back to plaintext file writes.
    Keychain,
}

impl CredentialStoreMode {
    /// Parse `DAWN_CAD_STUDIO_CREDENTIAL_STORE` from an environment mapping.
    #[must_use]
    pub fn from_environ(environ: &BTreeMap<String, String>) -> Self {
        let Some(raw) = environ.get(CREDENTIAL_STORE_ENV_VAR) else {
            return Self::File;
        };
        match raw.trim().to_ascii_lowercase().as_str() {
            "auto" | "keychain-or-file" => Self::Auto,
            "keychain" | "os" => Self::Keychain,
            _ => Self::File,
        }
    }

    /// Stable wire identifier.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::File => "file",
            Self::Auto => "auto",
            Self::Keychain => "keychain",
        }
    }
}

/// Active backend reported by `/api/studio/storage`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActiveCredentialBackend {
    SecretService,
    MacOsKeychain,
    WindowsDpapi,
    File,
}

impl ActiveCredentialBackend {
    /// Stable wire identifier.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::SecretService => "secret_service",
            Self::MacOsKeychain => "macos_keychain",
            Self::WindowsDpapi => "windows_dpapi",
            Self::File => "file",
        }
    }
}

/// Failure from the underlying OS credential vault.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VaultError {
    Unavailable(String),
    Io(String),
}

impl std::fmt::Display for VaultError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unavailable(msg) | Self::Io(msg) => formatter.write_str(msg),
        }
    }
}

impl std::error::Error for VaultError {}

/// Abstract OS credential vault so tests can verify migration and fallback
/// deterministically without touching the host desktop keyring.
pub trait CredentialVault: Send + Sync {
    fn backend(&self) -> ActiveCredentialBackend;
    fn is_available(&self) -> bool;
    fn get(&self, scope: &str, provider: &str) -> Result<Option<String>, VaultError>;
    fn set(&self, scope: &str, provider: &str, secret: &str) -> Result<(), VaultError>;
    fn delete(&self, scope: &str, provider: &str) -> Result<(), VaultError>;
}

/// Compute a 16-hex-character namespace scope for `data_dir` so independent
/// data directories (or isolated test profiles) never collide in the keyring.
#[must_use]
pub fn scope_for_data_dir(data_dir: &Path) -> String {
    let canonical = std::fs::canonicalize(data_dir).unwrap_or_else(|_| data_dir.to_path_buf());
    let mut hasher = Sha256::new();
    hasher.update(canonical.to_string_lossy().as_bytes());
    let digest = hasher.finalize();
    digest[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Read all provider keys present in `vault` for `scope`.
///
/// # Errors
///
/// Propagates vault unavailability or I/O failures.
pub fn read_all_from_vault(
    vault: &dyn CredentialVault,
    scope: &str,
) -> Result<StoredKeys, VaultError> {
    let mut keys = StoredKeys::new();
    for provider in SUPPORTED_CREDENTIAL_PROVIDERS.iter().copied() {
        if let Some(raw) = vault.get(scope, provider)? {
            if let Ok(Some(cleaned)) = validate_api_key_text(&JsonText::new(&raw)) {
                keys.insert(provider, cleaned);
            }
        }
    }
    Ok(keys)
}

/// Native platform credential vault implementation.
#[derive(Clone, Debug)]
pub struct SystemVault {
    data_dir: PathBuf,
}

impl SystemVault {
    #[must_use]
    pub fn new(data_dir: &Path) -> Self {
        Self {
            data_dir: data_dir.to_path_buf(),
        }
    }
}

impl CredentialVault for SystemVault {
    fn backend(&self) -> ActiveCredentialBackend {
        #[cfg(target_os = "macos")]
        {
            ActiveCredentialBackend::MacOsKeychain
        }
        #[cfg(target_os = "windows")]
        {
            ActiveCredentialBackend::WindowsDpapi
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            ActiveCredentialBackend::SecretService
        }
    }

    fn is_available(&self) -> bool {
        #[cfg(target_os = "macos")]
        {
            Path::new("/usr/bin/security").is_file()
        }
        #[cfg(target_os = "windows")]
        {
            // PowerShell is built into Windows; probe quickly.
            Command::new("powershell")
                .args(["-NoProfile", "-NonInteractive", "-Command", "exit 0"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|status| status.success())
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            // Require a live D-Bus session and the `secret-tool` binary.
            let has_dbus =
                std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some_and(|value| !value.is_empty());
            if !has_dbus {
                return false;
            }
            Command::new("secret-tool")
                .arg("--version")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|status| status.success())
        }
    }

    fn get(&self, scope: &str, provider: &str) -> Result<Option<String>, VaultError> {
        #[cfg(target_os = "macos")]
        {
            macos_get(scope, provider)
        }
        #[cfg(target_os = "windows")]
        {
            windows_dpapi_get(&self.data_dir, provider)
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let _ = &self.data_dir;
            linux_secret_tool_get(scope, provider)
        }
    }

    fn set(&self, scope: &str, provider: &str, secret: &str) -> Result<(), VaultError> {
        #[cfg(target_os = "macos")]
        {
            macos_set(scope, provider, secret)
        }
        #[cfg(target_os = "windows")]
        {
            windows_dpapi_set(&self.data_dir, provider, secret)
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let _ = &self.data_dir;
            linux_secret_tool_set(scope, provider, secret)
        }
    }

    fn delete(&self, scope: &str, provider: &str) -> Result<(), VaultError> {
        #[cfg(target_os = "macos")]
        {
            macos_delete(scope, provider)
        }
        #[cfg(target_os = "windows")]
        {
            windows_dpapi_delete(&self.data_dir, provider)
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let _ = &self.data_dir;
            linux_secret_tool_delete(scope, provider)
        }
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn linux_secret_tool_get(scope: &str, provider: &str) -> Result<Option<String>, VaultError> {
    let output = Command::new("secret-tool")
        .args([
            "lookup",
            "service",
            KEYCHAIN_SERVICE,
            "scope",
            scope,
            "provider",
            provider,
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|_| VaultError::Unavailable("secret-tool could not be executed".to_owned()))?;
    if !output.status.success() {
        // Exit code 1 means item not found (normal empty lookup).
        if output.status.code() == Some(1) {
            return Ok(None);
        }
        return Err(VaultError::Unavailable(
            "the desktop keyring could not be queried".to_owned(),
        ));
    }
    let text = String::from_utf8(output.stdout)
        .map_err(|_| VaultError::Io("stored secret is not valid UTF-8".to_owned()))?;
    let trimmed = text.trim_end_matches(['\r', '\n']);
    if trimmed.is_empty() {
        Ok(None)
    } else {
        Ok(Some(trimmed.to_owned()))
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn linux_secret_tool_set(scope: &str, provider: &str, secret: &str) -> Result<(), VaultError> {
    let label = format!("Dawn CAD API key ({provider})");
    let mut child = Command::new("secret-tool")
        .args([
            "store",
            "--label",
            &label,
            "service",
            KEYCHAIN_SERVICE,
            "scope",
            scope,
            "provider",
            provider,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| VaultError::Unavailable("secret-tool could not be executed".to_owned()))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(secret.as_bytes())
            .map_err(|_| VaultError::Io("failed to pipe secret to secret-tool".to_owned()))?;
    }
    let status = child
        .wait()
        .map_err(|_| VaultError::Io("secret-tool wait failed".to_owned()))?;
    if status.success() {
        Ok(())
    } else {
        Err(VaultError::Unavailable(
            "the desktop keyring refused to store the credential".to_owned(),
        ))
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn linux_secret_tool_delete(scope: &str, provider: &str) -> Result<(), VaultError> {
    let status = Command::new("secret-tool")
        .args([
            "clear",
            "service",
            KEYCHAIN_SERVICE,
            "scope",
            scope,
            "provider",
            provider,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| VaultError::Unavailable("secret-tool could not be executed".to_owned()))?;
    if status.success() || status.code() == Some(1) {
        Ok(())
    } else {
        Err(VaultError::Unavailable(
            "the desktop keyring refused to clear the credential".to_owned(),
        ))
    }
}

#[cfg(target_os = "macos")]
fn macos_account(scope: &str, provider: &str) -> String {
    format!("{scope}:{provider}")
}

#[cfg(target_os = "macos")]
fn macos_get(scope: &str, provider: &str) -> Result<Option<String>, VaultError> {
    let account = macos_account(scope, provider);
    let output = Command::new("/usr/bin/security")
        .args([
            "find-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            &account,
            "-w",
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|_| VaultError::Unavailable("macOS security CLI unavailable".to_owned()))?;
    if !output.status.success() {
        // Exit code 44 is errSecItemNotFound.
        if output.status.code() == Some(44) {
            return Ok(None);
        }
        return Err(VaultError::Unavailable(
            "macOS Keychain lookup failed".to_owned(),
        ));
    }
    let text = String::from_utf8(output.stdout)
        .map_err(|_| VaultError::Io("stored secret is not valid UTF-8".to_owned()))?;
    let trimmed = text.trim_end_matches(['\r', '\n']);
    if trimmed.is_empty() {
        Ok(None)
    } else {
        Ok(Some(trimmed.to_owned()))
    }
}

#[cfg(target_os = "macos")]
fn macos_set(scope: &str, provider: &str, secret: &str) -> Result<(), VaultError> {
    // Use `security -i` with commands piped on stdin so the secret never enters argv.
    // Hex-encode via `-X` is not supported on add-generic-password; escape single quotes.
    let account = macos_account(scope, provider);
    let escaped = secret.replace('\\', "\\\\").replace('"', "\\\"");
    let line = format!(
        "add-generic-password -U -s \"{KEYCHAIN_SERVICE}\" -a \"{account}\" -w \"{escaped}\"\n"
    );
    let mut child = Command::new("/usr/bin/security")
        .arg("-i")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| VaultError::Unavailable("macOS security CLI unavailable".to_owned()))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(line.as_bytes())
            .map_err(|_| VaultError::Io("failed to write macOS Keychain command".to_owned()))?;
    }
    let status = child
        .wait()
        .map_err(|_| VaultError::Io("macOS security wait failed".to_owned()))?;
    if status.success() {
        Ok(())
    } else {
        Err(VaultError::Unavailable(
            "macOS Keychain refused to store the credential".to_owned(),
        ))
    }
}

#[cfg(target_os = "macos")]
fn macos_delete(scope: &str, provider: &str) -> Result<(), VaultError> {
    let account = macos_account(scope, provider);
    let status = Command::new("/usr/bin/security")
        .args([
            "delete-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            &account,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| VaultError::Unavailable("macOS security CLI unavailable".to_owned()))?;
    if status.success() || status.code() == Some(44) {
        Ok(())
    } else {
        Err(VaultError::Unavailable(
            "macOS Keychain refused to delete the credential".to_owned(),
        ))
    }
}

#[cfg(target_os = "windows")]
fn windows_dpapi_read_map(data_dir: &Path) -> BTreeMap<String, String> {
    let path = data_dir.join(WINDOWS_DPAPI_FILE_NAME);
    let Ok(bytes) = std::fs::read(path) else {
        return BTreeMap::new();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

#[cfg(target_os = "windows")]
fn windows_dpapi_write_map(
    data_dir: &Path,
    map: &BTreeMap<String, String>,
) -> Result<(), VaultError> {
    std::fs::create_dir_all(data_dir)
        .map_err(|_| VaultError::Io("cannot create dir".to_owned()))?;
    let bytes = serde_json::to_vec_pretty(map)
        .map_err(|_| VaultError::Io("cannot encode dpapi map".to_owned()))?;
    let mut temp = tempfile::NamedTempFile::new_in(data_dir)
        .map_err(|_| VaultError::Io("cannot create temp credential file".to_owned()))?;
    temp.write_all(&bytes)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|_| VaultError::Io("cannot write credential file".to_owned()))?;
    temp.persist(data_dir.join(WINDOWS_DPAPI_FILE_NAME))
        .map_err(|_| VaultError::Io("cannot persist credential file".to_owned()))?;
    let _ = TOKEN_FILE_MODE;
    Ok(())
}

#[cfg(target_os = "windows")]
fn windows_dpapi_run(script: &str, stdin_text: &str) -> Result<String, VaultError> {
    let mut child = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| VaultError::Unavailable("Windows PowerShell unavailable".to_owned()))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(stdin_text.as_bytes())
            .map_err(|_| VaultError::Io("failed to pipe credential to DPAPI".to_owned()))?;
    }
    let output = child
        .wait_with_output()
        .map_err(|_| VaultError::Io("DPAPI helper failed".to_owned()))?;
    if !output.status.success() {
        return Err(VaultError::Unavailable(
            "Windows DPAPI operation failed".to_owned(),
        ));
    }
    String::from_utf8(output.stdout)
        .map(|text| text.trim().to_owned())
        .map_err(|_| VaultError::Io("DPAPI output was not UTF-8".to_owned()))
}

#[cfg(target_os = "windows")]
fn windows_dpapi_get(data_dir: &Path, provider: &str) -> Result<Option<String>, VaultError> {
    let map = windows_dpapi_read_map(data_dir);
    let Some(cipher_b64) = map.get(provider) else {
        return Ok(None);
    };
    let script = "Add-Type -AssemblyName System.Security; $raw=[Console]::In.ReadToEnd().Trim(); $bytes=[Convert]::FromBase64String($raw); $plain=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Text.Encoding]::UTF8.GetString($plain))";
    let plain = windows_dpapi_run(script, cipher_b64)?;
    if plain.is_empty() {
        Ok(None)
    } else {
        Ok(Some(plain))
    }
}

#[cfg(target_os = "windows")]
fn windows_dpapi_set(data_dir: &Path, provider: &str, secret: &str) -> Result<(), VaultError> {
    let script = "Add-Type -AssemblyName System.Security; $plain=[Console]::In.ReadToEnd(); $bytes=[Text.Encoding]::UTF8.GetBytes($plain); $enc=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($enc))";
    let cipher_b64 = windows_dpapi_run(script, secret)?;
    let mut map = windows_dpapi_read_map(data_dir);
    map.insert(provider.to_owned(), cipher_b64);
    windows_dpapi_write_map(data_dir, &map)
}

#[cfg(target_os = "windows")]
fn windows_dpapi_delete(data_dir: &Path, provider: &str) -> Result<(), VaultError> {
    let mut map = windows_dpapi_read_map(data_dir);
    if map.remove(provider).is_some() {
        windows_dpapi_write_map(data_dir, &map)?;
    }
    Ok(())
}

#[allow(dead_code)]
const _MODE_REF: u32 = TOKEN_FILE_MODE;

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct MemoryVault {
        available: bool,
        entries: Mutex<BTreeMap<(String, String), String>>,
    }

    impl MemoryVault {
        fn new(available: bool) -> Self {
            Self {
                available,
                entries: Mutex::new(BTreeMap::new()),
            }
        }
    }

    impl CredentialVault for MemoryVault {
        fn backend(&self) -> ActiveCredentialBackend {
            ActiveCredentialBackend::SecretService
        }

        fn is_available(&self) -> bool {
            self.available
        }

        fn get(&self, scope: &str, provider: &str) -> Result<Option<String>, VaultError> {
            if !self.available {
                return Err(VaultError::Unavailable("offline".to_owned()));
            }
            Ok(self
                .entries
                .lock()
                .unwrap()
                .get(&(scope.to_owned(), provider.to_owned()))
                .cloned())
        }

        fn set(&self, scope: &str, provider: &str, secret: &str) -> Result<(), VaultError> {
            if !self.available {
                return Err(VaultError::Unavailable("offline".to_owned()));
            }
            self.entries
                .lock()
                .unwrap()
                .insert((scope.to_owned(), provider.to_owned()), secret.to_owned());
            Ok(())
        }

        fn delete(&self, scope: &str, provider: &str) -> Result<(), VaultError> {
            if !self.available {
                return Err(VaultError::Unavailable("offline".to_owned()));
            }
            self.entries
                .lock()
                .unwrap()
                .remove(&(scope.to_owned(), provider.to_owned()));
            Ok(())
        }
    }

    #[test]
    fn mode_parsing_defaults_to_file_and_recognizes_auto_and_keychain() {
        let mut env = BTreeMap::new();
        assert_eq!(
            CredentialStoreMode::from_environ(&env),
            CredentialStoreMode::File
        );
        env.insert(CREDENTIAL_STORE_ENV_VAR.to_owned(), "auto".to_owned());
        assert_eq!(
            CredentialStoreMode::from_environ(&env),
            CredentialStoreMode::Auto
        );
        env.insert(CREDENTIAL_STORE_ENV_VAR.to_owned(), "keychain".to_owned());
        assert_eq!(
            CredentialStoreMode::from_environ(&env),
            CredentialStoreMode::Keychain
        );
    }

    #[test]
    fn memory_vault_reads_and_validates_provider_keys() {
        let vault = MemoryVault::new(true);
        vault.set("scope1", "openai", "sk-live-1234").expect("set");
        vault
            .set("scope1", "anthropic", "ant-live-5678")
            .expect("set");
        let keys = read_all_from_vault(&vault, "scope1").expect("read");
        assert_eq!(keys.len(), 2);
        assert_eq!(
            keys.get("openai").and_then(|v| v.to_utf8().ok()).as_deref(),
            Some("sk-live-1234")
        );
        vault.delete("scope1", "openai").expect("delete");
        let after = read_all_from_vault(&vault, "scope1").expect("read");
        assert_eq!(after.len(), 1);
    }
}
