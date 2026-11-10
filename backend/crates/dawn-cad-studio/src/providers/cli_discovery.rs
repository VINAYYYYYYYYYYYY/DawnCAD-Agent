//! Locating the operator's installed subscription CLIs.
//!
//! A desktop launch does not inherit the PATH of the operator's login shell:
//! Electron receives the session manager's environment, which on Linux and
//! macOS commonly omits `~/.local/bin`, npm's global prefix and a version
//! manager's shims. A CLI named only there would then look "not installed"
//! even though the operator has been using it interactively for months.
//!
//! The search therefore has three layers, in this order:
//!
//! 1. the explicit override (`DAWN_CAD_STUDIO_*_CLI_PATH`), used exactly as
//!    given because an operator who names an executable means it;
//! 2. every `PATH` directory in order, so the ordinary shell precedence is
//!    preserved;
//! 3. the well-known user installation directories (XDG bin, npm global, bun,
//!    pnpm, volta, Homebrew, `/usr/local/bin`, …).
//!
//! A version-manager shim is not an executable in its own right: it is a
//! tiny script that asks the manager to resolve a tool and then starts a
//! second process. That resolution reads the manager's own configuration and
//! may need a terminal, a trusted configuration file or the network. Under
//! the Studio's private working directory and sanitized environment it can
//! stall until the probe times out, while the native binary behind it answers
//! at once. When a discovered shim is a known mise shim (or a small script
//! that runs `mise`/`rtx`), the native executable of the manager's currently
//! selected version is preferred. The selection comes from the `latest` or
//! `global` symlink, never from a directory listing or a guess at the
//! highest version. If no installed native binary is behind the shim, the
//! shim stays as a last-resort candidate.
//!
//! No shell is started, no shell startup file is read, and a candidate script
//! is only inspected as bytes (bounded) to recognise a known manager wrapper;
//! it is never executed during discovery.
//!
//! The child environment remains the sanitized allowlist built by
//! [`super::cli_runtime::child_env`]. Discovery only changes *which*
//! executable is started, not which credential or configuration names reach
//! it: `HOME`, `XDG_*`, `CODEX_HOME` and `CLAUDE_CONFIG_DIR` still let the
//! native CLI read its own login.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use super::cli_runtime::{CliSpec, PathSearch, candidate_names, is_executable};

/// The largest wrapper script inspected while recognising a manager shim.
const MAX_WRAPPER_INSPECTION_BYTES: u64 = 8_192;

/// Find the CLI: the explicit override, `PATH`, then common user installs.
#[must_use]
pub fn resolve_program(spec: &CliSpec, environ: &BTreeMap<String, String>) -> Option<PathBuf> {
    let search = PathSearch::for_current_platform(environ);

    if let Some(raw) = environ.get(spec.path_override_env) {
        let trimmed = crate::pytext::trim(raw);
        if !trimmed.is_empty() {
            if let Some(candidate) = candidate_at(Path::new(trimmed), &search) {
                return Some(candidate);
            }
        }
    }

    let mut wrapped: Option<PathBuf> = None;
    if let Some(path) = environ.get("PATH") {
        for directory in std::env::split_paths(path) {
            if directory.as_os_str().is_empty() {
                continue;
            }
            let Some(candidate) = candidate_in(&directory, spec, &search) else {
                continue;
            };
            if let Some(native) = native_behind_wrapper(spec, &candidate, environ, &search) {
                return Some(native);
            }
            if is_manager_wrapper(spec, &candidate) {
                wrapped.get_or_insert(candidate);
                continue;
            }
            return Some(candidate);
        }
    }

    for directory in user_install_directories(environ) {
        let Some(candidate) = candidate_in(&directory, spec, &search) else {
            continue;
        };
        if let Some(native) = native_behind_wrapper(spec, &candidate, environ, &search) {
            return Some(native);
        }
        if is_manager_wrapper(spec, &candidate) {
            wrapped.get_or_insert(candidate);
            continue;
        }
        return Some(candidate);
    }

    // No shim appeared anywhere, but the version manager may still have the
    // native CLI under its own selected version. This is the desktop case
    // where `~/.local/bin` and the manager's shim directory are both absent
    // from the session's PATH.
    if let Some(native) = mise_native_program(spec, environ, &search) {
        return Some(native);
    }

    // The manager exists but its selected install could not be found. The
    // shim is still the operator's installation method, so it is returned
    // rather than pretending the CLI is absent.
    wrapped
}

