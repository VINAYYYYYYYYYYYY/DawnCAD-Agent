//! Dawn CAD — renderer security policy for the Tauri shell.
//!
//! Behavioural parity with `ui/shell/security.cjs`: the shell is a thin window
//! around a trusted loopback origin, so every navigation, popup and IPC caller
//! must prove it belongs to that origin. Only the provider key consoles on the
//! explicit allowlist may be opened outside the app, and only through the OS
//! browser, never inside the webview.

use std::process::{Command, Stdio};

use url::Url;

/// Hosts accepted as loopback origins.
pub const LOOPBACK_HOSTS: [&str; 4] = ["127.0.0.1", "::1", "[::1]", "localhost"];

/// Hosts whose "Get a key" pages the shell may open in the system browser.
/// These are the providers' own key consoles (the backend registry's `key_url`s).
pub const EXTERNAL_LINK_HOSTS: [&str; 19] = [
    "aistudio.google.com",
    "api.together.ai",
    "bailian.console.alibabacloud.com",
    "cloud.cerebras.ai",
    "console.anthropic.com",
    "console.aws.amazon.com",
    "console.groq.com",
    "console.mistral.ai",
    "console.x.ai",
    "fireworks.ai",
    "opencode.ai",
    "openrouter.ai",
    "platform.deepseek.com",
    "platform.minimax.io",
    "platform.moonshot.ai",
    "platform.openai.com",
    "portal.azure.com",
    "vercel.com",
    "z.ai",
];

pub const MIN_TOKEN_LENGTH: usize = 16;
pub const MAX_TOKEN_LENGTH: usize = 128;

fn is_allowed_loopback_host(host: &str) -> bool {
    LOOPBACK_HOSTS.contains(&host)
}

fn is_allowed_external_host(host: &str) -> bool {
    EXTERNAL_LINK_HOSTS.contains(&host)
}

/// Return the URL to hand to the system browser, or `None`.
///
/// Only plain `https:` URLs on an allowlisted host qualify. Credentials,
/// explicit non-default ports, other schemes and look-alike hosts
/// (`opencode.ai.evil.example`) are refused.
pub fn external_link_url(value: &str) -> Option<String> {
    let url = Url::parse(value).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    if url.port().is_some() {
        return None;
    }
    let host = url.host_str()?;
    if !is_allowed_external_host(host) {
        return None;
    }
    Some(url.to_string())
}

/// Return the normalised origin of an http(s) loopback URL, or `None`.
///
/// Origin normalisation is delegated to the URL parser instead of a string
/// prefix: `startsWith` accepted `http://127.0.0.1:PORT@attacker.example/` and
/// `http://127.0.0.1:PORT.attacker.example/`, both of which a user agent
/// resolves to a different origin than the Studio backend.
pub fn loopback_origin(value: &str) -> Option<String> {
    let url = Url::parse(value).ok()?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return None;
    }
    let host = url.host_str()?;
    if !is_allowed_loopback_host(host) {
        return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

/// Whether `target` is exactly the trusted origin (any path under it).
pub fn is_trusted_origin_url(target: &str, trusted_origin: &str) -> bool {
    match loopback_origin(target) {
        Some(origin) => origin == trusted_origin,
        None => false,
    }
}

/// Validate a bearer token before it crosses the bridge or an environment.
///
/// Mirrors `ui/shell/preload.cjs` and `ui/shell/security.cjs`: trim, require
/// 16–128 characters, and reject any whitespace in the resulting token.
pub fn validate_token(token: &str) -> bool {
    let trimmed = token.trim();
    if trimmed.len() < MIN_TOKEN_LENGTH || trimmed.len() > MAX_TOKEN_LENGTH {
        return false;
    }
    !trimmed.chars().any(|ch| ch.is_whitespace())
}

/// Open an allowlisted provider key page in the operator's own browser.
///
/// The URL is validated against `external_link_url` first; the spawned
/// process receives the target as one argument with no shell interpolation.
/// Returns true when the browser launcher was spawned.
pub fn open_external_url(value: &str) -> bool {
    let Some(target) = external_link_url(value) else {
        return false;
    };
    let mut command = browser_command(&target);
    if let Ok(spawned) = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        // Reap the launcher in the background so it never becomes a zombie.
        let _ = std::thread::Builder::new()
            .name("dawncad-open-browser-reaper".into())
            .spawn(move || {
                let _ = spawned.wait_with_output();
            });
        true
    } else {
        false
    }
}

