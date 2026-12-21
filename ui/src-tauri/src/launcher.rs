//! Dawn CAD — desktop launch logic, independent of Tauri.
//!
//! Behavioural parity with `ui/shell/launcher.cjs`:
//!   * pick a free loopback port;
//!   * mint a 24-byte base64url bearer token and a launch nonce;
//!   * resolve the bundled or development `dawn-cad-studio` binary and
//!     `ui/dist`;
//!   * spawn the backend with `--host`, `--port` and `--static-dist`, passing
//!     the token and nonce through the environment only;
//!   * wait for `/api/studio/health` and require the launch-nonce echo;
//!   * stop the child on quit.

use std::collections::{BTreeMap, HashSet};
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde_json::Value;

pub type Environment = BTreeMap<String, String>;

pub const TRUSTED_HOST: &str = "127.0.0.1";
pub const TOKEN_BYTES: usize = 24;
pub const HEALTH_PATH: &str = "/api/studio/health";
pub const LAUNCH_NONCE_ENV: &str = "DAWN_CAD_STUDIO_LAUNCH_NONCE";
pub const LAUNCH_NONCE_HEADER: &str = "x-dawn-cad-launch-nonce";
pub const TOKEN_ENV: &str = "DAWN_CAD_STUDIO_TOKEN";
pub const CREDENTIAL_STORE_ENV: &str = "DAWN_CAD_STUDIO_CREDENTIAL_STORE";
pub const STATIC_DIST_FLAG: &str = "--static-dist";
pub const READINESS_TIMEOUT_MS: u64 = 15_000;
pub const READINESS_POLL_MS: u64 = 250;
pub const HEALTH_REQUEST_TIMEOUT_MS: u64 = 1_500;
pub const SHUTDOWN_GRACE_MS: u64 = 3_000;

pub const PACKAGED_ENV_KEYS_TO_REMOVE: [&str; 7] = [
    "PYTHONPATH",
    "PYTHONHOME",
    "DAWN_CAD_STUDIO_PYTHON",
    "DAWN_CAD_STUDIO_DEV_BACKEND",
    "DAWN_CAD_STUDIO_GEOMETRY_WORKER",
    "DAWN_CAD_STUDIO_REPO_ROOT",
    "DAWN_CAD_STUDIO_DIST",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Platform {
    Linux,
    MacOs,
    Windows,
}

impl Platform {
    pub fn current() -> Self {
        #[cfg(target_os = "macos")]
        {
            Platform::MacOs
        }
        #[cfg(windows)]
        {
            Platform::Windows
        }
        #[cfg(not(any(target_os = "macos", windows)))]
        {
            Platform::Linux
        }
    }

    pub fn path_delimiter(self) -> char {
        match self {
            Platform::Windows => ';',
            _ => ':',
        }
    }

    pub fn binary_name(self) -> &'static str {
        match self {
            Platform::Windows => "dawn-cad-studio.exe",
            _ => "dawn-cad-studio",
        }
    }
}

pub fn backend_binary_name(platform: Platform) -> &'static str {
    platform.binary_name()
}

fn lookup<'a>(env: &'a Environment, key: &str, platform: Platform) -> Option<&'a str> {
    if let Some(value) = env.get(key) {
        return Some(value.as_str());
    }
    if platform == Platform::Windows {
        return env
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(key))
            .map(|(_, value)| value.as_str());
    }
    None
}

fn set_env(env: &mut Environment, key: &str, value: String, platform: Platform) {
    if platform == Platform::Windows {
        let alternatives: Vec<String> = env
            .keys()
            .filter(|name| name.eq_ignore_ascii_case(key) && name.as_str() != key)
            .cloned()
            .collect();
        for alternative in alternatives {
            env.remove(&alternative);
        }
    }
    env.insert(key.to_string(), value);
}

fn remove_env(env: &mut Environment, key: &str, platform: Platform) {
    env.remove(key);
    if platform == Platform::Windows {
        let alternatives: Vec<String> = env
            .keys()
            .filter(|name| name.eq_ignore_ascii_case(key))
            .cloned()
            .collect();
        for alternative in alternatives {
            env.remove(&alternative);
        }
    }
}

fn lexical_normalize(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => result.push(prefix.as_os_str()),
            Component::RootDir => result.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if let Some(Component::Normal(_)) = result.components().last() {
                    result.pop();
                } else if !result.has_root() {
                    result.push("..");
                }
            }
            Component::Normal(part) => result.push(part),
        }
    }
    result
}

fn absolute_normalize(path: &Path) -> PathBuf {
    if path.is_absolute() {
        lexical_normalize(path)
    } else if let Ok(cwd) = std::env::current_dir() {
        lexical_normalize(&cwd.join(path))
    } else {
        lexical_normalize(path)
    }
}

fn resolve_against(base: &Path, candidate: &Path) -> PathBuf {
    if candidate.is_absolute() {
        lexical_normalize(candidate)
    } else {
        lexical_normalize(&base.join(candidate))
    }
}

fn is_file(candidate: &Path) -> bool {
    std::fs::metadata(candidate)
        .map(|metadata| metadata.is_file())
        .unwrap_or(false)
}

fn is_directory(candidate: &Path) -> bool {
    std::fs::metadata(candidate)
        .map(|metadata| metadata.is_dir())
        .unwrap_or(false)
}

pub fn is_executable_file(candidate: &Path, platform: Platform) -> bool {
    let Ok(metadata) = std::fs::metadata(candidate) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if platform != Platform::Windows && metadata.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    let _ = platform;
    true
}

pub fn usable_static_dist(candidate: &Path) -> bool {
    is_directory(candidate) && is_file(&candidate.join("index.html"))
}

/// Bind `127.0.0.1:0` and return the assigned free loopback port.
pub fn pick_free_port() -> io::Result<u16> {
    let listener = TcpListener::bind((TRUSTED_HOST, 0))?;
    Ok(listener.local_addr()?.port())
}

