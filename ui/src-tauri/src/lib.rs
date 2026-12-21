//! Dawn CAD — Tauri v2 desktop shell.
//!
//! The window is a thin, hardened view of the local Studio backend, matching
//! the Electron shell in `ui/shell/`:
//!
//!   1. resolve the native `dawn-cad-studio` binary and the built UI;
//!   2. pick a free loopback port and mint a bearer token plus launch nonce;
//!   3. spawn the backend with its secrets in the environment only;
//!   4. wait for `/api/studio/health`, including the launch-nonce echo;
//!   5. load `http://127.0.0.1:<port>/` in the main webview;
//!   6. deny navigation off-origin and every popup; allowlisted provider key
//!      pages open in the OS browser;
//!   7. expose only the validated `window.dawncad` bridge, and stop the child
//!      on quit.

pub mod backend_log;
pub mod launcher;
pub mod security;

use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use backend_log::{
    report_startup_failure, RotatingLog, DIALOG_TAIL_LINES,
};
use launcher::{
    build_backend_invocation, is_dev_channel, mint_launch_nonce, mint_token, pick_free_port,
    resolve_backend_command_with, BackendProcess, ResolveOptions, READINESS_TIMEOUT_MS,
};
use security::{external_link_url, is_trusted_origin_url, open_external_url};

pub const LOG_READ_BYTES: usize = 256 * 1024;
pub const WINDOW_WIDTH: f64 = 1280.0;
pub const WINDOW_HEIGHT: f64 = 820.0;
pub const MIN_WINDOW_WIDTH: f64 = 640.0;
pub const MIN_WINDOW_HEIGHT: f64 = 480.0;
pub const CHANNEL_CONNECTION: &str = "dawncad_get_connection";
pub const CHANNEL_BACKEND_LOG: &str = "dawncad_get_backend_log";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionPayload {
    pub base_url: String,
    pub token: String,
}

pub struct AppRuntime {
    pub trusted_origin: String,
    pub token: String,
    pub logger: RotatingLog,
    pub backend: Mutex<Option<BackendProcess>>,
    pub bridge_connected: AtomicBool,
}

fn validate_window_origin(
    window: &tauri::WebviewWindow,
    trusted_origin: &str,
) -> Result<(), String> {
    let current_url = window
        .url()
        .map_err(|error| format!("ipc sender url is unavailable: {error}"))?;
    let value = current_url.as_str();
    if !is_trusted_origin_url(value, trusted_origin) {
        let origin = url::Url::parse(value)
            .map(|parsed| parsed.origin().ascii_serialization())
            .unwrap_or_else(|_| "unparseable".to_string());
        return Err(format!("ipc sender origin mismatch (got {origin})"));
    }
    Ok(())
}

#[tauri::command]
fn dawncad_get_connection(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppRuntime>,
) -> Result<ConnectionPayload, String> {
    if let Err(err) = validate_window_origin(&window, &state.trusted_origin) {
        log_line(
            &state.logger,
            &format!("[shell] desktop bridge refused: {err}"),
        );
        return Err(err);
    }
    if !state.bridge_connected.swap(true, Ordering::SeqCst) {
        log_line(&state.logger, "[shell] desktop bridge connected.");
    }
    Ok(ConnectionPayload {
        base_url: state.trusted_origin.clone(),
        token: state.token.clone(),
    })
}

#[tauri::command]
fn dawncad_get_backend_log(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppRuntime>,
) -> Result<backend_log::BackendLogSnapshot, String> {
    validate_window_origin(&window, &state.trusted_origin)?;
    Ok(state.logger.read_tail(LOG_READ_BYTES))
}