/// The executable at `path`, or the first extension-bearing sibling.
fn candidate_at(path: &Path, search: &PathSearch) -> Option<PathBuf> {
    if is_executable(path) {
        return Some(path.to_path_buf());
    }
    for extension in &search.extensions {
        let candidate = PathBuf::from(format!("{}{extension}", path.to_string_lossy()));
        if is_executable(&candidate) {
            return Some(candidate);
        }
    }
    None
}

/// The executable named by `spec` in one directory.
fn candidate_in(directory: &Path, spec: &CliSpec, search: &PathSearch) -> Option<PathBuf> {
    for name in candidate_names(spec.binary, search) {
        let candidate = directory.join(name);
        if is_executable(&candidate) {
            return Some(candidate);
        }
    }
    None
}

/// The directories a desktop application should search when `PATH` is thin.
///
/// The order is deliberately user-first. The list contains directories only;
/// a directory that does not exist simply produces no candidate.
#[must_use]
pub fn user_install_directories(environ: &BTreeMap<String, String>) -> Vec<PathBuf> {
    let mut directories: Vec<PathBuf> = Vec::new();
    let mut push = |value: Option<PathBuf>| {
        let Some(value) = value else { return };
        if !value.is_absolute() {
            return;
        }
        if !directories.iter().any(|existing| existing == &value) {
            directories.push(value);
        }
    };

    let home = home_directory(environ);
    push(environ_path(environ, "XDG_BIN_HOME"));
    if let Some(home) = &home {
        push(Some(home.join(".local").join("bin")));
        push(Some(home.join("bin")));
        push(Some(home.join(".opencode").join("bin")));
        push(Some(home.join(".npm-global").join("bin")));
        push(Some(home.join(".bun").join("bin")));
        push(Some(home.join(".volta").join("bin")));
        push(Some(home.join(".asdf").join("shims")));
        push(Some(home.join(".local").join("share").join("pnpm")));
        push(Some(home.join(".nix-profile").join("bin")));
        push(Some(
            home.join(".local")
                .join("state")
                .join("nix")
                .join("profile")
                .join("bin"),
        ));
    }
    push(environ_path(environ, "NPM_CONFIG_PREFIX").map(|prefix| prefix.join("bin")));
    push(environ_path(environ, "PNPM_HOME"));
    push(environ_path(environ, "BUN_INSTALL").map(|prefix| prefix.join("bin")));
    push(environ_path(environ, "VOLTA_HOME").map(|prefix| prefix.join("bin")));
    push(environ_path(environ, "ASDF_DATA_DIR").map(|prefix| prefix.join("shims")));
    // `NVM_BIN` is the bin directory of the version nvm currently selected;
    // it is a selection, not a guess at the newest version.
    push(environ_path(environ, "NVM_BIN"));
    push(environ_path(environ, "FNM_MULTISHELL_PATH").map(|prefix| prefix.join("bin")));
    if let Some(fnm) = environ_path(environ, "FNM_DIR") {
        push(Some(fnm.join("aliases").join("default").join("bin")));
    } else if let Some(home) = &home {
        push(Some(
            home.join(".local")
                .join("share")
                .join("fnm")
                .join("aliases")
                .join("default")
                .join("bin"),
        ));
    }

    if cfg!(windows) {
        if let Some(app_data) = environ_path(environ, "APPDATA") {
            push(Some(app_data.join("npm")));
        }
        if let Some(local_app_data) = environ_path(environ, "LOCALAPPDATA") {
            push(Some(local_app_data.join("pnpm")));
            push(Some(local_app_data.join("mise").join("shims")));
        }
        if let Some(program_files) = environ_path(environ, "ProgramFiles") {
            push(Some(program_files.join("nodejs")));
        }
        if let Some(home) = &home {
            push(Some(home.join(".local").join("bin")));
            push(Some(home.join(".bun").join("bin")));
            push(Some(home.join(".volta").join("bin")));
            push(Some(home.join(".asdf").join("shims")));
        }
    } else {
        // Homebrew on Apple silicon and on Intel/Linux, then the ordinary
        // system prefixes. A desktop session usually has the system ones, but
        // an application bundle launched by a session manager may not. An
        // environment with no PATH at all is a synthetic/test view, not a
        // desktop launch, so it does not fall through to the whole system. A
        // named but nonexistent home is likewise a synthetic view.
        let real_home = home.as_ref().is_none_or(|path| path.is_dir());
        if real_home
            && environ
                .get("PATH")
                .is_some_and(|value| !crate::pytext::trim(value).is_empty())
        {
            push(Some(PathBuf::from("/opt/homebrew/bin")));
            push(Some(PathBuf::from("/home/linuxbrew/.linuxbrew/bin")));
            push(Some(PathBuf::from("/nix/var/nix/profiles/default/bin")));
            push(Some(PathBuf::from("/usr/local/bin")));
            push(Some(PathBuf::from("/usr/bin")));
            push(Some(PathBuf::from("/bin")));
            push(Some(PathBuf::from("/snap/bin")));
        }
    }
    directories
}