/// A 24-byte base64url token (32 characters), as SPEC §10.2 describes.
pub fn mint_token() -> String {
    let mut bytes = [0u8; TOKEN_BYTES];
    getrandom::getrandom(&mut bytes).expect("OS random source unavailable");
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// A second, independent per-launch secret proving the child owns the port.
pub fn mint_launch_nonce() -> String {
    mint_token()
}

/// The user and system installation directories a desktop session often
/// omits. The list is deliberately data only: no shell is started, no profile
/// or startup file is sourced, and the application environment is otherwise
/// left untouched.
pub fn desktop_path_directories(
    home: Option<&Path>,
    platform: Platform,
    environ: &Environment,
) -> Vec<PathBuf> {
    let mut directories: Vec<PathBuf> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut add = |candidate: PathBuf| {
        let normalized = absolute_normalize(&candidate);
        let display = normalized.to_string_lossy().into_owned();
        let key = if platform == Platform::Windows {
            display.to_ascii_lowercase()
        } else {
            display
        };
        if seen.insert(key) {
            directories.push(normalized);
        }
    };

    if let Some(home) = home {
        add(home.join(".local").join("bin"));
        add(home.join("bin"));
        add(home.join(".opencode").join("bin"));
        add(home.join(".npm-global").join("bin"));
        add(home.join(".bun").join("bin"));
        add(home.join(".volta").join("bin"));
        add(home.join(".nix-profile").join("bin"));
        if platform != Platform::Windows {
            add(home.join(".local").join("share").join("pnpm"));
        }
    }
    if platform == Platform::Windows {
        if let Some(appdata) = lookup(environ, "APPDATA", platform) {
            if !appdata.is_empty() {
                add(PathBuf::from(appdata).join("npm"));
            }
        }
        if let Some(local) = lookup(environ, "LOCALAPPDATA", platform) {
            if !local.is_empty() {
                add(PathBuf::from(local).join("pnpm"));
            }
        }
        if let Some(program_files) = lookup(environ, "ProgramFiles", platform) {
            if !program_files.is_empty() {
                add(PathBuf::from(program_files).join("nodejs"));
            }
        }
    } else {
        if platform == Platform::MacOs {
            add(PathBuf::from("/opt/homebrew/bin"));
        } else {
            add(PathBuf::from("/home/linuxbrew/.linuxbrew/bin"));
        }
        add(PathBuf::from("/nix/var/nix/profiles/default/bin"));
        add(PathBuf::from("/usr/local/bin"));
        add(PathBuf::from("/usr/bin"));
        add(PathBuf::from("/bin"));
        add(PathBuf::from("/snap/bin"));
    }
    directories
}

fn effective_home(environ: &Environment, explicit: Option<&Path>, platform: Platform) -> Option<PathBuf> {
    if let Some(home) = explicit {
        if !home.as_os_str().is_empty() {
            return Some(home.to_path_buf());
        }
    }
    for key in ["HOME", "USERPROFILE"] {
        if let Some(value) = lookup(environ, key, platform) {
            if !value.trim().is_empty() {
                return Some(PathBuf::from(value));
            }
        }
    }
    None
}

/// Append the common installation directories to an environment's PATH.
///
/// Existing entries keep their order, so a deliberate PATH choice still wins.
/// The input environment is never mutated. A missing PATH starts from the
/// common directories only.
pub fn augment_desktop_path(
    environ: &Environment,
    home: Option<&Path>,
    platform: Platform,
) -> Environment {
    let mut result = environ.clone();
    let delimiter = platform.path_delimiter();
    let original = lookup(environ, "PATH", platform).unwrap_or("");
    let mut entries: Vec<String> = original
        .split(delimiter)
        .filter(|entry| !entry.is_empty())
        .map(str::to_string)
        .collect();
    let key_for = |entry: &str| {
        if platform == Platform::Windows {
            entry.to_ascii_lowercase()
        } else {
            entry.to_string()
        }
    };
    let mut seen: HashSet<String> = entries.iter().map(|entry| key_for(entry)).collect();
    let home = effective_home(environ, home, platform);
    for directory in desktop_path_directories(home.as_deref(), platform, environ) {
        let display = directory.to_string_lossy().into_owned();
        let key = key_for(&display);
        if seen.insert(key) {
            entries.push(display);
        }
    }
    set_env(
        &mut result,
        "PATH",
        entries.join(&delimiter.to_string()),
        platform,
    );
    result
}

fn current_exe_name() -> Option<String> {
    std::env::current_exe()
        .ok()
        .and_then(|path| path.file_name().map(|name| name.to_string_lossy().into_owned()))
}

/// True when `DAWN_CAD_CHANNEL=dev` or the executable name marks a dev build.
pub fn is_dev_channel_for(channel: Option<&str>, exe_name: Option<&str>) -> bool {
    if channel == Some("dev") {
        return true;
    }
    if let Some(name) = exe_name {
        let lower = name.to_ascii_lowercase();
        return lower.contains("-dev") || lower.contains("(dev)");
    }
    false
}

pub fn is_dev_channel() -> bool {
    let channel = std::env::var("DAWN_CAD_CHANNEL").ok();
    is_dev_channel_for(channel.as_deref(), current_exe_name().as_deref())
}

fn products_for_directory(environ: &Environment, platform: Platform) -> Option<PathBuf> {
    let home = effective_home(environ, None, platform)?;
    match platform {
        Platform::Windows => {
            if let Some(appdata) = lookup(environ, "APPDATA", platform) {
                if !appdata.trim().is_empty() {
                    return Some(PathBuf::from(appdata));
                }
            }
            Some(home.join("AppData").join("Roaming"))
        }
        Platform::MacOs => Some(home.join("Library").join("Application Support")),
        Platform::Linux => {
            if let Some(xdg) = lookup(environ, "XDG_CONFIG_HOME", platform) {
                if !xdg.trim().is_empty() {
                    return Some(PathBuf::from(xdg));
                }
            }
            Some(home.join(".config"))
        }
    }
}

fn default_app_config_dir(
    environ: &Environment,
    platform: Platform,
    dev_channel: bool,
) -> Option<PathBuf> {
    let base = products_for_directory(environ, platform)?;
    let product = if dev_channel {
        "Dawn CAD (dev)"
    } else {
        "Dawn CAD"
    };
    Some(base.join(product))
}

fn packaged_instructions(candidate: &Path) -> String {
    format!(
        "The bundled backend is missing at {}. Build the desktop package with ui/packaging/linux/build-appimage.sh.",
        candidate.display()
    )
}

fn development_instructions(candidate: &Path) -> String {
    format!(
        "The development backend is not executable at {}. Build it with `cargo build --release -p dawn-cad-studio --features native-geometry` in backend/, or set DAWN_CAD_STUDIO_BACKEND to the binary to use.",
        candidate.display()
    )
}

#[derive(Clone, Debug)]
pub struct ResolvedBackend {
    pub command: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: Environment,
    pub static_dist: PathBuf,
    pub exists: bool,
    pub mode: &'static str,
    pub instructions: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ResolveOptions {
    pub resource_dir: Option<PathBuf>,
    pub env: Environment,
    pub current_exe: Option<PathBuf>,
    pub repo_root: PathBuf,
    pub platform: Platform,
    pub app_config_dir: Option<PathBuf>,
}

impl ResolveOptions {
    pub fn from_process(resource_dir: Option<&Path>) -> Self {
        let env: Environment = std::env::vars().collect();
        let platform = Platform::current();
        let current_exe = std::env::current_exe().ok();
        let exe_name = current_exe
            .as_ref()
            .and_then(|path| path.file_name().map(|name| name.to_string_lossy().into_owned()));
        let channel = lookup(&env, "DAWN_CAD_CHANNEL", platform).map(str::to_string);
        let dev = is_dev_channel_for(channel.as_deref(), exe_name.as_deref());
        let app_config_dir = default_app_config_dir(&env, platform, dev);
        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|ui| ui.parent())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        Self {
            resource_dir: resource_dir.map(Path::to_path_buf),
            env,
            current_exe,
            repo_root,
            platform,
            app_config_dir,
        }
    }
}

/// Resolve the backend program and static UI root using the current process
/// environment, the Tauri resource directory, and the AppImage layout.
pub fn resolve_backend_command(resource_dir: Option<&Path>) -> ResolvedBackend {
    resolve_backend_command_with(ResolveOptions::from_process(resource_dir))
}

/// Resolve the backend program and static UI root with explicit inputs.
///
/// Packaged candidates are checked in order:
///   1. `DAWN_CAD_RESOURCES_DIR` → `<dir>/backend`;
///   2. exe-relative AppImage AppDir (`<exe_dir>/../../resources/backend` or
///      `<exe_dir>/resources/backend`);
///   3. Tauri `resource_dir` → `<resource_dir>/backend`.
/// Development fallback prefers `DAWN_CAD_STUDIO_BACKEND`, then the release
/// and debug `cargo` outputs; the static root is `DAWN_CAD_STUDIO_DIST` when
/// usable, then `<repo_root>/ui/dist`.
pub fn resolve_backend_command_with(options: ResolveOptions) -> ResolvedBackend {
    let platform = options.platform;
    let binary_name = platform.binary_name();
    let exe_name = options
        .current_exe
        .as_ref()
        .and_then(|path| path.file_name().map(|name| name.to_string_lossy().into_owned()));
    let channel = lookup(&options.env, "DAWN_CAD_CHANNEL", platform).map(str::to_string);
    let dev_channel = is_dev_channel_for(channel.as_deref(), exe_name.as_deref());

    let mut candidate_roots: Vec<PathBuf> = Vec::new();
    if let Some(resources) = lookup(&options.env, "DAWN_CAD_RESOURCES_DIR", platform) {
        if !resources.trim().is_empty() {
            candidate_roots.push(absolute_normalize(Path::new(resources.trim())));
        }
    }
    if let Some(exe) = &options.current_exe {
        if let Some(exe_dir) = exe.parent() {
            candidate_roots.push(lexical_normalize(
                &exe_dir.join("..").join("..").join("resources"),
            ));
            candidate_roots.push(lexical_normalize(&exe_dir.join("resources")));
        }
    }
    if let Some(resource_dir) = &options.resource_dir {
        candidate_roots.push(absolute_normalize(resource_dir));
    }

    let mut first_existing_packaged: Option<ResolvedBackend> = None;
    for root in candidate_roots {
        let backend_dir = root.join("backend");
        if !is_directory(&backend_dir) {
            continue;
        }
        let command = backend_dir.join(binary_name);
        let static_dist = backend_dir.join("ui").join("dist");
        let exists = is_executable_file(&command, platform) && usable_static_dist(&static_dist);
        let resolved = ResolvedBackend {
            command: command.clone(),
            args: Vec::new(),
            cwd: backend_dir,
            env: packaged_backend_environment(&root, &options.env, platform),
            static_dist,
            exists,
            mode: "packaged",
            instructions: Some(packaged_instructions(&command)),
        };
        if exists {
            return apply_dev_data_dir(resolved, &options, dev_channel);
        }
        if first_existing_packaged.is_none() {
            first_existing_packaged = Some(resolved);
        }
    }
    if let Some(resolved) = first_existing_packaged {
        return apply_dev_data_dir(resolved, &options, dev_channel);
    }

    // Development fallback.
    let ui_root = options.repo_root.join("ui");
    let explicit = lookup(&options.env, "DAWN_CAD_STUDIO_BACKEND", platform)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| resolve_against(&ui_root, Path::new(value)));

    let (command, mode) = if let Some(explicit) = explicit {
        (explicit, "development-override")
    } else {
        let release = options
            .repo_root
            .join("backend")
            .join("target")
            .join("release")
            .join(binary_name);
        if is_executable_file(&release, platform) {
            (release, "development-release")
        } else {
            let debug = options
                .repo_root
                .join("backend")
                .join("target")
                .join("debug")
                .join(binary_name);
            (debug, "development-debug")
        }
    };

    let env_dist = lookup(&options.env, "DAWN_CAD_STUDIO_DIST", platform)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| resolve_against(&options.repo_root, Path::new(value)));
    let static_dist = match env_dist {
        Some(candidate) if usable_static_dist(&candidate) => candidate,
        _ => ui_root.join("dist"),
    };

    let mut dev_env = options.env.clone();
    let credential_unset = lookup(&dev_env, CREDENTIAL_STORE_ENV, platform)
        .map(|value| value.trim().is_empty())
        .unwrap_or(true);
    if credential_unset {
        set_env(
            &mut dev_env,
            CREDENTIAL_STORE_ENV,
            "auto".to_string(),
            platform,
        );
    }
    let home = effective_home(&options.env, None, platform);
    let dev_env = augment_desktop_path(&dev_env, home.as_deref(), platform);

    let command_exists = is_executable_file(&command, platform);
    let dist_exists = usable_static_dist(&static_dist);
    let exists = command_exists && dist_exists;
    let instructions = if exists {
        None
    } else if !command_exists {
        Some(development_instructions(&command))
    } else {
        Some(format!(
            "The development UI is not built at {}. Run `npm run build` in ui/.",
            static_dist.display()
        ))
    };
    let resolved = ResolvedBackend {
        command,
        args: Vec::new(),
        cwd: options.repo_root.clone(),
        env: dev_env,
        static_dist,
        exists,
        mode,
        instructions,
    };
    apply_dev_data_dir(resolved, &options, dev_channel)
}