/// The initialization script injected into `"main"` before any page script.
///
/// It mirrors `ui/shell/preload.cjs`: `window.dawncad` is exposed only on the
/// exact trusted loopback origin and validates every value it receives before
/// returning a frozen object. No generic IPC, Node API or filesystem path
/// reaches the renderer.
pub fn initialization_script(trusted_origin: &str) -> String {
    let origin_literal = serde_json::to_string(trusted_origin)
        .unwrap_or_else(|_| "\"http://127.0.0.1\"".to_string());
    let connection_channel = serde_json::to_string(CHANNEL_CONNECTION).unwrap();
    let backend_log_channel = serde_json::to_string(CHANNEL_BACKEND_LOG).unwrap();
    format!(
        r#"(function () {{
  'use strict';
  var TRUSTED_ORIGIN = {origin_literal};
  var CHANNEL_CONNECTION = {connection_channel};
  var CHANNEL_BACKEND_LOG = {backend_log_channel};
  var LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);
  var MIN_TOKEN_LENGTH = 16;
  var MAX_TOKEN_LENGTH = 128;
  var MAX_LOG_BYTES = 1024 * 1024;

  function loopbackOrigin(value) {{
    var url;
    try {{
      url = new URL(String(value));
    }} catch (_error) {{
      return null;
    }}
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!LOOPBACK_HOSTS.has(url.hostname)) return null;
    if (url.username || url.password) return null;
    return url.origin;
  }}

  function validateConnection(value) {{
    if (typeof value !== 'object' || value === null) {{
      throw new Error('the desktop shell returned no connection');
    }}
    var baseUrl = loopbackOrigin(value.baseUrl);
    if (baseUrl === null) {{
      throw new Error('the desktop shell returned a non-loopback connection');
    }}
    if (typeof value.token !== 'string') {{
      throw new Error('the desktop shell returned no token');
    }}
    var token = value.token.trim();
    if (token.length < MIN_TOKEN_LENGTH || token.length > MAX_TOKEN_LENGTH || /\s/.test(token)) {{
      throw new Error('the desktop shell returned an invalid token');
    }}
    return Object.freeze({{ baseUrl: baseUrl, token: token }});
  }}

  function validateBackendLog(value) {{
    if (typeof value !== 'object' || value === null) {{
      throw new Error('the desktop shell returned no backend log');
    }}
    var text = typeof value.text === 'string' ? value.text : null;
    if (text === null) {{
      throw new Error('the desktop shell returned a malformed backend log');
    }}
    var bytes = Number(value.bytes);
    var maxBytes = Number(value.maxBytes);
    if (!Number.isFinite(bytes) || bytes < 0 || !Number.isFinite(maxBytes) || maxBytes <= 0) {{
      throw new Error('the desktop shell returned a malformed backend log');
    }}
    if (new TextEncoder().encode(text).byteLength > MAX_LOG_BYTES) {{
      throw new Error('the desktop shell returned an oversized backend log');
    }}
    return Object.freeze({{
      text: text,
      bytes: bytes,
      truncated: value.truncated === true,
      maxBytes: maxBytes,
    }});
  }}

  if (window.location.origin !== TRUSTED_ORIGIN) return;

  var bridge = Object.freeze({{
    async getConnection() {{
      var value = await window.__TAURI_INTERNALS__.invoke(CHANNEL_CONNECTION);
      if (value === null || value === undefined) return null;
      return validateConnection(value);
    }},
    async getBackendLog() {{
      return validateBackendLog(await window.__TAURI_INTERNALS__.invoke(CHANNEL_BACKEND_LOG));
    }},
  }});

  Object.defineProperty(window, 'dawncad', {{
    value: bridge,
    writable: false,
    configurable: false,
    enumerable: true,
  }});
}})();
"#
    )
}

fn log_line(logger: &RotatingLog, text: &str) {
    let line = if text.ends_with('\n') {
        text.to_string()
    } else {
        format!("{text}\n")
    };
    logger.write(&line);
}

fn shutdown_backend(app: &tauri::AppHandle) {
    if let Some(runtime) = app.try_state::<AppRuntime>() {
        let backend = runtime
            .backend
            .lock()
            .ok()
            .and_then(|mut guard| guard.take());
        if let Some(backend) = backend {
            backend.shutdown();
        }
    }
}

/// Keep a runtime dev launch isolated from production even when the compiled
/// identifier is the production one (`DAWN_CAD_CHANNEL=dev` on a prod binary).
/// A dev-configured build already has a `.dev` identifier and is left alone;
/// a product-named `Dawn CAD (dev)` directory is never replaced by the
/// production identifier.
fn isolate_dev_directory(path: PathBuf, dev_channel: bool, identifier: &str) -> PathBuf {
    if !dev_channel || identifier.ends_with(".dev") {
        return path;
    }
    let Some(name) = path
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
    else {
        return path;
    };
    if name.ends_with(".dev") || name.ends_with("(dev)") {
        return path;
    }
    path.with_file_name(format!("{name}.dev"))
}

fn resolve_logs_directory(app: &tauri::App) -> PathBuf {
    let identifier = app.config().identifier.clone();
    let directory = if let Ok(directory) = app.path().app_log_dir() {
        directory
    } else if let Ok(directory) = app.path().app_config_dir() {
        directory.join("logs")
    } else {
        std::env::temp_dir().join("dawn-cad-logs")
    };
    isolate_dev_directory(directory, is_dev_channel(), &identifier)
}