fn environ_path(environ: &BTreeMap<String, String>, name: &str) -> Option<PathBuf> {
    environ
        .get(name)
        .map(|value| crate::pytext::trim(value))
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn home_directory(environ: &BTreeMap<String, String>) -> Option<PathBuf> {
    environ_path(environ, "HOME")
        .or_else(|| environ_path(environ, "USERPROFILE"))
        .or_else(|| {
            let drive = environ_path(environ, "HOMEDRIVE")?;
            let path = environ_path(environ, "HOMEPATH")?;
            Some(drive.join(path))
        })
}

/// Whether a path is a manager shim/wrapper rather than a native executable.
fn is_manager_wrapper(spec: &CliSpec, path: &Path) -> bool {
    is_mise_shim_path(path) || is_mise_script_wrapper(spec, path)
}

/// Whether the path is a mise shim (a symlink to the manager, or a file in a
/// `mise/shims` directory).
fn is_mise_shim_path(path: &Path) -> bool {
    if let Ok(target) = std::fs::canonicalize(path) {
        if target
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name == "mise" || name == "rtx")
        {
            return true;
        }
    }
    let mut current = path.parent();
    let mut seen_shims = false;
    for _ in 0..4 {
        let Some(directory) = current else { break };
        let name = directory.file_name().and_then(|name| name.to_str());
        if name == Some("shims") {
            seen_shims = true;
        } else if seen_shims && name.is_some_and(|name| name == "mise" || name == "rtx") {
            return true;
        }
        current = directory.parent();
    }
    false
}

/// Whether a small script is a wrapper that delegates to mise/rtx.
///
/// The file is read as bytes with a bounded size and only inspected; it is
/// never run. A native executable of a few hundred megabytes cannot pass the
/// size and NUL checks by accident. Unix shebang scripts and Windows
/// `.cmd`/`.bat` wrappers are both recognised by their text.
fn is_mise_script_wrapper(spec: &CliSpec, path: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() || metadata.len() > MAX_WRAPPER_INSPECTION_BYTES {
        return false;
    }
    let Ok(bytes) = std::fs::read(path) else {
        return false;
    };
    if bytes.is_empty() || bytes.contains(&0) {
        return false;
    }
    let text = String::from_utf8_lossy(&bytes).to_ascii_lowercase();
    (text.contains("mise") || text.contains("rtx"))
        && text.contains(&spec.binary.to_ascii_lowercase())
}

/// The native executable behind a mise shim, when one can be identified.
fn native_behind_wrapper(
    spec: &CliSpec,
    candidate: &Path,
    environ: &BTreeMap<String, String>,
    search: &PathSearch,
) -> Option<PathBuf> {
    if !is_manager_wrapper(spec, candidate) {
        return None;
    }
    if is_mise_shim_path(candidate) || is_mise_script_wrapper(spec, candidate) {
        return mise_native_program(spec, environ, search);
    }
    None
}

/// Find the native executable of the mise-selected version of `spec.binary`.
///
/// Only the `latest` and `global` pointers are used. Listing versions and
/// taking the highest number would silently run a version the operator did
/// not select (and could pick a pre-release or a half-removed install).
fn mise_native_program(
    spec: &CliSpec,
    environ: &BTreeMap<String, String>,
    search: &PathSearch,
) -> Option<PathBuf> {
    for installs in mise_install_roots(environ) {
        let tool = installs.join(spec.binary);
        for pointer in ["latest", "global"] {
            let version = tool.join(pointer);
            // mise lays tools out both as `<version>/<binary>` (Claude) and
            // `<version>/bin/<binary>` (Codex). Try both, never a sibling
            // version directory.
            if let Some(found) = candidate_in(&version, spec, search) {
                return Some(found);
            }
            if let Some(found) = candidate_in(&version.join("bin"), spec, search) {
                return Some(found);
            }
        }
    }
    None
}