fn apply_dev_data_dir(
    mut resolved: ResolvedBackend,
    options: &ResolveOptions,
    dev_channel: bool,
) -> ResolvedBackend {
    if !dev_channel {
        return resolved;
    }
    let platform = options.platform;
    let existing = lookup(&resolved.env, "DAWN_CAD_STUDIO_DATA_DIR", platform)
        .map(str::trim)
        .unwrap_or("");
    if !existing.is_empty() {
        return resolved;
    }
    if let Some(config_dir) = &options.app_config_dir {
        let data_dir = config_dir.join("studio-data");
        set_env(
            &mut resolved.env,
            "DAWN_CAD_STUDIO_DATA_DIR",
            data_dir.to_string_lossy().into_owned(),
            platform,
        );
    }
    resolved
}

fn join_nonempty(platform: Platform, parts: &[Option<String>]) -> String {
    let delimiter = platform.path_delimiter().to_string();
    let mut entries: Vec<String> = Vec::new();
    for part in parts {
        if let Some(value) = part {
            if !value.is_empty() {
                entries.push(value.clone());
            }
        }
    }
    entries.join(&delimiter)
}

/// The packaged environment: native-only, with the bundled OCCT directory and
/// the FreeCAD adapter reachable from the child. Development overrides are
/// removed so a stale shell variable cannot select a Python worker or a
/// different UI bundle in a packaged launch.
pub fn packaged_backend_environment(
    resources_root: &Path,
    environ: &Environment,
    platform: Platform,
) -> Environment {
    let mut env = environ.clone();
    for key in PACKAGED_ENV_KEYS_TO_REMOVE {
        remove_env(&mut env, key, platform);
    }
    let backend_dir = resources_root.join("backend");
    let lib_dir = backend_dir.join("lib");
    if platform == Platform::Linux && is_directory(&lib_dir) {
        let existing = lookup(&env, "LD_LIBRARY_PATH", platform)
            .unwrap_or("")
            .to_string();
        let combined = join_nonempty(
            platform,
            &[
                Some(lib_dir.to_string_lossy().into_owned()),
                if existing.is_empty() {
                    None
                } else {
                    Some(existing)
                },
            ],
        );
        set_env(&mut env, "LD_LIBRARY_PATH", combined, platform);
    } else if platform == Platform::Windows {
        let existing = lookup(&env, "PATH", platform).unwrap_or("").to_string();
        let combined = join_nonempty(
            platform,
            &[
                Some(backend_dir.to_string_lossy().into_owned()),
                if is_directory(&lib_dir) {
                    Some(lib_dir.to_string_lossy().into_owned())
                } else {
                    None
                },
                if existing.is_empty() {
                    None
                } else {
                    Some(existing)
                },
            ],
        );
        set_env(&mut env, "PATH", combined, platform);
    }
    let adapter_src = backend_dir.join("adapters").join("freecad").join("src");
    if is_directory(&adapter_src) {
        set_env(
            &mut env,
            "DAWN_CAD_FREECAD_SYS_PATH",
            adapter_src.to_string_lossy().into_owned(),
            platform,
        );
    }
    let credential_unset = lookup(&env, CREDENTIAL_STORE_ENV, platform)
        .map(|value| value.trim().is_empty())
        .unwrap_or(true);
    if credential_unset {
        set_env(
            &mut env,
            CREDENTIAL_STORE_ENV,
            "auto".to_string(),
            platform,
        );
    }
    let home = effective_home(&env, None, platform);
    augment_desktop_path(&env, home.as_deref(), platform)
}

pub fn development_backend_override(
    environ: &Environment,
    base_dir: &Path,
    platform: Platform,
) -> Option<PathBuf> {
    let explicit = lookup(environ, "DAWN_CAD_STUDIO_BACKEND", platform)
        .map(str::trim)
        .filter(|value| !value.is_empty())?;
    Some(resolve_against(base_dir, Path::new(explicit)))
}

#[derive(Clone, Debug)]
pub struct BackendInvocation {
    pub command: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: Environment,
    pub port: u16,
    pub token: String,
    pub nonce: Option<String>,
    pub static_dist: Option<PathBuf>,
}