fn startup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let port = pick_free_port()
        .map_err(|error| format!("failed to acquire a loopback port: {error}"))?;
    let token = mint_token();
    let nonce = mint_launch_nonce();
    let logger = RotatingLog::new(
        resolve_logs_directory(app),
        vec![token.clone(), nonce.clone()],
    );

    let resource_dir = app.path().resource_dir().ok();
    let mut options = ResolveOptions::from_process(resource_dir.as_deref());
    let identifier = app.config().identifier.clone();
    if let Ok(app_config_dir) = app.path().app_config_dir() {
        options.app_config_dir = Some(isolate_dev_directory(
            app_config_dir,
            is_dev_channel(),
            &identifier,
        ));
    }
    let resolved = resolve_backend_command_with(options);
    let channel_label = if resolved.mode == "packaged" {
        "packaged"
    } else {
        "development"
    };
    let version = app.package_info().version.to_string();
    log_line(
        &logger,
        &format!(
            "[shell] Dawn CAD {version} starting ({channel_label}, mode={})",
            resolved.mode
        ),
    );
    log_line(
        &logger,
        &format!("[shell] backend={}", resolved.command.display()),
    );
    log_line(
        &logger,
        &format!("[shell] static={}", resolved.static_dist.display()),
    );
    log_line(
        &logger,
        &format!(
            "[shell] port={port}; health={}",
            launcher::HEALTH_PATH
        ),
    );

    if !resolved.exists {
        let instructions = resolved.instructions.clone().unwrap_or_else(|| {
            "Dawn CAD could not resolve the bundled or development backend.".to_string()
        });
        log_line(&logger, &format!("[shell] startup refused: {instructions}"));
        report_startup_failure(
            Some(&logger),
            "Dawn CAD could not start",
            &instructions,
            DIALOG_TAIL_LINES,
        );
        return Err(std::io::Error::new(ErrorKind::NotFound, instructions).into());
    }

    let invocation = match build_backend_invocation(
        &resolved.command,
        &resolved.args,
        &resolved.cwd,
        &resolved.env,
        port,
        &token,
        Some(&nonce),
        Some(&resolved.static_dist),
    ) {
        Ok(invocation) => invocation,
        Err(reason) => {
            log_line(&logger, &format!("[shell] startup refused: {reason}"));
            report_startup_failure(
                Some(&logger),
                "Dawn CAD could not start",
                &reason,
                DIALOG_TAIL_LINES,
            );
            return Err(std::io::Error::new(ErrorKind::InvalidInput, reason).into());
        }
    };

    let backend = BackendProcess::new(invocation, true, Some(logger.clone()));
    let callback_logger = logger.clone();
    let callback_handle = app.handle().clone();
    backend.set_on_unexpected_exit(move |code, signal| {
        let message = format!(
            "[shell] the backend exited unexpectedly after startup (code={} signal={}); closing.",
            code.map(|value| value.to_string())
                .unwrap_or_else(|| "null".to_string()),
            signal
                .map(|value| value.to_string())
                .unwrap_or_else(|| "null".to_string())
        );
        log_line(&callback_logger, &message);
        eprintln!("[dawn-cad-studio] Dawn CAD backend stopped: {message}");
        callback_handle.exit(1);
    });
    backend.start();

    if let Err(detail) = backend.wait_for_health(Duration::from_millis(READINESS_TIMEOUT_MS)) {
        backend.shutdown();
        log_line(
            &logger,
            &format!("[shell] the backend did not become ready: {detail}"),
        );
        let reason = format!(
            "The Dawn CAD backend did not become ready, so the workspace could not open.\n\n{detail}"
        );
        report_startup_failure(
            Some(&logger),
            "Dawn CAD could not start",
            &reason,
            DIALOG_TAIL_LINES,
        );
        return Err(std::io::Error::new(ErrorKind::Other, detail).into());
    }
    log_line(
        &logger,
        "[shell] the backend reported healthy with the launch nonce.",
    );

    let origin = format!("http://127.0.0.1:{port}");
    app.manage(AppRuntime {
        trusted_origin: origin.clone(),
        token: token.clone(),
        logger: logger.clone(),
        backend: Mutex::new(Some(backend)),
        bridge_connected: AtomicBool::new(false),
    });

    let window_url = url::Url::parse(&format!("{origin}/"))?;
    let init_script = initialization_script(&origin);
    let nav_origin = origin.clone();
    let title = if is_dev_channel() {
        "Dawn CAD (dev)"
    } else {
        "Dawn CAD"
    };

    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(window_url))
        .title(title)
        .inner_size(WINDOW_WIDTH, WINDOW_HEIGHT)
        .min_inner_size(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
        .resizable(true)
        .visible(true)
        .background_color(tauri::window::Color(0, 0, 0, 255))
        .initialization_script(&init_script)
        .on_navigation(move |target| {
            let value = target.as_str();
            if is_trusted_origin_url(value, &nav_origin) {
                return true;
            }
            if let Some(external) = external_link_url(value) {
                open_external_url(&external);
            }
            false
        })
        .on_new_window(move |target, _features| {
            if let Some(external) = external_link_url(target.as_str()) {
                open_external_url(&external);
            }
            tauri::webview::NewWindowResponse::Deny
        });

    let window = match builder.build() {
        Ok(window) => window,
        Err(error) => {
            shutdown_backend(app.handle());
            return Err(error.into());
        }
    };
    let event_handle = app.handle().clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            shutdown_backend(&event_handle);
        }
    });
    Ok(())
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .invoke_handler(tauri::generate_handler![
            dawncad_get_connection,
            dawncad_get_backend_log
        ])
        .setup(|app| {
            startup_app(app)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Dawn CAD");
    app.run(move |app_handle, event| match event {
        RunEvent::ExitRequested { .. } => shutdown_backend(app_handle),
        RunEvent::Exit => shutdown_backend(app_handle),
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connection_payload_uses_camel_case_base_url() {
        let payload = ConnectionPayload {
            base_url: "http://127.0.0.1:43210".to_string(),
            token: "token-value-0123456789".to_string(),
        };
        let value = serde_json::to_value(&payload).unwrap();
        assert_eq!(value["baseUrl"], "http://127.0.0.1:43210");
        assert_eq!(value["token"], "token-value-0123456789");
        assert!(value.get("base_url").is_none());
    }

    #[test]
    fn initialization_script_guards_origin_and_exposes_only_the_bridge() {
        let script = initialization_script("http://127.0.0.1:43210");
        assert!(script.contains("window.location.origin !== TRUSTED_ORIGIN"));
        assert!(script.contains("\"http://127.0.0.1:43210\""));
        assert!(script.contains("dawncad_get_connection"));
        assert!(script.contains("dawncad_get_backend_log"));
        assert!(script.contains("Object.freeze"));
        assert!(script.contains("Object.defineProperty(window, 'dawncad'"));
        assert!(script.contains("MAX_LOG_BYTES"));
        assert!(script.contains("LOOPBACK_HOSTS"));
        assert!(!script.contains("require("));
        assert!(!script.contains("node:"));
    }

    #[test]
    fn dev_channel_directory_isolation_appends_dev_without_double_suffixes() {
        let prod_identifier = "dev.dawncad.studio";
        let prod_config = PathBuf::from("/home/user/.config/dev.dawncad.studio");
        let prod_logs = PathBuf::from("/home/user/.local/share/dev.dawncad.studio/logs");

        // Production keeps its normal paths.
        assert_eq!(
            isolate_dev_directory(prod_config.clone(), false, prod_identifier),
            prod_config
        );
        assert_eq!(
            isolate_dev_directory(prod_logs.clone(), false, prod_identifier),
            prod_logs
        );

        // A prod binary launched with DAWN_CAD_CHANNEL=dev is isolated with .dev.
        assert_eq!(
            isolate_dev_directory(prod_config.clone(), true, prod_identifier),
            PathBuf::from("/home/user/.config/dev.dawncad.studio.dev")
        );
        assert_eq!(
            isolate_dev_directory(prod_logs.clone(), true, prod_identifier),
            PathBuf::from("/home/user/.local/share/dev.dawncad.studio/logs.dev")
        );

        // A dev-configured build already has a .dev identifier and is not touched.
        let dev_identifier = "dev.dawncad.studio.dev";
        let dev_config = PathBuf::from("/home/user/.config/dev.dawncad.studio.dev");
        let dev_logs = PathBuf::from("/home/user/.local/share/dev.dawncad.studio.dev/logs");
        assert_eq!(
            isolate_dev_directory(dev_config.clone(), true, dev_identifier),
            dev_config
        );
        assert_eq!(
            isolate_dev_directory(dev_logs.clone(), true, dev_identifier),
            dev_logs
        );

        // A product-named dev directory is preserved, never replaced by prod identifier.
        let product_dev = PathBuf::from("/home/user/.config/Dawn CAD (dev)");
        assert_eq!(
            isolate_dev_directory(product_dev.clone(), true, prod_identifier),
            product_dev
        );
        // An already-suffixed directory is never double-suffixed.
        let already_dev = PathBuf::from("/home/user/.config/dev.dawncad.studio.dev");
        assert_eq!(
            isolate_dev_directory(already_dev.clone(), true, prod_identifier),
            already_dev
        );
    }
}