fn browser_command(target: &str) -> Command {
    #[cfg(target_os = "macos")]
    {
        let mut command = Command::new("open");
        command.arg(target);
        command
    }
    #[cfg(target_os = "windows")]
    {
        let mut command = Command::new("cmd");
        command.arg("/C").arg("start").arg("").arg(target);
        command
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let mut command = Command::new("xdg-open");
        command.arg(target);
        command
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_link_hosts_has_nineteen_providers() {
        assert_eq!(EXTERNAL_LINK_HOSTS.len(), 19);
    }

    #[test]
    fn allowlisted_https_key_pages_are_accepted() {
        assert_eq!(
            external_link_url("https://opencode.ai/console"),
            Some("https://opencode.ai/console".to_string())
        );
        assert_eq!(
            external_link_url("https://console.anthropic.com/settings/keys"),
            Some("https://console.anthropic.com/settings/keys".to_string())
        );
        assert_eq!(
            external_link_url("https://platform.openai.com/api-keys"),
            Some("https://platform.openai.com/api-keys".to_string())
        );
        // A bare host is normalised with a trailing slash by the URL parser.
        assert_eq!(
            external_link_url("https://z.ai"),
            Some("https://z.ai/".to_string())
        );
    }

    #[test]
    fn non_allowlisted_or_unsafe_links_are_refused() {
        for bad in [
            "http://opencode.ai/console",
            "https://opencode.ai.evil.example/",
            "https://user:pw@opencode.ai/",
            "https://opencode.ai:8443/",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "https://evil.example/",
            "not a url",
            "https://opencode.ai.evil.example:443/",
        ] {
            assert_eq!(external_link_url(bad), None, "{bad}");
        }
    }

    #[test]
    fn loopback_origin_normalises_and_rejects_non_loopback() {
        assert_eq!(
            loopback_origin("http://127.0.0.1:43210"),
            Some("http://127.0.0.1:43210".to_string())
        );
        assert_eq!(
            loopback_origin("https://localhost:43210/path"),
            Some("https://localhost:43210".to_string())
        );
        assert_eq!(
            loopback_origin("http://[::1]:43210/"),
            Some("http://[::1]:43210".to_string())
        );
        assert_eq!(loopback_origin("http://127.0.0.1:43210@evil.example/"), None);
        assert_eq!(loopback_origin("http://127.0.0.1:43210.evil.example/"), None);
        assert_eq!(loopback_origin("ftp://127.0.0.1:43210"), None);
        assert_eq!(loopback_origin("http://user:pw@127.0.0.1:43210/"), None);
        assert_eq!(
            loopback_origin("http://127.0.0.1:80/"),
            Some("http://127.0.0.1".to_string())
        );
    }

    #[test]
    fn trusted_origin_accepts_only_exact_origin() {
        let trusted = "http://127.0.0.1:43210";
        for value in [
            format!("{trusted}/"),
            format!("{trusted}/api/studio/health"),
            format!("{trusted}/conversations/abc?x=1#fragment"),
        ] {
            assert!(is_trusted_origin_url(&value, trusted), "{value}");
        }
        for bad in [
            "http://127.0.0.1:43211/",
            "https://127.0.0.1:43210/",
            "http://localhost:43210/",
            "http://[::1]:43210/",
            "http://127.0.0.1:43210@evil.example/",
            "http://127.0.0.1:43210.evil.example/",
            "file:///tmp/index.html",
            "data:text/html,<html></html>",
            "javascript:alert(1)",
            "not a url",
        ] {
            assert!(!is_trusted_origin_url(bad, trusted), "{bad}");
        }
    }

    #[test]
    fn token_validation_matches_the_preload_contract() {
        assert!(!validate_token("short"));
        assert!(!validate_token(""));
        let valid = "a".repeat(32);
        assert!(validate_token(&valid));
        assert!(validate_token(&format!("  {valid}  ")));
        assert!(!validate_token(&format!("{valid} extra")));
        assert!(!validate_token(&format!("{} {}", "a".repeat(16), "b".repeat(16))));
        assert!(!validate_token(&"a".repeat(129)));
        assert!(validate_token(&"a".repeat(128)));
        assert!(validate_token(&"a".repeat(16)));
    }

    #[test]
    fn open_external_url_refuses_unlisted_targets_without_spawning() {
        assert!(!open_external_url("https://evil.example/"));
        assert!(!open_external_url("http://opencode.ai/"));
        assert!(!open_external_url("not a url"));
    }
}