/// Build the backend argv and environment.
///
/// Secrets travel in the environment only: `argv` is visible to every process
/// on the machine and often lands in diagnostics. Existing token/nonce values
/// are replaced, never appended.
#[allow(clippy::too_many_arguments)]
pub fn build_backend_invocation(
    command: &Path,
    args: &[String],
    cwd: &Path,
    env: &Environment,
    port: u16,
    token: &str,
    nonce: Option<&str>,
    static_dist: Option<&Path>,
) -> Result<BackendInvocation, String> {
    if command.as_os_str().is_empty() {
        return Err("the backend command is missing".to_string());
    }
    if port == 0 {
        return Err("the backend port is not a valid TCP port".to_string());
    }
    if token.len() < 16
        || token.len() > 128
        || token.chars().any(|ch| ch.is_whitespace())
    {
        return Err("the backend token is not valid".to_string());
    }
    let mut full_args: Vec<String> = args.to_vec();
    full_args.push("--host".to_string());
    full_args.push(TRUSTED_HOST.to_string());
    full_args.push("--port".to_string());
    full_args.push(port.to_string());
    if let Some(dist) = static_dist {
        full_args.push(STATIC_DIST_FLAG.to_string());
        full_args.push(dist.to_string_lossy().into_owned());
    }
    let mut child_env = env.clone();
    child_env.insert(TOKEN_ENV.to_string(), token.to_string());
    let active_nonce = nonce.filter(|value| !value.is_empty());
    if let Some(value) = active_nonce {
        child_env.insert(LAUNCH_NONCE_ENV.to_string(), value.to_string());
    } else {
        child_env.remove(LAUNCH_NONCE_ENV);
    }
    Ok(BackendInvocation {
        command: command.to_path_buf(),
        args: full_args,
        cwd: cwd.to_path_buf(),
        env: child_env,
        port,
        token: token.to_string(),
        nonce: active_nonce.map(str::to_string),
        static_dist: static_dist.map(Path::to_path_buf),
    })
}

struct RawHttpResponse {
    status: u16,
    headers: BTreeMap<String, String>,
    body: Vec<u8>,
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn parse_response_head(head: &[u8]) -> Result<(u16, BTreeMap<String, String>), String> {
    let text = String::from_utf8_lossy(head);
    let mut lines = text.split('\n');
    let status_line = lines.next().ok_or_else(|| "empty HTTP response".to_string())?;
    let status_line = status_line.trim_end_matches('\r');
    let mut parts = status_line.split_whitespace();
    let version = parts.next().unwrap_or("");
    if !version.starts_with("HTTP/") {
        return Err("malformed HTTP status line".to_string());
    }
    let status = parts
        .next()
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| "malformed HTTP status code".to_string())?;
    let mut headers: BTreeMap<String, String> = BTreeMap::new();
    for line in lines {
        let line = line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        let name = name.trim().to_ascii_lowercase();
        let value = value.trim().to_string();
        if let Some(existing) = headers.get_mut(&name) {
            existing.push_str(", ");
            existing.push_str(&value);
        } else {
            headers.insert(name, value);
        }
    }
    Ok((status, headers))
}

fn is_chunked(headers: &BTreeMap<String, String>) -> bool {
    headers
        .get("transfer-encoding")
        .map(|value| {
            value
                .split(',')
                .any(|part| part.trim().eq_ignore_ascii_case("chunked"))
        })
        .unwrap_or(false)
}

fn content_length(headers: &BTreeMap<String, String>) -> Result<Option<usize>, String> {
    match headers.get("content-length") {
        None => Ok(None),
        Some(value) => value
            .trim()
            .parse::<usize>()
            .map(Some)
            .map_err(|_| "invalid Content-Length".to_string()),
    }
}

/// Decode an HTTP/1.1 chunked body. `Ok(None)` means more bytes are needed.
fn decode_chunked(bytes: &[u8]) -> Result<Option<Vec<u8>>, String> {
    let mut decoded = Vec::new();
    let mut position = 0;
    loop {
        let Some(relative_end) = find_subslice(&bytes[position..], b"\r\n") else {
            return Ok(None);
        };
        let line_end = position + relative_end;
        let line = std::str::from_utf8(&bytes[position..line_end])
            .map_err(|_| "invalid chunk header".to_string())?;
        let size_text = line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_text, 16)
            .map_err(|_| "invalid chunk size".to_string())?;
        position = line_end + 2;
        if size == 0 {
            if bytes.len() >= position + 2 && &bytes[position..position + 2] == b"\r\n" {
                return Ok(Some(decoded));
            }
            if find_subslice(&bytes[position..], b"\r\n\r\n").is_some() {
                return Ok(Some(decoded));
            }
            return Ok(None);
        }
        if bytes.len() < position + size + 2 {
            return Ok(None);
        }
        decoded.extend_from_slice(&bytes[position..position + size]);
        position += size;
        if &bytes[position..position + 2] != b"\r\n" {
            return Err("malformed chunk terminator".to_string());
        }
        position += 2;
    }
}

fn read_http_response(stream: &mut TcpStream, max_bytes: usize) -> Result<RawHttpResponse, String> {
    let mut buffer: Vec<u8> = Vec::new();
    let mut header_bounds: Option<(usize, usize)> = None;
    let mut chunk = [0u8; 4096];
    loop {
        let read = match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => count,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error.to_string()),
        };
        buffer.extend_from_slice(&chunk[..read]);
        if buffer.len() > max_bytes {
            return Err("oversized health response".to_string());
        }
        if header_bounds.is_none() {
            if let Some(index) = find_subslice(&buffer, b"\r\n\r\n") {
                header_bounds = Some((index, 4));
            } else if let Some(index) = find_subslice(&buffer, b"\n\n") {
                header_bounds = Some((index, 2));
            }
        }
        if let Some((index, separator)) = header_bounds {
            let (_, headers) = parse_response_head(&buffer[..index])?;
            let body = &buffer[index + separator..];
            let complete = if is_chunked(&headers) {
                decode_chunked(body)?.is_some()
            } else if let Some(length) = content_length(&headers)? {
                body.len() >= length
            } else {
                false
            };
            if complete {
                break;
            }
        }
    }
    let Some((index, separator)) = header_bounds else {
        return Err("malformed HTTP response".to_string());
    };
    let (status, headers) = parse_response_head(&buffer[..index])?;
    let body_bytes = &buffer[index + separator..];
    let body = if is_chunked(&headers) {
        decode_chunked(body_bytes)?.ok_or_else(|| "incomplete chunked body".to_string())?
    } else if let Some(length) = content_length(&headers)? {
        if body_bytes.len() < length {
            return Err("incomplete HTTP body".to_string());
        }
        body_bytes[..length].to_vec()
    } else {
        body_bytes.to_vec()
    };
    Ok(RawHttpResponse {
        status,
        headers,
        body,
    })
}