/// The `installs` roots of every configured mise data location.
fn mise_install_roots(environ: &BTreeMap<String, String>) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut push = |value: Option<PathBuf>| {
        let Some(value) = value else { return };
        if !value.is_absolute() {
            return;
        }
        if !roots.iter().any(|existing| existing == &value) {
            roots.push(value);
        }
    };

    // `MISE_INSTALLS_DIR` names the installs root directly.
    push(environ_path(environ, "MISE_INSTALLS_DIR"));
    push(environ_path(environ, "MISE_DATA_DIR").map(|data| data.join("installs")));
    if let Some(data) = environ_path(environ, "XDG_DATA_HOME") {
        push(Some(data.join("mise").join("installs")));
    }
    if let Some(home) = home_directory(environ) {
        push(Some(
            home.join(".local")
                .join("share")
                .join("mise")
                .join("installs"),
        ));
        // A historical mise data location.
        push(Some(home.join(".mise").join("installs")));
    }
    if cfg!(windows) {
        if let Some(local_app_data) = environ_path(environ, "LOCALAPPDATA") {
            push(Some(local_app_data.join("mise").join("installs")));
        }
        if let Some(app_data) = environ_path(environ, "APPDATA") {
            push(Some(app_data.join("mise").join("installs")));
        }
    }
    roots
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> CliSpec {
        CliSpec {
            id: "discovery_test",
            name: "Discovery Test CLI",
            binary: "discovery-test",
            path_override_env: "DAWN_CAD_DISCOVERY_TEST_PATH",
            version_args: &["--version"],
            auth_args: &["login", "status"],
            auth_check: super::super::cli_runtime::AuthCheck::ExitStatus,
            env_passthrough: &[],
        }
    }

    fn environ(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
            .collect()
    }

    #[cfg(unix)]
    fn executable(path: &Path, contents: &str) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_minimal_gui_path_finds_the_user_local_install() {
        let home = tempfile::tempdir().unwrap();
        let binary = home.path().join(".local/bin/discovery-test");
        executable(&binary, "#!/bin/sh\nexit 0\n");
        let environ = environ(&[
            ("HOME", home.path().to_str().unwrap()),
            ("PATH", "/usr/bin:/bin"),
        ]);
        assert_eq!(resolve_program(&spec(), &environ), Some(binary));
    }

    #[cfg(unix)]
    #[test]
    fn path_precedence_beats_a_later_user_install() {
        let home = tempfile::tempdir().unwrap();
        let first = tempfile::tempdir().unwrap();
        let path_binary = first.path().join("discovery-test");
        executable(&path_binary, "#!/bin/sh\nexit 0\n");
        let user_binary = home.path().join(".local/bin/discovery-test");
        executable(&user_binary, "#!/bin/sh\nexit 0\n");
        let environ = environ(&[
            ("HOME", home.path().to_str().unwrap()),
            ("PATH", first.path().to_str().unwrap()),
        ]);
        assert_eq!(resolve_program(&spec(), &environ), Some(path_binary));
    }

    #[cfg(unix)]
    #[test]
    fn an_explicit_override_always_wins() {
        let home = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let user_binary = home.path().join(".local/bin/discovery-test");
        executable(&user_binary, "#!/bin/sh\nexit 0\n");
        let override_binary = other.path().join("custom-discovery-test");
        executable(&override_binary, "#!/bin/sh\nexit 0\n");
        let environ = environ(&[
            ("HOME", home.path().to_str().unwrap()),
            ("PATH", "/usr/bin:/bin"),
            (
                "DAWN_CAD_DISCOVERY_TEST_PATH",
                override_binary.to_str().unwrap(),
            ),
        ]);
        assert_eq!(resolve_program(&spec(), &environ), Some(override_binary));
    }

    #[cfg(unix)]
    #[test]
    fn a_mise_user_wrapper_is_bypassed_for_the_native_install() {
        let home = tempfile::tempdir().unwrap();
        let marker = home.path().join("wrapper-ran");
        let wrapper = home.path().join(".local/bin/discovery-test");
        executable(
            &wrapper,
            &format!(
                "#!/bin/sh\ntouch '{}'\nexec mise x \"discovery-test\" -- \"discovery-test\" \"$@\"\n",
                marker.display()
            ),
        );
        let native = home
            .path()
            .join(".local/share/mise/installs/discovery-test/1.2.3/bin/discovery-test");
        executable(&native, "#!/bin/sh\nexit 0\n");
        std::os::unix::fs::symlink(
            "1.2.3",
            home.path()
                .join(".local/share/mise/installs/discovery-test/latest"),
        )
        .unwrap();
        let environ = environ(&[
            ("HOME", home.path().to_str().unwrap()),
            ("PATH", home.path().join(".local/bin").to_str().unwrap()),
        ]);
        let found = resolve_program(&spec(), &environ).expect("the native install");
        assert_eq!(
            std::fs::canonicalize(found).unwrap(),
            std::fs::canonicalize(native).unwrap()
        );
        assert!(!marker.exists(), "discovery executed the wrapper");
    }

    #[cfg(unix)]
    #[test]
    fn a_mise_shim_is_bypassed_for_the_native_install() {
        let home = tempfile::tempdir().unwrap();
        let manager = tempfile::tempdir().unwrap();
        let mise = manager.path().join("mise");
        executable(&mise, "#!/bin/sh\nexit 97\n");
        let shims = home.path().join(".local/share/mise/shims");
        std::fs::create_dir_all(&shims).unwrap();
        std::os::unix::fs::symlink(&mise, shims.join("discovery-test")).unwrap();
        let native = home
            .path()
            .join(".local/share/mise/installs/discovery-test/latest/discovery-test");
        executable(&native, "#!/bin/sh\nexit 0\n");
        let environ = environ(&[
            ("HOME", home.path().to_str().unwrap()),
            ("PATH", shims.to_str().unwrap()),
        ]);
        assert_eq!(resolve_program(&spec(), &environ), Some(native));
    }

    #[cfg(unix)]
    #[test]
    fn a_mise_latest_may_put_the_binary_at_the_version_root() {
        let home = tempfile::tempdir().unwrap();
        let native = home
            .path()
            .join(".local/share/mise/installs/discovery-test/latest/discovery-test");
        executable(&native, "#!/bin/sh\nexit 0\n");
        let environ = environ(&[
            ("HOME", home.path().to_str().unwrap()),
            ("PATH", "/usr/bin:/bin"),
        ]);
        assert_eq!(resolve_program(&spec(), &environ), Some(native));
    }

    #[cfg(unix)]
    #[test]
    fn a_missing_path_still_finds_the_mise_selected_version() {
        let home = tempfile::tempdir().unwrap();
        let native = home
            .path()
            .join(".local/share/mise/installs/discovery-test/global/bin/discovery-test");
        executable(&native, "#!/bin/sh\nexit 0\n");
        let environ = environ(&[("HOME", home.path().to_str().unwrap())]);
        assert_eq!(resolve_program(&spec(), &environ), Some(native));
    }

    #[cfg(unix)]
    #[test]
    fn xdg_data_home_selects_the_mise_install_root() {
        let home = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let native = data
            .path()
            .join("mise/installs/discovery-test/latest/discovery-test");
        executable(&native, "#!/bin/sh\nexit 0\n");
        let environ = environ(&[
            ("HOME", home.path().to_str().unwrap()),
            ("XDG_DATA_HOME", data.path().to_str().unwrap()),
            ("PATH", "/usr/bin:/bin"),
        ]);
        assert_eq!(resolve_program(&spec(), &environ), Some(native));
    }

    #[cfg(unix)]
    #[test]
    fn no_latest_pointer_never_selects_a_version_by_number() {
        let home = tempfile::tempdir().unwrap();
        for version in ["1.0.0", "9.9.9"] {
            executable(
                &home.path().join(format!(
                    ".local/share/mise/installs/discovery-test/{version}/bin/discovery-test"
                )),
                "#!/bin/sh\nexit 0\n",
            );
        }
        let environ = environ(&[
            ("HOME", home.path().to_str().unwrap()),
            ("PATH", "/usr/bin:/bin"),
        ]);
        assert_eq!(resolve_program(&spec(), &environ), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_mise_wrapper_without_a_native_install_is_a_last_resort() {
        let home = tempfile::tempdir().unwrap();
        let wrapper = home.path().join(".local/bin/discovery-test");
        executable(
            &wrapper,
            "#!/bin/sh\nexec mise x \"discovery-test\" -- \"discovery-test\" \"$@\"\n",
        );
        let environ = environ(&[
            ("HOME", home.path().to_str().unwrap()),
            ("PATH", home.path().join(".local/bin").to_str().unwrap()),
        ]);
        assert_eq!(resolve_program(&spec(), &environ), Some(wrapper));
    }

    #[cfg(unix)]
    #[test]
    fn a_later_native_on_path_beats_an_earlier_manager_wrapper() {
        let home = tempfile::tempdir().unwrap();
        let later = tempfile::tempdir().unwrap();
        let wrapper = home.path().join(".local/bin/discovery-test");
        executable(
            &wrapper,
            "#!/bin/sh\nexec mise x \"discovery-test\" -- \"discovery-test\" \"$@\"\n",
        );
        let native = later.path().join("discovery-test");
        executable(&native, "#!/bin/sh\nexit 0\n");
        let path = format!(
            "{}:{}",
            home.path().join(".local/bin").display(),
            later.path().display()
        );
        let environ = environ(&[("HOME", home.path().to_str().unwrap()), ("PATH", &path)]);
        assert_eq!(resolve_program(&spec(), &environ), Some(native));
    }
}