fn probe_health(port: u16, timeout: Duration) -> Result<RawHttpResponse, String> {
    let address: SocketAddr = ([127, 0, 0, 1], port).into();
    let mut stream =
        TcpStream::connect_timeout(&address, timeout).map_err(|error| error.to_string())?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let request = format!(
        "GET {HEALTH_PATH} HTTP/1.1\r\nHost: {TRUSTED_HOST}:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|error| error.to_string())?;
    let _ = stream.flush();
    read_http_response(&mut stream, 1024 * 1024)
}

struct BackendProcessInner {
    command: PathBuf,
    args: Vec<String>,
    cwd: PathBuf,
    env: Environment,
    port: u16,
    token: String,
    nonce: Option<String>,
    require_launch_nonce: bool,
    logger: Option<crate::backend_log::RotatingLog>,
    child: Mutex<Option<Child>>,
    exited: AtomicBool,
    exit_code: Mutex<Option<i32>>,
    exit_signal: Mutex<Option<i32>>,
    spawn_error: Mutex<Option<String>>,
    ready: AtomicBool,
    expected: AtomicBool,
    started: AtomicBool,
    shutdown_started: AtomicBool,
    monitor_started: AtomicBool,
    on_unexpected_exit: Mutex<Option<Box<dyn Fn(Option<i32>, Option<i32>) + Send + Sync>>>,
}

impl BackendProcessInner {
    fn poll_exit(&self) -> bool {
        if self.exited.load(Ordering::SeqCst) {
            return true;
        }
        let mut guard = match self.child.lock() {
            Ok(guard) => guard,
            Err(_) => return self.exited.load(Ordering::SeqCst),
        };
        let Some(child) = guard.as_mut() else {
            return false;
        };
        match child.try_wait() {
            Ok(Some(status)) => {
                let code = status.code();
                let signal = exit_signal(&status);
                drop(guard);
                if let Ok(mut slot) = self.exit_code.lock() {
                    *slot = code;
                }
                if let Ok(mut slot) = self.exit_signal.lock() {
                    *slot = signal;
                }
                self.exited.store(true, Ordering::SeqCst);
                true
            }
            Ok(None) => false,
            Err(error) => {
                drop(guard);
                if let Ok(mut slot) = self.spawn_error.lock() {
                    *slot = Some(error.to_string());
                }
                self.exited.store(true, Ordering::SeqCst);
                true
            }
        }
    }

    fn exit_error_message(&self) -> String {
        let cause = if let Some(error) = self
            .spawn_error
            .lock()
            .ok()
            .and_then(|slot| slot.clone())
        {
            error
        } else {
            let code = self
                .exit_code
                .lock()
                .ok()
                .and_then(|slot| *slot)
                .map(|value| value.to_string())
                .unwrap_or_else(|| "null".to_string());
            let signal = self
                .exit_signal
                .lock()
                .ok()
                .and_then(|slot| *slot)
                .map(|value| value.to_string())
                .unwrap_or_else(|| "null".to_string());
            format!("exit={code} signal={signal}")
        };
        format!("the backend exited before reporting health ({cause})")
    }
}

fn exit_signal(status: &std::process::ExitStatus) -> Option<i32> {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        status.signal()
    }
    #[cfg(not(unix))]
    {
        let _ = status;
        None
    }
}

fn spawn_reader<R: Read + Send + 'static>(mut reader: R, logger: Option<crate::backend_log::RotatingLog>) {
    let _ = std::thread::Builder::new()
        .name("dawncad-backend-log".into())
        .spawn(move || {
            let mut buffer = [0u8; 8192];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(read) => {
                        if let Some(log) = &logger {
                            let chunk = String::from_utf8_lossy(&buffer[..read]);
                            log.write(&chunk);
                        }
                    }
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        });
}

fn start_monitor(inner: &Arc<BackendProcessInner>) {
    if inner.monitor_started.swap(true, Ordering::SeqCst) {
        return;
    }
    let weak: Weak<BackendProcessInner> = Arc::downgrade(inner);
    let _ = std::thread::Builder::new()
        .name("dawncad-backend-monitor".into())
        .spawn(move || loop {
            let Some(inner) = weak.upgrade() else {
                break;
            };
            if inner.expected.load(Ordering::SeqCst)
                || inner.shutdown_started.load(Ordering::SeqCst)
            {
                break;
            }
            if inner.poll_exit() {
                if inner.ready.load(Ordering::SeqCst) && !inner.expected.load(Ordering::SeqCst) {
                    let callback = inner
                        .on_unexpected_exit
                        .lock()
                        .ok()
                        .and_then(|mut slot| slot.take());
                    if let Some(callback) = callback {
                        let code = inner.exit_code.lock().ok().and_then(|slot| *slot);
                        let signal = inner.exit_signal.lock().ok().and_then(|slot| *slot);
                        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            callback(code, signal)
                        }));
                    }
                }
                break;
            }
            std::thread::sleep(Duration::from_millis(150));
        });
}

/// The backend process and its readiness probe.
pub struct BackendProcess {
    inner: Arc<BackendProcessInner>,
}

impl BackendProcess {
    pub fn new(
        invocation: BackendInvocation,
        require_launch_nonce: bool,
        logger: Option<crate::backend_log::RotatingLog>,
    ) -> Self {
        let require_launch_nonce = require_launch_nonce && invocation.nonce.is_some();
        Self {
            inner: Arc::new(BackendProcessInner {
                command: invocation.command,
                args: invocation.args,
                cwd: invocation.cwd,
                env: invocation.env,
                port: invocation.port,
                token: invocation.token,
                nonce: invocation.nonce,
                require_launch_nonce,
                logger,
                child: Mutex::new(None),
                exited: AtomicBool::new(false),
                exit_code: Mutex::new(None),
                exit_signal: Mutex::new(None),
                spawn_error: Mutex::new(None),
                ready: AtomicBool::new(false),
                expected: AtomicBool::new(false),
                started: AtomicBool::new(false),
                shutdown_started: AtomicBool::new(false),
                monitor_started: AtomicBool::new(false),
                on_unexpected_exit: Mutex::new(None),
            }),
        }
    }

    pub fn port(&self) -> u16 {
        self.inner.port
    }

    pub fn token(&self) -> &str {
        &self.inner.token
    }

    pub fn ready(&self) -> bool {
        self.inner.ready.load(Ordering::SeqCst)
    }

    pub fn exited(&self) -> bool {
        self.inner.poll_exit()
    }

    pub fn set_on_unexpected_exit<F>(&self, callback: F)
    where
        F: Fn(Option<i32>, Option<i32>) + Send + Sync + 'static,
    {
        if let Ok(mut slot) = self.inner.on_unexpected_exit.lock() {
            *slot = Some(Box::new(callback));
        }
    }

    pub fn start(&self) {
        if self.inner.started.swap(true, Ordering::SeqCst) {
            return;
        }
        let mut command = Command::new(&self.inner.command);
        command
            .args(&self.inner.args)
            .current_dir(&self.inner.cwd)
            .env_clear()
            .envs(&self.inner.env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(target_os = "linux")]
        {
            use std::os::unix::process::CommandExt;
            // If the desktop shell is killed abruptly (even SIGKILL), the kernel
            // sends SIGTERM to the backend so no orphan listener survives.
            unsafe {
                command.pre_exec(|| {
                    if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) != 0 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        match command.spawn() {
            Ok(mut child) => {
                if let Some(stdout) = child.stdout.take() {
                    spawn_reader(stdout, self.inner.logger.clone());
                }
                if let Some(stderr) = child.stderr.take() {
                    spawn_reader(stderr, self.inner.logger.clone());
                }
                if let Ok(mut slot) = self.inner.child.lock() {
                    *slot = Some(child);
                }
                start_monitor(&self.inner);
            }
            Err(error) => {
                if let Ok(mut slot) = self.inner.spawn_error.lock() {
                    *slot = Some(error.to_string());
                }
                self.inner.exited.store(true, Ordering::SeqCst);
            }
        }
    }

    pub fn health_url(&self) -> String {
        format!("http://{TRUSTED_HOST}:{}{HEALTH_PATH}", self.inner.port)
    }

    /// Poll `/api/studio/health` until it returns HTTP 200, JSON `status: ok`,
    /// and the launch-nonce echo, or the deadline expires. Fails fast if the
    /// child exits early.
    pub fn wait_for_health(&self, timeout: Duration) -> Result<Value, String> {
        let deadline = Instant::now() + timeout;
        loop {
            if self.inner.poll_exit() {
                return Err(self.inner.exit_error_message());
            }
            if Instant::now() >= deadline {
                break;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let request_timeout = remaining
                .min(Duration::from_millis(HEALTH_REQUEST_TIMEOUT_MS))
                .max(Duration::from_millis(1));
            if let Ok(response) = probe_health(self.inner.port, request_timeout) {
                if response.status == 200 {
                    if let Ok(payload) = serde_json::from_slice::<Value>(&response.body) {
                        if payload.get("status").and_then(Value::as_str) == Some("ok") {
                            let nonce_ok = if self.inner.require_launch_nonce {
                                let expected = self.inner.nonce.as_deref();
                                let echoed = response
                                    .headers
                                    .get(LAUNCH_NONCE_HEADER)
                                    .map(String::as_str);
                                expected.is_some() && echoed == expected
                            } else {
                                true
                            };
                            if nonce_ok {
                                self.inner.ready.store(true, Ordering::SeqCst);
                                return Ok(payload);
                            }
                            // A health response without our nonce came from
                            // another process already listening on this port.
                            // Keep probing until the deadline; a hostile
                            // responder cannot complete readiness.
                        }
                    }
                }
            }
            if self.inner.poll_exit() {
                return Err(self.inner.exit_error_message());
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            std::thread::sleep(remaining.min(Duration::from_millis(READINESS_POLL_MS)));
        }
        Err(format!(
            "the backend did not respond within {} s (port={})",
            timeout.as_secs_f64().round() as u64,
            self.inner.port
        ))
    }

    /// Idempotent SIGTERM → up to 3 s grace poll → SIGKILL on Unix
    /// (`child.kill()` on Windows). Also called from `Drop`.
    pub fn shutdown(&self) {
        self.shutdown_with_grace(Duration::from_millis(SHUTDOWN_GRACE_MS));
    }

    pub fn shutdown_with_grace(&self, grace: Duration) {
        self.inner.expected.store(true, Ordering::SeqCst);
        if self.inner.shutdown_started.swap(true, Ordering::SeqCst) {
            return;
        }
        if self.inner.exited.load(Ordering::SeqCst) {
            return;
        }
        let pid = {
            let Ok(guard) = self.inner.child.lock() else {
                return;
            };
            match guard.as_ref() {
                Some(child) => child.id(),
                None => return,
            }
        };

        #[cfg(unix)]
        {
            unsafe {
                libc::kill(pid as i32, libc::SIGTERM);
            }
        }
        #[cfg(windows)]
        {
            if let Ok(mut guard) = self.inner.child.lock() {
                if let Some(child) = guard.as_mut() {
                    let _ = child.kill();
                }
            }
        }

        let deadline = Instant::now() + grace;
        loop {
            if self.inner.poll_exit() {
                return;
            }
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            std::thread::sleep((deadline - now).min(Duration::from_millis(25)));
        }

        #[cfg(unix)]
        {
            unsafe {
                libc::kill(pid as i32, libc::SIGKILL);
            }
        }
        #[cfg(windows)]
        {
            if let Ok(mut guard) = self.inner.child.lock() {
                if let Some(child) = guard.as_mut() {
                    let _ = child.kill();
                }
            }
        }

        let reap_deadline = Instant::now() + Duration::from_secs(1);
        while Instant::now() < reap_deadline {
            if self.inner.poll_exit() {
                return;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        if let Ok(mut guard) = self.inner.child.lock() {
            if let Some(child) = guard.as_mut() {
                let _ = child.wait();
            }
        }
        self.inner.exited.store(true, Ordering::SeqCst);
    }
}

impl Drop for BackendProcess {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::AtomicBool;
    use std::sync::Arc;

    static TEST_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let id = TEST_COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "dawn-cad-launcher-test-{label}-{}-{}-{}",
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

    fn make_executable(path: &Path) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("parent dir");
        }
        fs::write(path, b"#!/bin/sh\nexit 0\n").expect("write executable");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).expect("chmod");
        }
    }

    fn write_file(path: &Path, contents: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("parent dir");
        }
        fs::write(path, contents).expect("write file");
    }

    fn env_of(pairs: &[(&str, &str)]) -> Environment {
        pairs
            .iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn mint_token_and_nonce_are_24_byte_base64url_secrets() {
        let token = mint_token();
        let nonce = mint_launch_nonce();
        assert_eq!(token.len(), 32);
        assert_eq!(nonce.len(), 32);
        assert_ne!(token, nonce);
        for value in [&token, &nonce] {
            assert!(value
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_'));
            assert!(crate::security::validate_token(value));
        }
        assert_ne!(mint_token(), mint_token());
    }

    #[test]
    fn pick_free_port_returns_a_usable_loopback_port() {
        let port = pick_free_port().expect("free port");
        assert!(port >= 1);
        assert!(TcpListener::bind((TRUSTED_HOST, port)).is_ok());
    }

    #[test]
    fn desktop_path_augmentation_preserves_precedence_and_avoids_duplicates() {
        let environ = env_of(&[
            ("PATH", "/custom/bin:/usr/bin"),
            ("HOME", "/home/synthetic-desktop"),
            (
                "XDG_DATA_HOME",
                "/home/synthetic-desktop/.local/share",
            ),
            ("CODEX_HOME", "/home/synthetic-desktop/.codex"),
            ("CLAUDE_CONFIG_DIR", "/home/synthetic-desktop/.claude"),
        ]);
        let augmented = augment_desktop_path(
            &environ,
            Some(Path::new("/home/synthetic-desktop")),
            Platform::Linux,
        );
        let entries: Vec<&str> = augmented["PATH"].split(':').collect();
        assert_eq!(&entries[..2], &["/custom/bin", "/usr/bin"]);
        assert_eq!(entries.iter().filter(|entry| **entry == "/usr/bin").count(), 1);
        for expected in [
            "/home/synthetic-desktop/.local/bin",
            "/home/synthetic-desktop/.npm-global/bin",
            "/usr/local/bin",
            "/home/linuxbrew/.linuxbrew/bin",
        ] {
            assert!(entries.contains(&expected), "{expected} missing");
        }
        assert_eq!(augmented["HOME"], "/home/synthetic-desktop");
        assert_eq!(augmented["XDG_DATA_HOME"], "/home/synthetic-desktop/.local/share");
        assert_eq!(augmented["CODEX_HOME"], "/home/synthetic-desktop/.codex");
        assert_eq!(augmented["CLAUDE_CONFIG_DIR"], "/home/synthetic-desktop/.claude");
        assert_eq!(environ["PATH"], "/custom/bin:/usr/bin");
        assert!(!augmented.contains_key("SHELL"));
        assert!(!augmented.contains_key("BASH_ENV"));
        assert!(!augmented.contains_key("ENV"));
        assert!(!desktop_path_directories(
            Some(Path::new("/home/synthetic-desktop")),
            Platform::Linux,
            &environ
        )
        .is_empty());
    }

    #[test]
    fn is_dev_channel_checks_env_and_executable_name() {
        assert!(is_dev_channel_for(Some("dev"), None));
        assert!(!is_dev_channel_for(Some("prod"), Some("dawn-cad-studio")));
        assert!(is_dev_channel_for(None, Some("Dawn CAD (dev)")));
        assert!(is_dev_channel_for(None, Some("dawn-cad-dev")));
        assert!(is_dev_channel_for(None, Some("dawn-cad-dev.exe")));
        assert!(!is_dev_channel_for(None, Some("dawn-cad-studio")));
        assert!(!is_dev_channel_for(None, None));
    }

    #[test]
    fn packaged_resolution_uses_resources_dir_and_strips_dev_overrides() {
        let root = temp_dir("packaged");
        let resources = root.join("resources");
        let backend_dir = resources.join("backend");
        make_executable(&backend_dir.join("dawn-cad-studio"));
        write_file(
            &backend_dir.join("ui").join("dist").join("index.html"),
            "<!doctype html><html></html>",
        );
        make_executable(
            &backend_dir
                .join("adapters")
                .join("freecad")
                .join("src")
                .join("dawn_cad_agent_freecad")
                .join("__init__.py"),
        );
        fs::create_dir_all(backend_dir.join("lib")).unwrap();

        let env = env_of(&[
            ("DAWN_CAD_RESOURCES_DIR", resources.to_str().unwrap()),
            ("PATH", "/usr/bin"),
            ("LD_LIBRARY_PATH", "/host/lib"),
            ("DAWN_CAD_STUDIO_GEOMETRY_WORKER", "python"),
            ("DAWN_CAD_STUDIO_DIST", "/host/dist"),
            ("PYTHONPATH", "/host/python"),
        ]);
        let options = ResolveOptions {
            resource_dir: None,
            env,
            current_exe: None,
            repo_root: root.join("repo"),
            platform: Platform::Linux,
            app_config_dir: None,
        };
        let resolved = resolve_backend_command_with(options);
        assert!(resolved.exists);
        assert_eq!(resolved.mode, "packaged");
        assert_eq!(resolved.command, backend_dir.join("dawn-cad-studio"));
        assert_eq!(resolved.static_dist, backend_dir.join("ui").join("dist"));
        assert!(!resolved.env.contains_key("DAWN_CAD_STUDIO_GEOMETRY_WORKER"));
        assert!(!resolved.env.contains_key("DAWN_CAD_STUDIO_DIST"));
        assert!(!resolved.env.contains_key("PYTHONPATH"));
        assert_eq!(
            resolved.env["LD_LIBRARY_PATH"],
            format!("{}:/host/lib", backend_dir.join("lib").display())
        );
        assert_eq!(
            resolved.env["DAWN_CAD_FREECAD_SYS_PATH"],
            backend_dir
                .join("adapters")
                .join("freecad")
                .join("src")
                .display()
                .to_string()
        );
        assert_eq!(resolved.env["DAWN_CAD_STUDIO_CREDENTIAL_STORE"], "auto");

        let overridden = resolve_backend_command_with(ResolveOptions {
            resource_dir: None,
            env: env_of(&[
                ("DAWN_CAD_RESOURCES_DIR", resources.to_str().unwrap()),
                ("PATH", "/usr/bin"),
                ("DAWN_CAD_STUDIO_CREDENTIAL_STORE", "file"),
            ]),
            current_exe: None,
            repo_root: root.join("repo"),
            platform: Platform::Linux,
            app_config_dir: None,
        });
        assert_eq!(
            overridden.env["DAWN_CAD_STUDIO_CREDENTIAL_STORE"],
            "file"
        );
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn exe_relative_appimage_layout_and_tauri_resource_dir_resolve_packaged() {
        let root = temp_dir("appdir");
        let appdir = root.join("AppDir");
        let exe = appdir.join("usr").join("bin").join("dawn-cad-dev");
        make_executable(&exe);
        let backend_dir = appdir.join("resources").join("backend");
        make_executable(&backend_dir.join("dawn-cad-studio"));
        write_file(
            &backend_dir.join("ui").join("dist").join("index.html"),
            "<!doctype html>",
        );
        let options = ResolveOptions {
            resource_dir: None,
            env: env_of(&[("PATH", "/usr/bin")]),
            current_exe: Some(exe),
            repo_root: root.join("repo"),
            platform: Platform::Linux,
            app_config_dir: None,
        };
        let resolved = resolve_backend_command_with(options);
        assert!(resolved.exists);
        assert_eq!(resolved.mode, "packaged");
        assert_eq!(resolved.command, backend_dir.join("dawn-cad-studio"));

        // Tauri resource_dir fallback.
        let resources = root.join("tauri-resources");
        let tauri_backend = resources.join("backend");
        make_executable(&tauri_backend.join("dawn-cad-studio"));
        write_file(
            &tauri_backend.join("ui").join("dist").join("index.html"),
            "<!doctype html>",
        );
        let resolved = resolve_backend_command_with(ResolveOptions {
            resource_dir: Some(resources),
            env: env_of(&[("PATH", "/usr/bin")]),
            current_exe: Some(root.join("elsewhere").join("dawn-cad-tauri")),
            repo_root: root.join("repo"),
            platform: Platform::Linux,
            app_config_dir: None,
        });
        assert!(resolved.exists);
        assert_eq!(resolved.mode, "packaged");
        assert_eq!(resolved.command, tauri_backend.join("dawn-cad-studio"));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn development_fallback_prefers_release_and_resolves_override_against_ui() {
        let root = temp_dir("dev");
        let repo = root.join("repo");
        make_executable(&repo.join("backend").join("target").join("release").join("dawn-cad-studio"));
        make_executable(&repo.join("backend").join("target").join("debug").join("dawn-cad-studio"));
        write_file(
            &repo.join("ui").join("dist").join("index.html"),
            "<!doctype html><html></html>",
        );
        let resolved = resolve_backend_command_with(ResolveOptions {
            resource_dir: Some(root.join("resources-missing")),
            env: Environment::new(),
            current_exe: None,
            repo_root: repo.clone(),
            platform: Platform::Linux,
            app_config_dir: None,
        });
        assert!(resolved.exists);
        assert_eq!(resolved.mode, "development-release");
        assert_eq!(
            resolved.command,
            repo.join("backend").join("target").join("release").join("dawn-cad-studio")
        );
        assert_eq!(resolved.static_dist, repo.join("ui").join("dist"));

        let environ = env_of(&[(
            "DAWN_CAD_STUDIO_BACKEND",
            "../backend/target/release/dawn-cad-studio",
        )]);
        let base = repo.join("ui");
        assert_eq!(
            development_backend_override(&environ, &base, Platform::Linux),
            Some(
                repo.join("backend")
                    .join("target")
                    .join("release")
                    .join("dawn-cad-studio")
            )
        );
        let override_resolved = resolve_backend_command_with(ResolveOptions {
            resource_dir: None,
            env: environ,
            current_exe: None,
            repo_root: repo.clone(),
            platform: Platform::Linux,
            app_config_dir: None,
        });
        assert!(override_resolved.exists);
        assert_eq!(override_resolved.mode, "development-override");
        assert_eq!(
            override_resolved.command,
            repo.join("backend").join("target").join("release").join("dawn-cad-studio")
        );
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn missing_development_artifacts_report_actionable_instructions() {
        let root = temp_dir("missing");
        let resolved = resolve_backend_command_with(ResolveOptions {
            resource_dir: Some(root.join("resources-missing")),
            env: Environment::new(),
            current_exe: None,
            repo_root: root.join("repo"),
            platform: Platform::Linux,
            app_config_dir: None,
        });
        assert!(!resolved.exists);
        let instructions = resolved.instructions.unwrap_or_default();
        assert!(
            instructions.contains("cargo build") || instructions.contains("npm run build"),
            "{instructions}"
        );
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn dev_channel_sets_isolated_data_directory_only_when_unset() {
        let root = temp_dir("devdata");
        let repo = root.join("repo");
        make_executable(&repo.join("backend").join("target").join("release").join("dawn-cad-studio"));
        write_file(
            &repo.join("ui").join("dist").join("index.html"),
            "<!doctype html>",
        );
        let config_dir = root.join("Dawn CAD (dev)");
        let resolved = resolve_backend_command_with(ResolveOptions {
            resource_dir: None,
            env: env_of(&[("DAWN_CAD_CHANNEL", "dev"), ("PATH", "/usr/bin")]),
            current_exe: None,
            repo_root: repo.clone(),
            platform: Platform::Linux,
            app_config_dir: Some(config_dir.clone()),
        });
        assert_eq!(
            resolved.env["DAWN_CAD_STUDIO_DATA_DIR"],
            config_dir.join("studio-data").to_string_lossy()
        );

        let explicit = resolve_backend_command_with(ResolveOptions {
            resource_dir: None,
            env: env_of(&[
                ("DAWN_CAD_CHANNEL", "dev"),
                ("DAWN_CAD_STUDIO_DATA_DIR", "/custom/data"),
                ("PATH", "/usr/bin"),
            ]),
            current_exe: None,
            repo_root: repo.clone(),
            platform: Platform::Linux,
            app_config_dir: Some(config_dir),
        });
        assert_eq!(explicit.env["DAWN_CAD_STUDIO_DATA_DIR"], "/custom/data");

        let prod = resolve_backend_command_with(ResolveOptions {
            resource_dir: None,
            env: env_of(&[("PATH", "/usr/bin")]),
            current_exe: None,
            repo_root: repo,
            platform: Platform::Linux,
            app_config_dir: Some(root.join("Dawn CAD")),
        });
        assert!(!prod.env.contains_key("DAWN_CAD_STUDIO_DATA_DIR"));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn build_invocation_appends_flags_keeps_secrets_in_env_and_validates() {
        let env = env_of(&[
            ("PATH", "/usr/bin"),
            ("DAWN_CAD_STUDIO_LAUNCH_NONCE", "stale-nonce-value-123456"),
        ]);
        let extra_args = vec!["--data-dir".to_string(), "/tmp/data".to_string()];
        let invocation = build_backend_invocation(
            Path::new("/opt/dawn-cad-studio"),
            &extra_args,
            Path::new("/work"),
            &env,
            4567,
            "token-value-0123456789",
            Some("nonce-value-0123456789"),
            Some(Path::new("/opt/ui/dist")),
        )
        .expect("invocation");
        assert_eq!(
            invocation.args,
            vec![
                "--data-dir",
                "/tmp/data",
                "--host",
                "127.0.0.1",
                "--port",
                "4567",
                "--static-dist",
                "/opt/ui/dist",
            ]
        );
        assert!(!invocation.args.iter().any(|arg| arg.contains("token-value") || arg.contains("nonce-value")));
        assert_eq!(invocation.env["DAWN_CAD_STUDIO_TOKEN"], "token-value-0123456789");
        assert_eq!(
            invocation.env["DAWN_CAD_STUDIO_LAUNCH_NONCE"],
            "nonce-value-0123456789"
        );

        let without_nonce = build_backend_invocation(
            Path::new("/opt/dawn-cad-studio"),
            &[],
            Path::new("/work"),
            &env,
            4567,
            "token-value-0123456789",
            None,
            None,
        )
        .expect("invocation");
        assert!(!without_nonce.env.contains_key("DAWN_CAD_STUDIO_LAUNCH_NONCE"));

        assert!(build_backend_invocation(
            Path::new(""),
            &[],
            Path::new("/"),
            &env,
            4567,
            "token-value-0123456789",
            None,
            None
        )
        .is_err());
        assert!(build_backend_invocation(
            Path::new("/bin/true"),
            &[],
            Path::new("/"),
            &env,
            0,
            "token-value-0123456789",
            None,
            None
        )
        .is_err());
        assert!(build_backend_invocation(
            Path::new("/bin/true"),
            &[],
            Path::new("/"),
            &env,
            4567,
            "short",
            None,
            None
        )
        .is_err());
    }

    struct MockServer {
        port: u16,
        stop: Arc<AtomicBool>,
        join: Option<std::thread::JoinHandle<()>>,
    }

    impl MockServer {
        fn start<F>(handler: F) -> Self
        where
            F: Fn(&str) -> Vec<u8> + Send + 'static,
        {
            let listener = TcpListener::bind((TRUSTED_HOST, 0)).expect("bind mock");
            let port = listener.local_addr().unwrap().port();
            listener.set_nonblocking(true).expect("nonblocking");
            let stop = Arc::new(AtomicBool::new(false));
            let stop_thread = stop.clone();
            let join = std::thread::spawn(move || {
                while !stop_thread.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            let mut request = [0u8; 2048];
                            let read = stream.read(&mut request).unwrap_or(0);
                            let request_text = String::from_utf8_lossy(&request[..read]).into_owned();
                            let response = handler(&request_text);
                            let _ = stream.write_all(&response);
                            let _ = stream.flush();
                        }
                        Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                            std::thread::sleep(Duration::from_millis(5));
                        }
                        Err(_) => break,
                    }
                }
            });
            Self {
                port,
                stop,
                join: Some(join),
            }
        }

        fn stop(mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(join) = self.join.take() {
                let _ = join.join();
            }
        }
    }

    fn response(status_line: &str, headers: &[(&str, &str)], body: &str) -> Vec<u8> {
        let mut text = format!("HTTP/1.1 {status_line}\r\n");
        for (name, value) in headers {
            text.push_str(&format!("{name}: {value}\r\n"));
        }
        text.push_str(&format!("Content-Length: {}\r\n", body.len()));
        text.push_str("Connection: close\r\n\r\n");
        text.push_str(body);
        text.into_bytes()
    }

    #[test]
    fn wait_for_health_accepts_matching_launch_nonce() {
        let nonce = "nonce-value-0123456789";
        let server = MockServer::start(move |_request| {
            response(
                "200 OK",
                &[
                    ("Content-Type", "application/json"),
                    (LAUNCH_NONCE_HEADER, nonce),
                ],
                "{\"status\":\"ok\",\"service\":\"dawn-cad-studio\"}",
            )
        });
        let invocation = build_backend_invocation(
            Path::new("unused"),
            &[],
            Path::new("/"),
            &Environment::new(),
            server.port,
            "token-value-0123456789",
            Some(nonce),
            None,
        )
        .unwrap();
        let backend = BackendProcess::new(invocation, true, None);
        let payload = backend
            .wait_for_health(Duration::from_secs(2))
            .expect("healthy");
        assert_eq!(payload["status"], "ok");
        assert!(backend.ready());
        backend.shutdown();
        server.stop();
    }

    #[test]
    fn wait_for_health_parses_chunked_responses() {
        let nonce = "chunked-nonce-0123456789";
        let server = MockServer::start(move |_request| {
            let body = "{\"status\":\"ok\",\"service\":\"dawn-cad-studio\"}";
            let (first, second) = body.split_at(12);
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nX-Dawn-Cad-Launch-Nonce: {nonce}\r\nConnection: close\r\n\r\n{:x}\r\n{first}\r\n{:x}\r\n{second}\r\n0\r\n\r\n",
                first.len(),
                second.len()
            )
            .into_bytes()
        });
        let invocation = build_backend_invocation(
            Path::new("unused"),
            &[],
            Path::new("/"),
            &Environment::new(),
            server.port,
            "token-value-0123456789",
            Some(nonce),
            None,
        )
        .unwrap();
        let backend = BackendProcess::new(invocation, true, None);
        let payload = backend
            .wait_for_health(Duration::from_secs(2))
            .expect("chunked healthy");
        assert_eq!(payload["status"], "ok");
        backend.shutdown();
        server.stop();
    }

    #[test]
    fn wait_for_health_refuses_mismatched_or_missing_launch_nonce() {
        let server = MockServer::start(|_request| {
            response(
                "200 OK",
                &[
                    ("Content-Type", "application/json"),
                    (LAUNCH_NONCE_HEADER, "different-nonce-0123456789"),
                ],
                "{\"status\":\"ok\"}",
            )
        });
        let invocation = build_backend_invocation(
            Path::new("unused"),
            &[],
            Path::new("/"),
            &Environment::new(),
            server.port,
            "token-value-0123456789",
            Some("expected-nonce-0123456789"),
            None,
        )
        .unwrap();
        let backend = BackendProcess::new(invocation, true, None);
        let error = backend
            .wait_for_health(Duration::from_millis(300))
            .expect_err("mismatched nonce must be refused");
        assert!(error.contains("did not respond"), "{error}");
        assert!(!backend.ready());
        backend.shutdown();
        server.stop();
    }

    #[test]
    fn wait_for_health_fails_fast_when_child_exits_early() {
        let invocation = build_backend_invocation(
            Path::new("/bin/true"),
            &[],
            Path::new("/"),
            &Environment::new(),
            1,
            "token-value-0123456789",
            Some("nonce-value-0123456789"),
            None,
        )
        .unwrap();
        let backend = BackendProcess::new(invocation, true, None);
        backend.start();
        let started = Instant::now();
        let error = backend
            .wait_for_health(Duration::from_secs(3))
            .expect_err("exited child must fail");
        assert!(error.contains("exited before reporting health"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn shutdown_is_idempotent_and_terminates_the_child() {
        let root = temp_dir("shutdown");
        let script = root.join("sleep-forever");
        write_file(&script, "#!/bin/sh\nexec sleep 30\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let invocation = build_backend_invocation(
            &script,
            &[],
            &root,
            &Environment::new(),
            12345,
            "token-value-0123456789",
            Some("nonce-value-0123456789"),
            None,
        )
        .unwrap();
        let backend = BackendProcess::new(invocation, true, None);
        backend.start();
        std::thread::sleep(Duration::from_millis(100));
        backend.shutdown_with_grace(Duration::from_secs(1));
        assert!(backend.exited());
        backend.shutdown();
        drop(backend);
        fs::remove_dir_all(&root).ok();
    }
}
