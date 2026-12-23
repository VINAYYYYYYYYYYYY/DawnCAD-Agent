//! The Studio HTTP service: middleware order, routes, DTOs and exact bytes.
//!
//! Request processing order is the security policy and matches the Python
//! stack: security headers wrap everything, then Host, body size, Origin,
//! bearer token and finally the router. API routing uses the percent-decoded
//! path.
//!
//! # Which routes are native and which are proxied (ADR-0010)
//!
//! * **Rust-native:** `/health`, `/integrations`, `/providers` (and
//!   `/providers/{id}/models`), `/settings` and `/chat`.
//! * **Proxied to the supervised Python geometry worker:** `/preview`,
//!   `/export`, `/handoff`, `/design*`, `/journal*`, `/providers/cad` and
//!   `/import`. The front door enforces the body, response and time limits
//!   and forwards the payload unchanged; the worker owns the geometry, the
//!   design compiler, the journal, the intent parser and the CAD provider
//!   probe. A worker that is down answers 503 on those routes and leaves the
//!   native routes working.
//!
//! # The STEP import ceiling (ADR-0011)
//!
//! The view-only import route has its own body ceiling, the resolved
//! `DAWN_CAD_STEP_IMPORT_MAX_BYTES` value ([`crate::step_limit`]). The front
//! door and the Python worker it launches always use the same value, so the
//! two sides accept exactly the same body.
//!
//! The native primitive geometry crates are parked behind the non-default
//! `native-primitives` feature (see [`crate::native_backend`]).

use std::collections::{BTreeMap, HashMap};
use std::convert::Infallible;
use std::future::Future;
use std::io;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::body::{Body, Frame, Incoming};
use hyper::header::{ACCEPT, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, HOST, ORIGIN};
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde_json::Value;
use tokio::net::TcpListener;

use crate::artifacts::ARTIFACT_KINDS;
use crate::boundary::{
    HOST_REFUSED_MESSAGE, OriginParse, STUDIO_BEARER_REALM, STUDIO_TOKEN_ENV_VAR,
    TOKEN_REQUIRED_MESSAGE, header_value_text, is_permitted_authority, origins_match,
    parse_host_authority, parse_origin_header, resolve_studio_token,
};
use crate::chat_design;
use crate::errors::{
    FlatError, INTERNAL_ERROR_MESSAGE, METHOD_NOT_ALLOWED_MESSAGE, PAYLOAD_TOO_LARGE_MESSAGE,
    REQUEST_REJECTED_MESSAGE, UNKNOWN_ROUTE_MESSAGE, VALIDATION_MESSAGE,
};
use crate::geometry_backend::{
    BackendError, BackendHealth, FORWARDED_RESPONSE_HEADERS, GeometryBackend, WorkerResponse,
};
use crate::integrations::build_registry;
use crate::json::Json;
use crate::providers::registry::ProviderKind;
use crate::providers::remote::{HttpTransport, ReqwestTransport};
use crate::providers::{
    ChatOutcome, PROVIDER_IDS, ProviderFailure, STUDIO_DESIGN_REQUEST_TIMEOUT_SECONDS,
    STUDIO_REQUEST_TIMEOUT_SECONDS, any_remote_route_available, list_provider_records,
};
use crate::pytext;
use crate::schemas::{
    ApiKeyField, ChatRequest, MAX_MODEL_ID_LENGTH, RequestParseError, UpdateSettingsRequest,
    parse_json_body, valid_design_id, validate_chat, validate_settings,
};
use crate::settings::{
    CredentialStatus, KeyUpdate, StoredKeys, StoredOptions, WriteKeyError,
    describe_provider_credentials, effective_environ, fallback_settings_dir,
    read_stored_settings_with_vault, write_provider_settings_with_vault,
};
use crate::static_files::{
    STATIC_HTML_CSP, StaticLookup, StaticRoot, cache_control_for, is_html_asset,
    is_reserved_api_path, lookup, media_type_for,
};

pub const STUDIO_PREFIX: &str = "/api/studio";
pub const STUDIO_VERSION: &str = "0.1.0";
pub const SERVICE_NAME: &str = "dawn-cad-studio";
pub const MIN_REQUEST_BODY_BYTES: usize = 1_024;
pub const MAX_REQUEST_BODY_BYTES: usize = 1_048_576;

/// The `www-authenticate` challenge of the route-level bearer gate.
///
/// The mutating-method middleware answers with the Studio realm; the
/// read-only design, journal and CAD provider routes answer with the plain
/// challenge the source uses.
pub const ROUTE_BEARER_CHALLENGE: &str = "Bearer";

/// The launch nonce the desktop shell sets on the backend's environment and
/// reads back from `/health` as [`LAUNCH_NONCE_HEADER`].
pub const LAUNCH_NONCE_ENV_VAR: &str = "DAWN_CAD_STUDIO_LAUNCH_NONCE";
/// The response header that echoes [`LAUNCH_NONCE_ENV_VAR`].
pub const LAUNCH_NONCE_HEADER: &str = "x-dawn-cad-launch-nonce";
/// A nonce is echoed only when it fits a header and is visible ASCII (a
/// base64url token); anything else is ignored.
pub const MAX_LAUNCH_NONCE_LENGTH: usize = 256;

/// The error code of a refused geometry route.
pub const GEOMETRY_UNAVAILABLE_CODE: &str = "geometry_worker_unavailable";
/// The error message of a refused geometry route.
pub const GEOMETRY_UNAVAILABLE_MESSAGE: &str =
    "the geometry worker is not available; the studio cannot compute geometry without it";

/// The CSP of every API response (SPEC §10.3).
pub const API_CSP: &str = "default-src 'self'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

/// Exact security header set from the Python middleware.
pub const SECURITY_HEADERS: &[(&str, &str)] = &[
    ("cache-control", "no-store"),
    ("content-security-policy", API_CSP),
    ("cross-origin-opener-policy", "same-origin"),
    ("cross-origin-resource-policy", "same-origin"),
    ("referrer-policy", "no-referrer"),
    ("x-content-type-options", "nosniff"),
    ("x-frame-options", "DENY"),
];

/// Configuration for a standalone Studio service.
pub struct StudioConfig {
    pub data_dir: Option<PathBuf>,
    pub api_token: Option<String>,
    pub max_body_bytes: usize,
    /// The static UI directory (`ui/dist`) to serve, when one is configured.
    pub static_root: Option<PathBuf>,
    /// `Some` uses this environment view exclusively; `None` reads the
    /// process environment at request time.
    pub environ: Option<HashMap<String, String>>,
    /// The STEP import ceiling of the public import route.
    ///
    /// `None` resolves `DAWN_CAD_STEP_IMPORT_MAX_BYTES` from the environment
    /// view, exactly like the Python worker, and refuses startup when the
    /// value is unusable. `Some` is the embedding seam: the value is
    /// validated with the same bounds. The front door and the worker process
    /// it launches must always use the same ceiling.
    pub import_max_bytes: Option<usize>,
    /// The parked native STEP seam. It is only used by the parked native
    /// backend; the default build answers the routes from the worker.
    pub step_exporter: Arc<dyn crate::geometry::StepExporter>,
    pub transport: Option<Arc<dyn HttpTransport>>,
    /// The geometry backend. `None` means no worker is attached and the
    /// proxied routes answer 503.
    pub geometry_backend: Option<Arc<dyn GeometryBackend>>,
}

impl Default for StudioConfig {
    fn default() -> Self {
        Self {
            data_dir: None,
            api_token: None,
            max_body_bytes: MAX_REQUEST_BODY_BYTES,
            static_root: None,
            environ: None,
            import_max_bytes: None,
            step_exporter: crate::geometry::default_step_exporter(),
            transport: None,
            geometry_backend: None,
        }
    }
}

impl StudioConfig {
    /// Validate `max_body_bytes` exactly like the Python boundary.
    ///
    /// # Errors
    ///
    /// Returns the Python `ValueError` text for a boolean or out-of-range
    /// value.
    pub fn validate_body_limit(value: usize) -> Result<usize, String> {
        if !(MIN_REQUEST_BODY_BYTES..=MAX_REQUEST_BODY_BYTES).contains(&value) {
            return Err(format!(
                "max_body_bytes must be between {MIN_REQUEST_BODY_BYTES} and {MAX_REQUEST_BODY_BYTES}"
            ));
        }
        Ok(value)
    }
}

/// A startup failure before a socket serves traffic.
#[derive(Debug)]
pub struct StartupError(String);

impl std::fmt::Display for StartupError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for StartupError {}

/// The public routes the front door serves.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RouteKind {
    Health,
    Integrations,
    Providers,
    ProviderModels,
    ProvidersCad,
    ProvidersAnalysis,
    Settings,
    Preview,
    Export,
    Handoff,
    Chat,
    Calc,
    Datasheet,
    ReferenceImages,
    ReferenceImageProxy,
    Analyze,
    Design,
    Import,
    Journal,
    JournalVerify,
    Drawing,
    Section,
    Compare,
    Feature,
    Manufacturing,
    Artifact,
    Workspace,
    StoredDesign,
    OpenDesign,
    Conversations,
    ConversationItem,
    Preferences,
    Storage,
    StoragePrune,
}

impl RouteKind {
    /// Whether the route carries its own bearer gate, like the source's
    /// read-only design, journal and CAD provider routes.
    fn requires_route_bearer(self) -> bool {
        matches!(
            self,
            Self::Journal
                | Self::JournalVerify
                | Self::Drawing
                | Self::Section
                | Self::Compare
                | Self::Feature
                | Self::Manufacturing
                | Self::Artifact
                | Self::ProvidersCad
                | Self::ProvidersAnalysis
                | Self::ProviderModels
                | Self::Workspace
                | Self::StoredDesign
                | Self::OpenDesign
                | Self::Conversations
                | Self::ConversationItem
                | Self::Preferences
                | Self::Storage
                | Self::StoragePrune
                | Self::ReferenceImages
                | Self::ReferenceImageProxy
        )
    }
}

/// The route a request path names.
fn classify(path: &str) -> Option<(RouteKind, Option<String>)> {
    let kind = match path {
        "/api/studio/health" => RouteKind::Health,
        "/api/studio/integrations" => RouteKind::Integrations,
        "/api/studio/providers" => RouteKind::Providers,
        "/api/studio/providers/cad" => RouteKind::ProvidersCad,
        "/api/studio/providers/analysis" => RouteKind::ProvidersAnalysis,
        "/api/studio/settings" => RouteKind::Settings,
        "/api/studio/preview" => RouteKind::Preview,
        "/api/studio/export" => RouteKind::Export,
        "/api/studio/handoff" => RouteKind::Handoff,
        "/api/studio/chat" => RouteKind::Chat,
        "/api/studio/calc" => RouteKind::Calc,
        "/api/studio/datasheet" => RouteKind::Datasheet,
        "/api/studio/reference-images" => RouteKind::ReferenceImages,
        "/api/studio/reference-image-proxy" => RouteKind::ReferenceImageProxy,
        "/api/studio/analyze" => RouteKind::Analyze,
        "/api/studio/design" => RouteKind::Design,
        "/api/studio/import" => RouteKind::Import,
        "/api/studio/journal" => RouteKind::Journal,
        "/api/studio/journal/verify" => RouteKind::JournalVerify,
        "/api/studio/conversations" => RouteKind::Conversations,
        "/api/studio/preferences" => RouteKind::Preferences,
        "/api/studio/storage" => RouteKind::Storage,
        "/api/studio/storage/prune" => RouteKind::StoragePrune,
        other => {
            if let Some(id) = other.strip_prefix("/api/studio/conversations/") {
                if !id.is_empty() && !id.contains('/') {
                    return Some((RouteKind::ConversationItem, Some(id.to_owned())));
                }
            }
            if let Some(id) = other.strip_prefix("/api/studio/workspaces/") {
                if !id.is_empty() && !id.contains('/') {
                    return Some((RouteKind::Workspace, Some(id.to_owned())));
                }
            }
            if let Some(rest) = other.strip_prefix("/api/studio/providers/") {
                if let Some(provider_id) = rest.strip_suffix("/models") {
                    if !provider_id.is_empty() && !provider_id.contains('/') {
                        return Some((RouteKind::ProviderModels, Some(provider_id.to_owned())));
                    }
                }
            }
            if let Some(rest) = other.strip_prefix("/api/studio/design/") {
                if !rest.is_empty() && !rest.contains('/') {
                    return Some((RouteKind::StoredDesign, Some(rest.to_owned())));
                }
                if let Some(design_id) = rest.strip_suffix("/open") {
                    if !design_id.is_empty() && !design_id.contains('/') {
                        return Some((RouteKind::OpenDesign, Some(design_id.to_owned())));
                    }
                }
                if let Some(design_id) = rest.strip_suffix("/drawing") {
                    if !design_id.is_empty() && !design_id.contains('/') {
                        return Some((RouteKind::Drawing, Some(design_id.to_owned())));
                    }
                }
                if let Some(design_id) = rest.strip_suffix("/section") {
                    if !design_id.is_empty() && !design_id.contains('/') {
                        return Some((RouteKind::Section, Some(design_id.to_owned())));
                    }
                }
                if let Some(design_id) = rest.strip_suffix("/compare") {
                    if !design_id.is_empty() && !design_id.contains('/') {
                        return Some((RouteKind::Compare, Some(design_id.to_owned())));
                    }
                }
                if let Some(design_id) = rest.strip_suffix("/feature") {
                    if !design_id.is_empty() && !design_id.contains('/') {
                        return Some((RouteKind::Feature, Some(design_id.to_owned())));
                    }
                }
                if let Some(design_id) = rest.strip_suffix("/manufacturing") {
                    if !design_id.is_empty() && !design_id.contains('/') {
                        return Some((RouteKind::Manufacturing, Some(design_id.to_owned())));
                    }
                }
                // `GET /design/{design_id}/artifact/{kind}`: both segments
                // are validated by the route handler against strict patterns;
                // a slash inside either one is not this route.
                if let Some((design_id, kind)) = rest.split_once("/artifact/") {
                    if !design_id.is_empty()
                        && !design_id.contains('/')
                        && !kind.is_empty()
                        && !kind.contains('/')
                    {
                        return Some((RouteKind::Artifact, Some(format!("{design_id}/{kind}"))));
                    }
                }
            }
            return None;
        }
    };
    Some((kind, None))
}

/// The methods a route accepts.
fn allowed_methods(kind: RouteKind) -> &'static [Method] {
    match kind {
        RouteKind::Health
        | RouteKind::Integrations
        | RouteKind::Providers
        | RouteKind::ProviderModels
        | RouteKind::ProvidersCad
        | RouteKind::ProvidersAnalysis
        | RouteKind::Journal
        | RouteKind::JournalVerify
        | RouteKind::Drawing
        | RouteKind::Section
        | RouteKind::Compare
        | RouteKind::Feature
        | RouteKind::Manufacturing
        | RouteKind::Artifact
        | RouteKind::StoredDesign
        | RouteKind::ReferenceImages
        | RouteKind::ReferenceImageProxy
        | RouteKind::Storage => &[Method::GET],
        RouteKind::Settings | RouteKind::Workspace | RouteKind::OpenDesign => {
            &[Method::GET, Method::POST]
        }
        RouteKind::Conversations => &[Method::GET, Method::DELETE],
        RouteKind::ConversationItem => &[Method::GET, Method::PUT, Method::DELETE],
        RouteKind::Preferences => &[Method::GET, Method::PUT],
        RouteKind::Preview
        | RouteKind::Export
        | RouteKind::Handoff
        | RouteKind::Chat
        | RouteKind::Calc
        | RouteKind::Datasheet
        | RouteKind::Analyze
        | RouteKind::Design
        | RouteKind::Import
        | RouteKind::StoragePrune => &[Method::POST],
    }
}

/// The body limit of one route.
///
/// The view-only STEP import has its own ceiling: the resolved
/// `DAWN_CAD_STEP_IMPORT_MAX_BYTES` value, which is the same value the worker
/// enforces. Every other route keeps the shared Studio limit.
fn body_limit(kind: Option<RouteKind>, shared: usize, import_limit: usize) -> usize {
    match kind {
        Some(RouteKind::Import) => import_limit,
        Some(RouteKind::Datasheet) => crate::datasheet::MAX_DATASHEET_BYTES,
        Some(RouteKind::ConversationItem) => {
            shared.max(crate::client_state::MAX_CONVERSATION_BYTES)
        }
        _ => shared,
    }
}

struct State {
    data_dir: PathBuf,
    token: String,
    max_body_bytes: usize,
    import_max_bytes: usize,
    static_root: Option<StaticRoot>,
    launch_nonce: Option<String>,
    custom_environ: Option<BTreeMap<String, String>>,
    step_exporter: Arc<dyn crate::geometry::StepExporter>,
    transport: Arc<dyn HttpTransport>,
    /// Whether the embedding/tests supplied a custom transport. A mocked
    /// transport skips the optional Concept Mode web-reference lookup.
    transport_override: bool,
    catalog: crate::providers::catalog::ModelCatalog,
    backend: Option<Arc<dyn GeometryBackend>>,
    workspaces: crate::workspace::WorkspaceStore,
    client_state: crate::client_state::ClientStateStore,
    credential_store_mode: crate::keychain::CredentialStoreMode,
    credential_vault: Arc<dyn crate::keychain::CredentialVault>,
    storage_quota_bytes: Option<u64>,
}

impl State {
    fn base_environ(&self) -> BTreeMap<String, String> {
        match &self.custom_environ {
            Some(environ) => environ.clone(),
            None => crate::boundary::process_environ(),
        }
    }

    /// The environment view and the stored keys read together, like the
    /// source's `effective_environ` + credential status per request.
    fn environ_and_stored(
        &self,
    ) -> Result<
        (BTreeMap<String, String>, StoredKeys, StoredOptions),
        crate::settings::SettingsReadError,
    > {
        let (settings, _) = read_stored_settings_with_vault(
            Some(&self.data_dir),
            self.credential_store_mode,
            Some(self.credential_vault.as_ref()),
        )?;
        Ok((
            effective_environ(&self.base_environ(), &settings.keys),
            settings.keys,
            settings.options,
        ))
    }

    fn active_credential_backend(&self) -> crate::keychain::ActiveCredentialBackend {
        if self.credential_store_mode != crate::keychain::CredentialStoreMode::File
            && self.credential_vault.is_available()
        {
            self.credential_vault.backend()
        } else {
            crate::keychain::ActiveCredentialBackend::File
        }
    }
}

/// A bound, ready-to-serve Studio service.
pub struct StudioService {
    state: Arc<State>,
}

impl StudioService {
    /// Build the service, resolve the launch token and create the data dir.
    ///
    /// # Errors
    ///
    /// Returns a sanitized startup error for an invalid body limit, token,
    /// data directory or HTTPS client.
    pub fn new(config: StudioConfig) -> Result<Self, StartupError> {
        let limit =
            StudioConfig::validate_body_limit(config.max_body_bytes).map_err(StartupError)?;
        let state_env: BTreeMap<String, String> = match &config.environ {
            Some(environ) => environ.clone().into_iter().collect(),
            None => crate::boundary::process_environ(),
        };
        // The STEP import ceiling is one setting, shared with the Python
        // worker: the same variable, the same parsing, the same default and
        // the same refusal. The front door enforces it on the public import
        // route and hands the resolved value to the worker it launches, so
        // the two sides always accept exactly the same body.
        let import_max_bytes = match config.import_max_bytes {
            Some(value) => crate::step_limit::validate_step_import_max_bytes(
                i64::try_from(value).unwrap_or(i64::MAX),
            )
            .map_err(StartupError)?,
            None => crate::step_limit::resolve_step_import_max_bytes(&state_env)
                .map_err(StartupError)?,
        };
        let data_dir = match config.data_dir {
            Some(path) => path,
            None => crate::boundary::default_studio_data_dir(&state_env),
        };
        std::fs::create_dir_all(&data_dir).map_err(|_| {
            StartupError("the studio data directory could not be created".to_owned())
        })?;
        let static_root = config.static_root.and_then(StaticRoot::new);
        let launch_nonce = launch_nonce_from(&state_env);
        let token = match config.api_token {
            Some(token) => {
                // An explicitly supplied token is validated verbatim, like
                // `BearerTokenMiddleware`; only the environment path strips.
                crate::boundary::validate_studio_token(&token).map_err(StartupError)?;
                token
            }
            None => resolve_studio_token(
                &data_dir,
                state_env.get(STUDIO_TOKEN_ENV_VAR).map(String::as_str),
            )
            .map_err(StartupError)?,
        };
        let transport_override = config.transport.is_some();
        let transport = match config.transport {
            Some(transport) => transport,
            None => Arc::new(ReqwestTransport::new().map_err(StartupError)?),
        };
        let credential_store_mode = crate::keychain::CredentialStoreMode::from_environ(&state_env);
        let credential_vault: Arc<dyn crate::keychain::CredentialVault> =
            Arc::new(crate::keychain::SystemVault::new(&data_dir));
        let storage_quota_bytes = crate::storage::quota_bytes_from_environ(&state_env);
        Ok(Self {
            state: Arc::new(State {
                workspaces: crate::workspace::WorkspaceStore::new(&data_dir),
                client_state: crate::client_state::ClientStateStore::new(&data_dir),
                data_dir,
                token,
                max_body_bytes: limit,
                import_max_bytes,
                static_root,
                launch_nonce,
                custom_environ: config.environ.map(|environ| environ.into_iter().collect()),
                step_exporter: config.step_exporter,
                transport,
                transport_override,
                catalog: crate::providers::catalog::ModelCatalog::new(),
                backend: config.geometry_backend,
                credential_store_mode,
                credential_vault,
                storage_quota_bytes,
            }),
        })
    }

    /// The STEP import ceiling this service enforces.
    ///
    /// The value is the one the Python worker was launched with, so the
    /// front door and the worker accept exactly the same body.
    #[must_use]
    pub fn import_max_bytes(&self) -> usize {
        self.state.import_max_bytes
    }

    /// The current STEP capability of the configured exporter.
    #[must_use]
    pub fn step_capability(&self) -> crate::geometry::StepCapability {
        self.state.step_exporter.capability()
    }

    /// The geometry backend the service proxies to.
    #[must_use]
    pub fn geometry_backend(&self) -> Option<Arc<dyn GeometryBackend>> {
        self.state.backend.clone()
    }

    /// Serve HTTP/1.1 until `shutdown` resolves.
    ///
    /// # Errors
    ///
    /// Returns an I/O error only when the accept loop fails fatally.
    pub async fn serve<F>(self, listener: TcpListener, shutdown: F) -> io::Result<()>
    where
        F: Future<Output = ()> + Send,
    {
        let graceful = hyper_util::server::graceful::GracefulShutdown::new();
        let mut shutdown = std::pin::pin!(shutdown);
        loop {
            tokio::select! {
                accepted = listener.accept() => {
                    let (stream, _peer) = match accepted {
                        Ok(value) => value,
                        Err(error) => {
                            if is_transient_accept_error(&error) {
                                continue;
                            }
                            return Err(error);
                        }
                    };
                    let state = Arc::clone(&self.state);
                    let connection = hyper::server::conn::http1::Builder::new()
                        .serve_connection(
                            TokioIo::new(stream),
                            service_fn(move |request| {
                                let state = Arc::clone(&state);
                                async move {
                                    let response = handle_request(state, request).await;
                                    Ok::<_, Infallible>(response)
                                }
                            }),
                        );
                    let watched = graceful.watch(connection);
                    tokio::spawn(async move {
                        let _ = watched.await;
                    });
                }
                () = &mut shutdown => break,
            }
        }
        let _ = tokio::time::timeout(Duration::from_secs(5), graceful.shutdown()).await;
        Ok(())
    }
}

fn is_transient_accept_error(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::ConnectionAborted
            | io::ErrorKind::ConnectionReset
            | io::ErrorKind::Interrupted
            | io::ErrorKind::WouldBlock
            | io::ErrorKind::TimedOut
    )
}

/// The launch nonce, when the environment carries a header-safe one.
///
/// The shell mints a base64url token and requires it back on `/health` to
/// prove that the process answering is its own child. The value never enters
/// the response body, and a value that could not be written as a header is
/// ignored rather than sanitized into a different token.
fn launch_nonce_from(environ: &BTreeMap<String, String>) -> Option<String> {
    let raw = environ.get(LAUNCH_NONCE_ENV_VAR)?;
    let nonce = pytext::trim(raw);
    if nonce.is_empty() || nonce.len() > MAX_LAUNCH_NONCE_LENGTH {
        return None;
    }
    if !nonce.bytes().all(|byte| (0x21..=0x7e).contains(&byte)) {
        return None;
    }
    Some(nonce.to_owned())
}

/// Which security header profile a response carries.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HeaderProfile {
    /// The API header set: `cache-control: no-store` and the SPEC §10.3 CSP.
    Api,
    /// A static file: the same headers, with the file's cache policy and,
    /// for HTML, the CSP that allows a same-origin or blob worker.
    Static {
        html: bool,
        cache_control: &'static str,
    },
}

struct OutResponse {
    status: StatusCode,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
    challenge: Option<String>,
    profile: HeaderProfile,
}

impl OutResponse {
    fn json(status: StatusCode, body: Vec<u8>) -> Self {
        Self {
            status,
            headers: vec![
                ("content-type".to_owned(), "application/json".to_owned()),
                ("content-length".to_owned(), body.len().to_string()),
            ],
            body,
            challenge: None,
            profile: HeaderProfile::Api,
        }
    }

    /// A successful static file answer.
    fn static_file(
        media_type: &str,
        cache_control: &'static str,
        html: bool,
        body: Vec<u8>,
    ) -> Self {
        Self {
            status: StatusCode::OK,
            headers: vec![
                ("content-type".to_owned(), media_type.to_owned()),
                ("content-length".to_owned(), body.len().to_string()),
            ],
            body,
            challenge: None,
            profile: HeaderProfile::Static {
                html,
                cache_control,
            },
        }
    }

    fn redirect(location: String) -> Self {
        Self {
            status: StatusCode::TEMPORARY_REDIRECT,
            headers: vec![
                ("location".to_owned(), location),
                ("content-length".to_owned(), "0".to_owned()),
            ],
            body: Vec::new(),
            challenge: None,
            profile: HeaderProfile::Api,
        }
    }

    fn with_challenge(mut self, challenge: &str) -> Self {
        self.challenge = Some(challenge.to_owned());
        self
    }
}

fn ordered(error: FlatError) -> OutResponse {
    match error.ordered_body().to_bytes() {
        Ok(body) => OutResponse::json(
            StatusCode::from_u16(error.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            body,
        ),
        Err(_) => internal_error(),
    }
}

fn sorted(error: FlatError) -> OutResponse {
    match error.sorted_body().to_sorted_ascii_bytes() {
        Ok(body) => OutResponse::json(
            StatusCode::from_u16(error.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            body,
        ),
        Err(_) => internal_error(),
    }
}

fn internal_error() -> OutResponse {
    let body = FlatError::new(500, "internal_error", INTERNAL_ERROR_MESSAGE, Vec::new())
        .ordered_body()
        .to_bytes()
        .unwrap_or_else(|_| b"{\"code\":\"internal_error\",\"message\":\"the studio request could not be completed\",\"details\":[]}".to_vec());
    OutResponse::json(StatusCode::INTERNAL_SERVER_ERROR, body)
}

/// Response body supporting both buffered API answers and live SSE streams.
enum StudioBody {
    Full(Full<Bytes>),
    Stream(SseStreamBody),
}

struct SseStreamBody {
    rx: tokio::sync::mpsc::Receiver<Bytes>,
    abort_on_drop: Option<tokio::task::AbortHandle>,
}

impl Drop for SseStreamBody {
    fn drop(&mut self) {
        if let Some(handle) = self.abort_on_drop.take() {
            handle.abort();
        }
    }
}

impl Body for StudioBody {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Self::Data>, Self::Error>>> {
        match &mut *self {
            Self::Full(inner) => Pin::new(inner).poll_frame(cx),
            Self::Stream(stream) => match stream.rx.poll_recv(cx) {
                Poll::Ready(Some(chunk)) => Poll::Ready(Some(Ok(Frame::data(chunk)))),
                Poll::Ready(None) => Poll::Ready(None),
                Poll::Pending => Poll::Pending,
            },
        }
    }

    fn is_end_stream(&self) -> bool {
        match self {
            Self::Full(inner) => inner.is_end_stream(),
            Self::Stream(_) => false,
        }
    }
}

fn wants_event_stream(headers: &SavedHeaders, query: Option<&str>) -> bool {
    let accept_sse = headers
        .values(ACCEPT)
        .iter()
        .any(|value| value.to_ascii_lowercase().contains("text/event-stream"));
    let query_sse = query.is_some_and(|raw| {
        raw.split('&')
            .any(|pair| matches!(pair, "stream=1" | "stream=true" | "stream=yes"))
    });
    accept_sse || query_sse
}

fn format_sse_frame(event: &str, data: &str) -> Bytes {
    let mut out = String::with_capacity(event.len() + data.len() + 16);
    out.push_str("event: ");
    out.push_str(event);
    out.push('\n');
    for line in data.split('\n') {
        out.push_str("data: ");
        out.push_str(line.trim_end_matches('\r'));
        out.push('\n');
    }
    out.push('\n');
    Bytes::from(out)
}

async fn handle_request(state: Arc<State>, request: Request<Incoming>) -> Response<StudioBody> {
    let method = request.method().clone();
    let raw_path = request.uri().path().to_owned();
    let raw_query = request.uri().query().map(str::to_owned);
    let decoded_path = percent_decode(&raw_path);
    let classified = classify(&decoded_path);
    let route_kind = classified.as_ref().map(|(kind, _)| *kind);

    // 1. Host guard.
    let hosts = header_values(&request, HOST);
    if hosts.len() != 1 || !is_permitted_authority(&hosts[0]) {
        return finish(
            sorted(FlatError::new(
                421,
                "invalid_host",
                HOST_REFUSED_MESSAGE,
                Vec::new(),
            )),
            method == Method::HEAD,
        );
    }

    // 2. Body size: declared first, then streamed, before Origin/token. The
    //    limit is the route's own: the STEP import has a dedicated one.
    let limit = body_limit(route_kind, state.max_body_bytes, state.import_max_bytes);
    let declared = declared_length(&header_values(&request, CONTENT_LENGTH));
    if declared.is_some_and(|value| value > limit as u128) {
        return finish(too_large(limit), method == Method::HEAD);
    }
    let headers = SavedHeaders::from_headers(request.headers());
    let body = match read_bounded_body(request.into_body(), limit).await {
        Ok(body) => body,
        Err(BodyReadError::TooLarge) => {
            return finish(too_large(limit), method == Method::HEAD);
        }
        Err(BodyReadError::Read) => {
            return finish(
                ordered(FlatError::new(
                    400,
                    "request_rejected",
                    REQUEST_REJECTED_MESSAGE,
                    vec!["There was an error parsing the body".to_owned()],
                )),
                method == Method::HEAD,
            );
        }
    };

    // 3. Same-origin guard.
    let origins = headers.values(ORIGIN);
    if !origins.is_empty() {
        if origins.len() != 1 {
            return finish(cross_origin(), method == Method::HEAD);
        }
        let origin = match parse_origin_header(&origins[0]) {
            OriginParse::Valid(origin) => origin,
            OriginParse::Rejected => {
                return finish(cross_origin(), method == Method::HEAD);
            }
            OriginParse::Malformed => {
                eprintln!("unhandled studio failure: ValueError");
                return finish(internal_error(), method == Method::HEAD);
            }
        };
        let host_values = headers.values(HOST);
        if host_values.len() != 1 {
            return finish(cross_origin(), method == Method::HEAD);
        }
        let Some(authority) = parse_host_authority(&host_values[0]) else {
            return finish(cross_origin(), method == Method::HEAD);
        };
        if !origins_match(&origin, &authority) {
            return finish(cross_origin(), method == Method::HEAD);
        }
    }

    // 4. Bearer token on every mutating method.
    if is_mutating(&method) && !bearer_matches(&headers.values(AUTHORIZATION), &state.token) {
        return finish(
            sorted(FlatError::new(
                401,
                "unauthorized",
                TOKEN_REQUIRED_MESSAGE,
                Vec::new(),
            ))
            .with_challenge(STUDIO_BEARER_REALM),
            method == Method::HEAD,
        );
    }

    // 5. Static UI files: GET/HEAD only, never /api, and only after the Host,
    //    Origin and mutating-bearer gates above. A static GET carries no
    //    bearer token: a page load cannot send one. Without a configured
    //    root a non-/api GET falls through to the router's JSON 404.
    if (method == Method::GET || method == Method::HEAD) && !is_reserved_api_path(&decoded_path) {
        if let Some(static_root) = &state.static_root {
            return finish(
                serve_static(static_root, &raw_path).await,
                method == Method::HEAD,
            );
        }
    }

    // 6. Router.
    let Some((kind, design_id)) = classified else {
        if let Some(alternate) = redirect_alternate(&decoded_path) {
            if let Some((alternate_kind, _)) = classify(&alternate) {
                if allowed_methods(alternate_kind).contains(&method) {
                    let host = headers.values(HOST).into_iter().next().unwrap_or_default();
                    let mut location = format!("http://{host}{alternate}");
                    if let Some(query) = &raw_query {
                        location.push('?');
                        location.push_str(query);
                    }
                    return finish(OutResponse::redirect(location), method == Method::HEAD);
                }
            }
        }
        return finish(
            ordered(FlatError::new(
                404,
                "not_found",
                UNKNOWN_ROUTE_MESSAGE,
                Vec::new(),
            )),
            method == Method::HEAD,
        );
    };
    if !allowed_methods(kind).contains(&method) {
        return finish(
            ordered(FlatError::new(
                405,
                "method_not_allowed",
                METHOD_NOT_ALLOWED_MESSAGE,
                Vec::new(),
            )),
            method == Method::HEAD,
        );
    }

    // 7. The read-only design, journal, CAD provider and model-catalog
    //    routes carry their own bearer gate, like the source's
    //    `_require_bearer`.
    if kind.requires_route_bearer() && !bearer_matches(&headers.values(AUTHORIZATION), &state.token)
    {
        return finish(
            sorted(FlatError::new(
                401,
                "unauthorized",
                TOKEN_REQUIRED_MESSAGE,
                Vec::new(),
            ))
            .with_challenge(ROUTE_BEARER_CHALLENGE),
            method == Method::HEAD,
        );
    }

    let content_type = headers.values(CONTENT_TYPE).into_iter().next();
    if kind == RouteKind::Chat
        && method == Method::POST
        && wants_event_stream(&headers, raw_query.as_deref())
    {
        return chat_sse_response(Arc::clone(&state), &body, content_type.as_deref()).await;
    }
    let response = route(
        Arc::clone(&state),
        kind,
        design_id.as_deref(),
        &method,
        &body,
        content_type.as_deref(),
        raw_query.as_deref(),
    )
    .await;
    finish(response, method == Method::HEAD)
}

async fn chat_sse_response(
    state: Arc<State>,
    body: &[u8],
    content_type: Option<&str>,
) -> Response<StudioBody> {
    let map = match parse_json_body(body, content_type) {
        Ok(map) => map,
        Err(RequestParseError::Missing) => {
            return finish(
                ordered(FlatError::new(
                    422,
                    "invalid_request",
                    VALIDATION_MESSAGE,
                    vec!["body: missing: Field required".to_owned()],
                )),
                false,
            );
        }
        Err(RequestParseError::ModelAttributes) => {
            return finish(
                ordered(FlatError::new(
                    422,
                    "invalid_request",
                    VALIDATION_MESSAGE,
                    vec![
                        "body: model_attributes_type: Input should be a valid dictionary or object to extract fields from"
                            .to_owned(),
                    ],
                )),
                false,
            );
        }
        Err(RequestParseError::InvalidJson(offset)) => {
            return finish(
                ordered(FlatError::new(
                    422,
                    "invalid_request",
                    VALIDATION_MESSAGE,
                    vec![format!("body.{offset}: json_invalid: JSON decode error")],
                )),
                false,
            );
        }
        Err(RequestParseError::Rejected) => {
            return finish(
                ordered(FlatError::new(
                    400,
                    "request_rejected",
                    REQUEST_REJECTED_MESSAGE,
                    vec!["There was an error parsing the body".to_owned()],
                )),
                false,
            );
        }
    };
    let chat_request = match validate_chat(&map) {
        Ok(request) => request,
        Err(error) => return finish(ordered(error), false),
    };
    let (chunk_tx, chunk_rx) = tokio::sync::mpsc::channel::<Bytes>(64);
    let (event_tx, mut event_rx) =
        tokio::sync::mpsc::unbounded_channel::<crate::providers::remote::LiveChatEvent>();
    let worker = tokio::spawn(async move {
        let forward_tx = chunk_tx.clone();
        let forwarder = tokio::spawn(async move {
            while let Some(event) = event_rx.recv().await {
                let frame = match event {
                    crate::providers::remote::LiveChatEvent::Delta(text) => {
                        format_sse_frame("delta", &serde_json::json!({ "text": text }).to_string())
                    }
                    crate::providers::remote::LiveChatEvent::Reasoning(text) => format_sse_frame(
                        "reasoning",
                        &serde_json::json!({ "text": text }).to_string(),
                    ),
                    crate::providers::remote::LiveChatEvent::Stage {
                        stage,
                        done,
                        total,
                        part,
                        note,
                    } => format_sse_frame(
                        "stage",
                        &serde_json::json!({
                            "stage": stage,
                            "done": done,
                            "total": total,
                            "part": part,
                            "note": note,
                        })
                        .to_string(),
                    ),
                };
                if forward_tx.send(frame).await.is_err() {
                    break;
                }
            }
        });
        let outcome = crate::providers::remote::LIVE_CHAT_EVENTS
            .scope(event_tx, chat_route(state, chat_request))
            .await;
        // `event_tx` dropped when scope finishes; let buffered events flush.
        let _ = forwarder.await;
        let payload = String::from_utf8_lossy(&outcome.body);
        let terminal = if outcome.status.is_success() {
            format_sse_frame("done", &payload)
        } else {
            let error_value: Value = serde_json::from_slice(&outcome.body)
                .unwrap_or_else(|_| serde_json::json!({ "message": payload }));
            format_sse_frame(
                "error",
                &serde_json::json!({
                    "status": outcome.status.as_u16(),
                    "error": error_value,
                })
                .to_string(),
            )
        };
        let _ = chunk_tx.send(terminal).await;
    });

    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header("content-type", "text/event-stream; charset=utf-8")
        .header("x-accel-buffering", "no");
    for (name, value) in security_headers(HeaderProfile::Api) {
        builder = builder.header(name, value);
    }
    builder
        .body(StudioBody::Stream(SseStreamBody {
            rx: chunk_rx,
            abort_on_drop: Some(worker.abort_handle()),
        }))
        .unwrap_or_else(|_| finish(internal_error(), false))
}

fn too_large(limit: usize) -> OutResponse {
    sorted(FlatError::new(
        413,
        "payload_too_large",
        PAYLOAD_TOO_LARGE_MESSAGE,
        vec![format!("the request body must not exceed {limit} bytes")],
    ))
}

fn cross_origin() -> OutResponse {
    sorted(FlatError::new(
        403,
        "cross_origin_denied",
        "the studio serves no cross-origin client",
        Vec::new(),
    ))
}

fn finish(response: OutResponse, head_request: bool) -> Response<StudioBody> {
    let mut builder = Response::builder().status(response.status);
    let mut headers = response.headers;
    if let Some(challenge) = &response.challenge {
        headers.push(("www-authenticate".to_owned(), challenge.clone()));
    } else if response.status == StatusCode::UNAUTHORIZED {
        headers.push((
            "www-authenticate".to_owned(),
            STUDIO_BEARER_REALM.to_owned(),
        ));
    }
    // The front door's own header set always wins. A proxied worker answer,
    // a static file or a route handler may add headers, but none of them may
    // replace a security header: the worker is a separate, less trusted
    // component, and the origin that carries the bearer token is this one.
    headers.retain(|(name, _)| {
        let lowered = name.to_ascii_lowercase();
        !SECURITY_HEADERS
            .iter()
            .any(|(security, _)| *security == lowered)
    });
    for (name, value) in security_headers(response.profile) {
        headers.push((name.to_owned(), value));
    }
    for (name, value) in headers {
        builder = builder.header(name, value);
    }
    let body = if head_request {
        StudioBody::Full(Full::new(Bytes::new()))
    } else {
        StudioBody::Full(Full::new(Bytes::from(response.body)))
    };
    builder.body(body).unwrap_or_else(|_| {
        Response::new(StudioBody::Full(Full::new(Bytes::from_static(
            b"{\"code\":\"internal_error\",\"message\":\"the studio request could not be completed\",\"details\":[]}",
        ))))
    })
}

/// The security header set of one response profile.
///
/// The API answers `no-store`. A static `index.html` must revalidate so a
/// rebuild is picked up, and a content-hashed asset is immutable; the HTML
/// CSP adds `worker-src 'self' blob:` to the API CSP while keeping every
/// script same-origin.
fn security_headers(profile: HeaderProfile) -> Vec<(&'static str, String)> {
    let (cache_control, csp) = match profile {
        HeaderProfile::Api => ("no-store", API_CSP),
        HeaderProfile::Static {
            html,
            cache_control,
        } => (cache_control, if html { STATIC_HTML_CSP } else { API_CSP }),
    };
    vec![
        ("cache-control", cache_control.to_owned()),
        ("content-security-policy", csp.to_owned()),
        ("cross-origin-opener-policy", "same-origin".to_owned()),
        ("cross-origin-resource-policy", "same-origin".to_owned()),
        ("referrer-policy", "no-referrer".to_owned()),
        ("x-content-type-options", "nosniff".to_owned()),
        ("x-frame-options", "DENY".to_owned()),
    ]
}

struct SavedHeaders {
    values: Vec<(String, String)>,
}

impl SavedHeaders {
    fn from_headers(headers: &hyper::HeaderMap) -> Self {
        let mut values = Vec::new();
        for (name, value) in headers {
            values.push((
                name.as_str().to_ascii_lowercase(),
                header_value_text(value.as_bytes()),
            ));
        }
        Self { values }
    }

    fn values(&self, name: hyper::header::HeaderName) -> Vec<String> {
        let wanted = name.as_str();
        self.values
            .iter()
            .filter(|(key, _)| key == wanted)
            .map(|(_, value)| value.clone())
            .collect()
    }
}

fn header_values(request: &Request<Incoming>, name: hyper::header::HeaderName) -> Vec<String> {
    request
        .headers()
        .get_all(name)
        .iter()
        .map(|value| header_value_text(value.as_bytes()))
        .collect()
}

fn declared_length(values: &[String]) -> Option<u128> {
    let raw = values.first()?;
    let candidate = pytext::trim(raw);
    if candidate.is_empty() || !candidate.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    // Python parses an arbitrarily long integer; anything beyond u128 is
    // necessarily larger than the configured cap.
    candidate.parse::<u128>().ok().or(Some(u128::MAX))
}

enum BodyReadError {
    TooLarge,
    Read,
}

async fn read_bounded_body(mut body: Incoming, limit: usize) -> Result<Vec<u8>, BodyReadError> {
    let mut collected = Vec::new();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|_| BodyReadError::Read)?;
        let Ok(data) = frame.into_data() else {
            continue;
        };
        if collected.len() + data.len() > limit {
            return Err(BodyReadError::TooLarge);
        }
        collected.extend_from_slice(&data);
    }
    Ok(collected)
}

fn is_mutating(method: &Method) -> bool {
    matches!(
        *method,
        Method::DELETE | Method::PATCH | Method::POST | Method::PUT
    )
}

fn bearer_matches(values: &[String], expected: &str) -> bool {
    if values.len() != 1 {
        return false;
    }
    let Some((scheme, credential)) = values[0].split_once(' ') else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("bearer") {
        return false;
    }
    let token = pytext::trim(credential);
    if token.is_empty() || token.chars().count() > 512 {
        return false;
    }
    constant_time_eq(token.as_bytes(), expected.as_bytes())
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut difference = 0u8;
    for (first, second) in left.iter().zip(right) {
        difference |= first ^ second;
    }
    difference == 0
}

/// Starlette's `redirect_slashes`: a known route with the opposite trailing
/// slash redirects with 307 before method dispatch.
fn redirect_alternate(path: &str) -> Option<String> {
    if path.len() > 1 && path.ends_with('/') {
        Some(path.trim_end_matches('/').to_owned())
    } else if !path.ends_with('/') {
        Some(format!("{path}/"))
    } else {
        None
    }
}

fn percent_decode(path: &str) -> String {
    let bytes = path.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let (Some(high), Some(low)) =
                (hex_value(bytes[index + 1]), hex_value(bytes[index + 2]))
            {
                decoded.push((high << 4) | low);
                index += 3;
                continue;
            }
        }
        decoded.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

fn query_parameter(query: Option<&str>, name: &str) -> Option<String> {
    let query = query?;
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        let key = percent_decode(&key.replace('+', " "));
        if key == name {
            return Some(percent_decode(&value.replace('+', " ")));
        }
    }
    None
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Serve one static GET/HEAD request from the fixed root.
///
/// The lookup and the read run on the blocking pool: a static file is read
/// once per request and must not stall the async accept loop. A lookup that
/// is hostile, missing, or unreadable answers the standard sorted 404.
async fn serve_static(root: &StaticRoot, raw_path: &str) -> OutResponse {
    let root = root.clone();
    let raw_path = raw_path.to_owned();
    let found = tokio::task::spawn_blocking(move || lookup(&root, &raw_path))
        .await
        .unwrap_or(StaticLookup::Missing);
    let StaticLookup::File(path) = found else {
        return static_not_found();
    };
    let read = tokio::task::spawn_blocking(move || {
        let data = std::fs::read(&path)?;
        Ok::<_, io::Error>((
            data,
            media_type_for(&path),
            cache_control_for(&path),
            is_html_asset(&path),
        ))
    })
    .await;
    match read {
        Ok(Ok((data, media, cache, html))) => OutResponse::static_file(media, cache, html, data),
        _ => static_not_found(),
    }
}

fn static_not_found() -> OutResponse {
    // The static middleware answers the same sorted JSON refusal as the
    // router, so a missing asset is never mistaken for a page.
    sorted(FlatError::new(
        404,
        "not_found",
        UNKNOWN_ROUTE_MESSAGE,
        Vec::new(),
    ))
}

async fn route(
    state: Arc<State>,
    kind: RouteKind,
    design_id: Option<&str>,
    method: &Method,
    body: &[u8],
    content_type: Option<&str>,
    query: Option<&str>,
) -> OutResponse {
    match kind {
        RouteKind::Workspace => {
            let id = design_id.unwrap_or_default();
            if *method == Method::GET {
                return match state.workspaces.read(id).await {
                    Ok(workspace) => value_response(workspace.snapshot()),
                    Err(error) => sorted(error),
                };
            }
            with_request(
                body,
                content_type,
                |map| Ok(map.clone()),
                |map| async move {
                    match workspace_action(state, id, &map).await {
                        Ok(value) => value_response(value),
                        Err(error) => sorted(error),
                    }
                },
            )
            .await
        }
        RouteKind::OpenDesign => {
            let id = design_id.unwrap_or_default();
            if !valid_design_id(id) {
                return sorted(FlatError::new(
                    422,
                    "invalid_request",
                    VALIDATION_MESSAGE,
                    vec!["the design id is not a sha256 digest".to_owned()],
                ));
            }
            if *method == Method::GET {
                return value_response(
                    serde_json::json!({"freecad_available": freecad_gui_available()}),
                );
            }
            with_request(
                body,
                content_type,
                |map| {
                    let cad = map.get("cad").and_then(Value::as_str);
                    let mode = map.get("mode").and_then(Value::as_str).unwrap_or("open");
                    if map.keys().all(|key| key == "cad" || key == "mode")
                        && matches!(cad, Some("freecad" | "solidedge"))
                        && matches!(mode, "open" | "live")
                        && (!map.contains_key("mode") || map.get("mode").and_then(Value::as_str).is_some())
                    {
                        Ok((cad.unwrap().to_owned(), mode.to_owned()))
                    } else {
                        Err(FlatError::new(422, "invalid_request", VALIDATION_MESSAGE,
                            vec!["cad must be freecad or solidedge and mode must be open or live; no other fields are accepted".to_owned()]))
                    }
                },
                |(cad, mode)| async move {
                    if cad == "solidedge" {
                        return sorted(FlatError::new(
                            501,
                            "not_implemented",
                            "Solid Edge live opening requires the Windows bridge",
                            vec![],
                        ));
                    }
                    let Some(backend) = &state.backend else {
                        return geometry_unavailable(
                            "no geometry worker is attached to this studio",
                        );
                    };
                    match backend.open_design(id, &mode).await {
                        Ok(response) => worker_response(response),
                        Err(error) => backend_failure(error),
                    }
                },
            )
            .await
        }
        RouteKind::Health => health(&state).await,
        RouteKind::Integrations => integrations_response(),
        RouteKind::Providers => providers_response(&state).await,
        RouteKind::ProvidersAnalysis => analysis_providers_response().await,
        RouteKind::ProviderModels => provider_models_route(&state, design_id, query).await,
        RouteKind::Settings => {
            if *method == Method::GET {
                settings_get(&state).await
            } else {
                with_request(
                    body,
                    content_type,
                    validate_settings,
                    |request| async move { settings_post(state.clone(), request).await },
                )
                .await
            }
        }
        RouteKind::Conversations => {
            if *method == Method::GET {
                return match state.client_state.list_conversations().await {
                    Ok(conversations) => value_response(serde_json::json!({
                        "conversations": conversations,
                    })),
                    Err(error) => sorted(error),
                };
            }
            match state.client_state.clear_conversations().await {
                Ok(deleted) => value_response(serde_json::json!({ "deleted": deleted })),
                Err(error) => sorted(error),
            }
        }
        RouteKind::ConversationItem => {
            let id = design_id.unwrap_or_default();
            if *method == Method::GET {
                return match state.client_state.get_conversation(id).await {
                    Ok(item) => value_response(item),
                    Err(error) => sorted(error),
                };
            }
            if *method == Method::DELETE {
                return match state.client_state.delete_conversation(id).await {
                    Ok(deleted) => value_response(serde_json::json!({ "deleted": deleted })),
                    Err(error) => sorted(error),
                };
            }
            with_request(
                body,
                content_type,
                |map| Ok(map.clone()),
                |map| async move {
                    match state.client_state.put_conversation(id, map).await {
                        Ok(saved) => value_response(saved),
                        Err(error) => sorted(error),
                    }
                },
            )
            .await
        }
        RouteKind::Preferences => {
            if *method == Method::GET {
                return match state.client_state.get_preferences().await {
                    Ok(value) => value_response(value),
                    Err(error) => sorted(error),
                };
            }
            let replace = query.is_some_and(|raw| {
                raw.split('&')
                    .any(|pair| matches!(pair, "replace=1" | "replace=true"))
            });
            with_request(
                body,
                content_type,
                |map| Ok(map.clone()),
                |map| async move {
                    match state.client_state.put_preferences(map, !replace).await {
                        Ok(saved) => value_response(saved),
                        Err(error) => sorted(error),
                    }
                },
            )
            .await
        }
        RouteKind::Storage => {
            let data_dir = state.data_dir.clone();
            let quota = state.storage_quota_bytes;
            let mode = state.credential_store_mode;
            let backend = state.active_credential_backend();
            let snapshot = tokio::task::spawn_blocking(move || {
                crate::storage::inspect_storage(
                    &data_dir,
                    quota,
                    mode,
                    backend,
                    crate::storage::DEFAULT_KEEP_LATEST_DESIGNS,
                )
            })
            .await;
            match snapshot {
                Ok(Ok(value)) => value_response(value),
                Ok(Err(error)) => sorted(error),
                Err(_) => internal_error(),
            }
        }
        RouteKind::StoragePrune => {
            with_request(
                body,
                content_type,
                crate::storage::parse_prune_request,
                |request| async move {
                    let data_dir = state.data_dir.clone();
                    let quota = state.storage_quota_bytes;
                    let mode = state.credential_store_mode;
                    let backend = state.active_credential_backend();
                    let dry_run = request.dry_run;
                    let outcome = tokio::task::spawn_blocking(move || {
                        crate::storage::prune_storage(&data_dir, &request, quota, mode, backend)
                    })
                    .await;
                    if !dry_run {
                        state.client_state.checkpoint().await;
                    }
                    match outcome {
                        Ok(Ok(value)) => value_response(value),
                        Ok(Err(error)) => sorted(error),
                        Err(_) => internal_error(),
                    }
                },
            )
            .await
        }
        RouteKind::Chat => {
            with_request(body, content_type, validate_chat, |request| async move {
                chat_route(state.clone(), request).await
            })
            .await
        }
        RouteKind::Calc => {
            with_request(body, content_type, validate_calc, |request| async move {
                match crate::calc::evaluate(&request) {
                    Ok(result) => match serde_json::to_vec(&result) {
                        Ok(bytes) => OutResponse::json(StatusCode::OK, bytes),
                        Err(_) => internal_error(),
                    },
                    Err(detail) => sorted(FlatError::new(
                        422,
                        "invalid_request",
                        VALIDATION_MESSAGE,
                        vec![detail],
                    )),
                }
            })
            .await
        }
        RouteKind::Datasheet => datasheet_route(body, query).await,
        RouteKind::ReferenceImages => reference_images_route(&state, query).await,
        RouteKind::ReferenceImageProxy => reference_image_proxy_route(&state, query).await,
        RouteKind::Analyze => {
            with_request(
                body,
                content_type,
                validate_analyze_request,
                |request| {
                    let state = Arc::clone(&state);
                    async move { analyze_route(&state, request).await }
                },
            )
            .await
        }
        RouteKind::Preview
        | RouteKind::Export
        | RouteKind::Handoff
        | RouteKind::Design
        | RouteKind::Import
        | RouteKind::Journal
        | RouteKind::JournalVerify
        | RouteKind::Drawing
        | RouteKind::Section
        | RouteKind::Compare
        | RouteKind::Feature
        | RouteKind::Manufacturing
        | RouteKind::Artifact
        | RouteKind::StoredDesign
        | RouteKind::ProvidersCad => {
            proxy_route(&state, kind, design_id, method, body, content_type, query).await
        }
    }
}

fn freecad_gui_available() -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata("/usr/bin/freecad")
            .is_ok_and(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        false
    }
}

fn value_response(value: Value) -> OutResponse {
    match serde_json::to_vec(&value) {
        Ok(body) => OutResponse::json(StatusCode::OK, body),
        Err(_) => internal_error(),
    }
}

/// Reviewable workspace transactions. Geometry artifacts may be cached while
/// previewing; the committed model changes only in WorkspaceStore::transact.
async fn workspace_action(
    state: Arc<State>,
    id: &str,
    map: &serde_json::Map<String, Value>,
) -> Result<Value, FlatError> {
    let invalid = || {
        FlatError::new(
            422,
            "invalid_workspace_request",
            "an action and an integer expected_revision are required",
            Vec::new(),
        )
    };
    let action = map
        .get("action")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let expected = map
        .get("expected_revision")
        .and_then(Value::as_u64)
        .ok_or_else(invalid)?;
    let workspace = state.workspaces.read(id).await?;
    workspace.check_revision(expected)?;
    if matches!(action, "approve" | "reject" | "undo" | "redo") {
        return state
            .workspaces
            .transact(
                id,
                expected,
                action,
                map.get("proposal_id").and_then(Value::as_str),
            )
            .await;
    }
    if matches!(
        action,
        "freeze_part" | "unfreeze_part" | "set_part_material" | "add_mate" | "remove_mate"
    ) {
        let part_name = || {
            map.get("part")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
        };
        match action {
            "freeze_part" => {
                let part = part_name().ok_or_else(invalid)?;
                return state.workspaces.freeze_part(id, expected, part).await;
            }
            "unfreeze_part" => {
                let part = part_name().ok_or_else(invalid)?;
                return state.workspaces.unfreeze_part(id, expected, part).await;
            }
            "set_part_material" => {
                let part = part_name().ok_or_else(invalid)?;
                let material = match map.get("material") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(value)) => {
                        let trimmed = value.trim();
                        if trimmed.is_empty() {
                            None
                        } else {
                            Some(trimmed.to_owned())
                        }
                    }
                    Some(_) => return Err(invalid()),
                };
                return state
                    .workspaces
                    .set_part_material(id, expected, part, material)
                    .await;
            }
            "add_mate" => {
                let mate = map
                    .get("mate")
                    .and_then(Value::as_object)
                    .ok_or_else(invalid)?;
                let kind_text = mate
                    .get("kind")
                    .and_then(Value::as_str)
                    .ok_or_else(invalid)?;
                let kind: crate::bom::MateKind =
                    serde_json::from_value(Value::String(kind_text.to_owned()))
                        .map_err(|_| invalid())?;
                let required = |key: &str| -> Result<String, FlatError> {
                    mate.get(key)
                        .and_then(Value::as_str)
                        .filter(|value| !value.is_empty())
                        .map(str::to_owned)
                        .ok_or_else(invalid)
                };
                let offset_mm = match mate.get("offset_mm") {
                    None | Some(Value::Null) => 0.0,
                    Some(value) => value
                        .as_f64()
                        .filter(|offset| offset.is_finite())
                        .ok_or_else(invalid)?,
                };
                let constraint = crate::bom::MateConstraint {
                    id: mate
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                        .map(str::to_owned)
                        .unwrap_or_default(),
                    kind,
                    part_a: required("part_a")?,
                    datum_a: required("datum_a")?,
                    part_b: required("part_b")?,
                    datum_b: required("datum_b")?,
                    offset_mm,
                    status: "unresolved".to_owned(),
                    detail: None,
                };
                return state.workspaces.add_mate(id, expected, constraint).await;
            }
            "remove_mate" => {
                let mate_id = map
                    .get("mate_id")
                    .and_then(Value::as_str)
                    .filter(|value| !value.is_empty())
                    .ok_or_else(invalid)?;
                return state.workspaces.remove_mate(id, expected, mate_id).await;
            }
            _ => {}
        }
    }
    if !matches!(action, "propose" | "edit_feature" | "chat") {
        return Err(invalid());
    }
    let backend = state.backend.as_ref().ok_or_else(|| {
        FlatError::new(
            503,
            "geometry_worker_unavailable",
            GEOMETRY_UNAVAILABLE_MESSAGE,
            Vec::new(),
        )
    })?;
    let unavailable = || {
        FlatError::new(
            503,
            "workspace_preview_unavailable",
            "the preview could not be built or read; the committed model was not changed",
            Vec::new(),
        )
    };
    let mut chat = None;
    let design = if action == "chat" {
        let mut request_map = map
            .get("request")
            .and_then(Value::as_object)
            .cloned()
            .ok_or_else(invalid)?;
        // Edit against the server's head, never a client-supplied older model.
        if let Some(base) = &workspace.model().design_id {
            if request_map.get("provider").and_then(Value::as_str) != Some("local")
                && request_map
                    .get("cad_provider")
                    .and_then(Value::as_str)
                    .is_some()
            {
                request_map.insert("base_design_id".into(), Value::String(base.clone()));
            } else if request_map.contains_key("base_design_id") {
                return Err(FlatError::new(
                    422,
                    "workspace_edit_requires_model",
                    "editing an approved model requires a model provider and a CAD target",
                    Vec::new(),
                ));
            }
        } else if request_map.contains_key("base_design_id") {
            return Err(FlatError::new(
                422,
                "workspace_base_mismatch",
                "an empty workspace cannot edit another model; propose a design first",
                Vec::new(),
            ));
        }
        let request = validate_chat(&request_map)?;
        let response = chat_route(state.clone(), request).await;
        if !response.status.is_success() {
            let details = serde_json::from_slice::<Value>(&response.body)
                .ok()
                .and_then(|v| {
                    v.get("message")
                        .and_then(Value::as_str)
                        .and_then(crate::errors::safe_detail)
                        .map(str::to_owned)
                })
                .into_iter()
                .collect::<Vec<_>>();
            return Err(FlatError::new(
                response.status.as_u16(),
                "workspace_chat_failed",
                "the agent could not prepare a proposal; the committed model was not changed",
                details,
            ));
        }
        let mut answer: Value =
            serde_json::from_slice(&response.body).map_err(|_| unavailable())?;
        let candidate = answer
            .get_mut("design")
            .map(Value::take)
            .unwrap_or(Value::Null);
        chat = Some(answer);
        if candidate.is_null() {
            // Clarification is conversation only, and cannot replace a plan.
            let latest = state.workspaces.read(id).await?;
            return Ok(
                serde_json::json!({"workspace":latest.snapshot(),"chat":chat,"preview":null}),
            );
        }
        candidate
    } else {
        let provider = map
            .get("cad_provider")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(invalid)?;
        let intent = if action == "edit_feature" {
            let design_id = workspace.model().design_id.as_deref().ok_or_else(|| {
                FlatError::new(
                    409,
                    "workspace_empty",
                    "approve a design before editing a feature",
                    Vec::new(),
                )
            })?;
            let source = chat_design::load_base_design(backend.as_ref(), design_id)
                .await
                .map_err(|_| unavailable())?;
            let mut script: Value = serde_json::from_str(&source).map_err(|_| unavailable())?;
            let ci = map
                .get("component_index")
                .and_then(Value::as_u64)
                .and_then(|v| usize::try_from(v).ok())
                .ok_or_else(invalid)?;
            let si = map
                .get("step_index")
                .and_then(Value::as_u64)
                .and_then(|v| usize::try_from(v).ok())
                .ok_or_else(invalid)?;
            let parameters = map
                .get("parameters")
                .and_then(Value::as_object)
                .ok_or_else(invalid)?;
            crate::workspace::edit_parameters(&mut script, ci, si, parameters)?;
            serde_json::json!({"script":script})
        } else {
            map.get("intent")
                .filter(|v| v.is_object())
                .cloned()
                .ok_or_else(invalid)?
        };
        match chat_design::compile_design(backend.as_ref(), &intent, provider)
            .await
            .map_err(|_| unavailable())?
        {
            Ok(design) => design,
            Err(failure) => {
                return Err(FlatError::new(
                    failure.status,
                    "workspace_preview_failed",
                    "the proposed geometry was refused; the committed model was not changed",
                    failure.details,
                ));
            }
        }
    };
    let design_id = design
        .get("design_id")
        .and_then(Value::as_str)
        .filter(|s| valid_design_id(s))
        .ok_or_else(unavailable)?;
    let source = chat_design::load_base_design(backend.as_ref(), design_id)
        .await
        .map_err(|_| unavailable())?;
    let script: Value = serde_json::from_str(&source).map_err(|_| unavailable())?;
    let snapshot = state
        .workspaces
        .stage(id, expected, &design, &script)
        .await?;
    Ok(serde_json::json!({"workspace":snapshot,"preview":design,"chat":chat}))
}

fn not_found() -> OutResponse {
    ordered(FlatError::new(
        404,
        "not_found",
        UNKNOWN_ROUTE_MESSAGE,
        Vec::new(),
    ))
}

async fn with_request<T, F>(
    body: &[u8],
    content_type: Option<&str>,
    validate: impl FnOnce(&serde_json::Map<String, Value>) -> Result<T, FlatError>,
    handler: impl FnOnce(T) -> F,
) -> OutResponse
where
    F: Future<Output = OutResponse>,
{
    let map = match parse_json_body(body, content_type) {
        Ok(map) => map,
        Err(RequestParseError::Missing) => {
            return ordered(FlatError::new(
                422,
                "invalid_request",
                VALIDATION_MESSAGE,
                vec!["body: missing: Field required".to_owned()],
            ));
        }
        Err(RequestParseError::ModelAttributes) => {
            return ordered(FlatError::new(
                422,
                "invalid_request",
                VALIDATION_MESSAGE,
                vec![
                    "body: model_attributes_type: Input should be a valid dictionary or object to extract fields from"
                        .to_owned(),
                ],
            ));
        }
        Err(RequestParseError::InvalidJson(offset)) => {
            return ordered(FlatError::new(
                422,
                "invalid_request",
                VALIDATION_MESSAGE,
                vec![format!("body.{offset}: json_invalid: JSON decode error")],
            ));
        }
        Err(RequestParseError::Rejected) => {
            return ordered(FlatError::new(
                400,
                "request_rejected",
                REQUEST_REJECTED_MESSAGE,
                vec!["There was an error parsing the body".to_owned()],
            ));
        }
    };
    match validate(&map) {
        Ok(request) => handler(request).await,
        Err(error) => ordered(error),
    }
}

async fn health(state: &State) -> OutResponse {
    let (environ, stored, _options) = match state.environ_and_stored() {
        Ok(value) => value,
        Err(error) => {
            eprintln!(
                "unhandled studio failure: {}",
                error.python_exception_name()
            );
            return internal_error();
        }
    };
    let backend_health = match &state.backend {
        Some(backend) => backend.health().await,
        None => BackendHealth::unavailable(),
    };
    let integrations: Vec<Json> = build_registry()
        .iter()
        .map(|row| Json::String(row.id.to_owned()))
        .collect();
    let providers: Vec<Json> = PROVIDER_IDS
        .iter()
        .map(|id| Json::String((*id).to_owned()))
        .collect();
    let body = Json::object(vec![
        ("status", Json::String("ok".to_owned())),
        ("service", Json::String(SERVICE_NAME.to_owned())),
        ("version", Json::String(STUDIO_VERSION.to_owned())),
        ("workspace_api_version", Json::UInt(1)),
        (
            "offline",
            Json::Bool(!any_remote_route_available(&environ, &stored)),
        ),
        // The backend's own worst-case design-turn wall time, computed from
        // the real provider budgets (2 model calls + 2 builds). A client
        // derives its own deadline from this value instead of pinning one
        // that the design budget can outgrow.
        (
            "design_turn_budget_seconds",
            Json::UInt(crate::providers::design_turn_budget_seconds()),
        ),
        ("step_available", Json::Bool(backend_health.step_available)),
        (
            "design_available",
            Json::Bool(backend_health.design_available),
        ),
        ("integrations", Json::Array(integrations)),
        ("providers", Json::Array(providers)),
        (
            "geometry_worker",
            Json::object(vec![
                ("state", Json::String(backend_health.state.clone())),
                (
                    "version",
                    match &backend_health.version {
                        Some(version) => Json::String(version.clone()),
                        None => Json::Null,
                    },
                ),
                (
                    "design_available",
                    Json::Bool(backend_health.design_available),
                ),
            ]),
        ),
    ]);
    let mut response = json_response(StatusCode::OK, &body);
    // The shell's launch nonce proves the listener is its own child. It is
    // proof about the process, not a liveness fact, so it travels only in
    // the header and never in the body.
    if let Some(nonce) = &state.launch_nonce {
        response
            .headers
            .push((LAUNCH_NONCE_HEADER.to_owned(), nonce.clone()));
    }
    response
}

fn integrations_response() -> OutResponse {
    let integrations: Vec<Json> = build_registry().iter().map(integration_json).collect();
    json_response(
        StatusCode::OK,
        &Json::object(vec![("integrations", Json::Array(integrations))]),
    )
}

fn integration_json(row: &crate::integrations::IntegrationRecord) -> Json {
    Json::object(vec![
        ("id", Json::String(row.id.to_owned())),
        ("name", Json::String(row.name.to_owned())),
        ("category", Json::String(row.category.to_owned())),
        (
            "platforms",
            Json::Array(
                row.platforms
                    .iter()
                    .map(|value| Json::String((*value).to_owned()))
                    .collect(),
            ),
        ),
        ("status", Json::String(row.status.to_owned())),
        (
            "capabilities",
            Json::Array(
                row.capabilities
                    .iter()
                    .map(|value| Json::String((*value).to_owned()))
                    .collect(),
            ),
        ),
        ("notes", Json::String(row.notes.to_owned())),
    ])
}

async fn providers_response(state: &State) -> OutResponse {
    let (environ, stored, options) = match state.environ_and_stored() {
        Ok(value) => value,
        Err(error) => {
            eprintln!(
                "unhandled studio failure: {}",
                error.python_exception_name()
            );
            return internal_error();
        }
    };
    let records = list_provider_records(&environ, &stored, &options);
    json_response(
        StatusCode::OK,
        &Json::object(vec![(
            "providers",
            Json::Array(records.iter().map(provider_json).collect()),
        )]),
    )
}

fn provider_json(record: &crate::providers::ProviderRecord) -> Json {
    let options = record
        .options
        .iter()
        .map(|option| {
            Json::object(vec![
                ("name", Json::String(option.name.to_owned())),
                ("label", Json::String(option.label.to_owned())),
                (
                    "value",
                    match &option.value {
                        Some(value) => Json::String(value.clone()),
                        None => Json::Null,
                    },
                ),
                ("required", Json::Bool(option.required)),
                (
                    "placeholder",
                    match option.placeholder {
                        Some(value) => Json::String(value.to_owned()),
                        None => Json::Null,
                    },
                ),
            ])
        })
        .collect();
    Json::object(vec![
        ("id", Json::String(record.id.to_owned())),
        ("name", Json::String(record.name.to_owned())),
        ("configured", Json::Bool(record.configured)),
        ("notes", Json::String(record.notes.clone())),
        (
            "available",
            match record.available {
                Some(value) => Json::Bool(value),
                None => Json::Null,
            },
        ),
        (
            "reason",
            match &record.reason {
                Some(reason) => Json::String(reason.clone()),
                None => Json::Null,
            },
        ),
        (
            "source",
            match record.source {
                Some(source) => Json::String(source.to_owned()),
                None => Json::Null,
            },
        ),
        ("kind", Json::String(record.kind.to_owned())),
        (
            "key_env",
            match record.key_env {
                Some(value) => Json::String(value.to_owned()),
                None => Json::Null,
            },
        ),
        (
            "key_url",
            match record.key_url {
                Some(value) => Json::String(value.to_owned()),
                None => Json::Null,
            },
        ),
        ("options", Json::Array(options)),
        (
            "reasoning_supported",
            Json::Bool(record.reasoning_supported),
        ),
        (
            "default_model",
            match record.default_model {
                Some(value) => Json::String(value.to_owned()),
                None => Json::Null,
            },
        ),
    ])
}

/// `GET /api/studio/providers/{id}/models`.
///
/// The model catalog needs the operator's per-request remote-egress consent:
/// listing a remote provider is egress like a chat turn. A refused consent is
/// a route-level 403; an unknown provider is a 404; every provider, transport
/// or parse failure is carried inside the catalog envelope so the picker can
/// show the honest reason (HTTP 200, `models: []`, `error` set).
async fn provider_models_route(
    state: &State,
    provider_id: Option<&str>,
    query: Option<&str>,
) -> OutResponse {
    let Some(provider_id) = provider_id else {
        return not_found();
    };
    let (environ, stored, options) = match state.environ_and_stored() {
        Ok(value) => value,
        Err(error) => {
            eprintln!(
                "unhandled studio failure: {}",
                error.python_exception_name()
            );
            return internal_error();
        }
    };
    let allow_remote = crate::providers::catalog::query_flag_true(query, "allow_remote");
    match crate::providers::catalog::list_models(
        &state.catalog,
        provider_id,
        allow_remote,
        &environ,
        &stored,
        &options,
        state.transport.as_ref(),
    )
    .await
    {
        Ok(listing) => json_response(StatusCode::OK, &listing.to_json()),
        Err(crate::providers::catalog::CatalogFailure::UnknownProvider) => not_found(),
        Err(crate::providers::catalog::CatalogFailure::ConsentRequired) => sorted(FlatError::new(
            403,
            "consent_required",
            "the remote model listing requires explicit consent",
            vec![format!(
                "pass allow_remote=true to list models for provider '{provider_id}'"
            )],
        )),
    }
}

async fn settings_get(state: &State) -> OutResponse {
    settings_body(state, &state.base_environ()).await
}

async fn settings_post(state: Arc<State>, request: UpdateSettingsRequest) -> OutResponse {
    let data_dir = if state.data_dir.as_os_str().is_empty() {
        let fallback = match fallback_settings_dir() {
            Ok(directory) => directory,
            Err(message) => {
                eprintln!("the studio settings route has no writable directory: {message}");
                return sorted(FlatError::new(
                    500,
                    "settings_directory_unavailable",
                    INTERNAL_ERROR_MESSAGE,
                    vec![message],
                ));
            }
        };
        if let Err(error) = std::fs::create_dir_all(&fallback) {
            eprintln!(
                "the studio settings route cannot create its directory: {}",
                error.kind()
            );
            return internal_error();
        }
        fallback
    } else {
        state.data_dir.clone()
    };
    let key = match &request.api_key {
        ApiKeyField::Absent => KeyUpdate::Absent,
        ApiKeyField::Clear => KeyUpdate::Clear,
        ApiKeyField::Set(value) => KeyUpdate::Set(value),
    };
    match write_provider_settings_with_vault(
        &data_dir,
        request.provider.as_str(),
        key,
        request.options.as_ref(),
        state.credential_store_mode,
        Some(state.credential_vault.as_ref()),
    ) {
        Ok(_) => {}
        Err(WriteKeyError::Validation(message)) => {
            return sorted(FlatError::new(
                422,
                "invalid_request",
                VALIDATION_MESSAGE,
                vec![message],
            ));
        }
        Err(WriteKeyError::Io(_)) => return internal_error(),
    }
    settings_body(&state, &state.base_environ()).await
}

async fn settings_body(state: &State, base: &BTreeMap<String, String>) -> OutResponse {
    let (settings, _) = match read_stored_settings_with_vault(
        Some(&state.data_dir),
        state.credential_store_mode,
        Some(state.credential_vault.as_ref()),
    ) {
        Ok(settings) => settings,
        Err(error) => {
            eprintln!(
                "unhandled studio failure: {}",
                error.python_exception_name()
            );
            return internal_error();
        }
    };
    let environ = effective_environ(base, &settings.keys);
    let credentials = describe_provider_credentials(base, &settings.keys);
    let providers = list_provider_records(&environ, &settings.keys, &settings.options);
    let body = Json::object(vec![
        (
            "credentials",
            Json::Array(credentials.iter().map(credential_json).collect()),
        ),
        (
            "providers",
            Json::Array(providers.iter().map(provider_json).collect()),
        ),
        (
            "offline",
            Json::Bool(!any_remote_route_available(&environ, &settings.keys)),
        ),
    ]);
    json_response(StatusCode::OK, &body)
}

fn credential_json(row: &CredentialStatus) -> Json {
    Json::object(vec![
        ("provider", Json::String(row.provider.to_owned())),
        ("env_var", Json::String(row.env_var.to_owned())),
        ("configured", Json::Bool(row.configured)),
        ("source", Json::String(row.source.as_str().to_owned())),
    ])
}

/// Forward one route to the geometry worker.
async fn proxy_route(
    state: &State,
    kind: RouteKind,
    design_id: Option<&str>,
    method: &Method,
    body: &[u8],
    content_type: Option<&str>,
    query: Option<&str>,
) -> OutResponse {
    let Some(backend) = state.backend.as_ref() else {
        return geometry_unavailable("no geometry worker is attached to this studio");
    };
    if matches!(
        kind,
        RouteKind::Drawing
            | RouteKind::Section
            | RouteKind::Compare
            | RouteKind::Feature
            | RouteKind::Manufacturing
            | RouteKind::StoredDesign
    ) {
        let Some(design_id) = design_id else {
            return not_found();
        };
        if !valid_design_id(design_id) {
            return sorted(FlatError::new(
                422,
                "invalid_request",
                VALIDATION_MESSAGE,
                vec!["the design id is not a sha256 digest".to_owned()],
            ));
        }
    }
    // Both path segments of the artifact route are validated against strict
    // patterns before anything is read: a sha256 design id and an allow-listed
    // artifact kind.
    if kind == RouteKind::Artifact {
        let Some(encoded) = design_id else {
            return not_found();
        };
        let Some((design_id, artifact_kind)) = encoded.split_once('/') else {
            return not_found();
        };
        if !valid_design_id(design_id) {
            return sorted(FlatError::new(
                422,
                "invalid_request",
                VALIDATION_MESSAGE,
                vec!["the design id is not a sha256 digest".to_owned()],
            ));
        }
        if !ARTIFACT_KINDS.contains(&artifact_kind) {
            return sorted(FlatError::new(
                422,
                "invalid_request",
                VALIDATION_MESSAGE,
                vec![format!(
                    "the artifact kind must be one of {}",
                    ARTIFACT_KINDS.join(", ")
                )],
            ));
        }
    }
    let outcome = match kind {
        RouteKind::StoredDesign => backend.load_design(design_id.unwrap_or_default()).await,
        RouteKind::Preview => backend.preview(body, content_type).await,
        RouteKind::Export => backend.export(body, content_type).await,
        RouteKind::Handoff => backend.handoff(body, content_type).await,
        RouteKind::Design => backend.design(body, content_type).await,
        RouteKind::Import => backend.import_step(body, content_type).await,
        RouteKind::Journal => backend.journal_page(query).await,
        RouteKind::JournalVerify => backend.journal_verify().await,
        RouteKind::Drawing => {
            let design_id = design_id.unwrap_or_default();
            backend.drawing(design_id, query).await
        }
        RouteKind::Section => {
            let design_id = design_id.unwrap_or_default();
            backend.section(design_id, query).await
        }
        RouteKind::Compare => backend.compare(design_id.unwrap_or_default(), query).await,
        RouteKind::Feature => backend.feature(design_id.unwrap_or_default(), query).await,
        RouteKind::Manufacturing => {
            backend
                .manufacturing(design_id.unwrap_or_default(), query)
                .await
        }
        RouteKind::Artifact => {
            let encoded = design_id.unwrap_or_default();
            let (design_id, artifact_kind) = encoded.split_once('/').unwrap_or((encoded, ""));
            backend.artifact(design_id, artifact_kind).await
        }
        RouteKind::ProvidersCad => backend.providers_cad().await,
        _ => return not_found(),
    };
    let _ = method;
    match outcome {
        Ok(response) => worker_response(response),
        Err(error) => backend_failure(error),
    }
}

/// Build the client response from the worker's answer.
///
/// Only the headers in [`FORWARDED_RESPONSE_HEADERS`] survive. The geometry
/// worker is a separate, less trusted process, so an answer it relays cannot
/// weaken the front door's security headers, plant a cookie, open a CORS
/// origin or make the answer cacheable. The content type and the content length
/// always come from this side.
fn worker_response(response: WorkerResponse) -> OutResponse {
    let status = StatusCode::from_u16(response.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let mut content_type = "application/json".to_owned();
    let mut headers: Vec<(String, String)> = Vec::new();
    for (name, value) in response.headers {
        let name = name.to_ascii_lowercase();
        if !FORWARDED_RESPONSE_HEADERS.contains(&name.as_str()) {
            continue;
        }
        if name == "content-type" {
            content_type = value;
            continue;
        }
        headers.push((name, value));
    }
    headers.push(("content-type".to_owned(), content_type));
    headers.push(("content-length".to_owned(), response.body.len().to_string()));
    OutResponse {
        status,
        headers,
        body: response.body,
        challenge: None,
        profile: HeaderProfile::Api,
    }
}

/// Map a backend failure onto a sanitized refusal.
fn backend_failure(error: BackendError) -> OutResponse {
    match error {
        BackendError::Unavailable(message) => geometry_unavailable(&message),
        BackendError::Timeout(message) => sorted(FlatError::new(
            504,
            "geometry_worker_timeout",
            "the geometry worker exceeded its bounded timeout",
            vec![crate::errors::truncate_chars(&message, 256)],
        )),
        BackendError::Transport(message) => geometry_unavailable(&message),
        BackendError::TooLarge(message) => sorted(FlatError::new(
            502,
            "geometry_worker_response_too_large",
            "the geometry worker answered more than the front door accepts",
            vec![crate::errors::truncate_chars(&message, 256)],
        )),
        BackendError::Unsupported(route) => sorted(FlatError::new(
            501,
            "geometry_route_unavailable",
            "this studio build does not serve the requested geometry route",
            vec![crate::errors::truncate_chars(&route, 64)],
        )),
    }
}

/// The refusal a missing geometry worker produces.
fn geometry_unavailable(detail: &str) -> OutResponse {
    sorted(FlatError::new(
        503,
        GEOMETRY_UNAVAILABLE_CODE,
        GEOMETRY_UNAVAILABLE_MESSAGE,
        vec![crate::errors::truncate_chars(detail, 256)],
    ))
}

struct CallTimer {
    started: std::time::Instant,
    records: Arc<std::sync::Mutex<Vec<serde_json::Value>>>,
    payload: serde_json::Value,
}

impl Drop for CallTimer {
    fn drop(&mut self) {
        self.payload["seconds"] = serde_json::json!(self.started.elapsed().as_secs_f64());
        if let Ok(mut records) = self.records.lock() {
            records.push(self.payload.clone());
        }
    }
}

/// Where the accepted assembly plan of a design is kept, beside the
/// workspaces in the studio data directory.
fn plan_path(data_dir: &std::path::Path, design_id: &str) -> PathBuf {
    data_dir.join("plans").join(format!("{design_id}.json"))
}

/// Keep a built assembly's plan so its missing parts can be retried. A write
/// that fails is reported and never fails the turn.
fn store_plan(data_dir: &std::path::Path, design_id: &str, plan: &Value) {
    if !crate::schemas::valid_design_id(design_id) {
        return;
    }
    let path = plan_path(data_dir, design_id);
    let written = path
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| std::fs::write(&path, serde_json::to_vec(plan).unwrap_or_default()));
    if let Err(error) = written {
        eprintln!("the assembly plan could not be stored: {error}");
    }
}

/// Wait for the provider calls journaled in the background during a turn.
async fn drain_flushes(pending: &std::sync::Mutex<Vec<tokio::task::JoinHandle<()>>>) {
    let handles = pending
        .lock()
        .map(|mut handles| std::mem::take(&mut *handles))
        .unwrap_or_default();
    for handle in handles {
        let _ = handle.await;
    }
}

async fn flush_calls(
    backend: &dyn GeometryBackend,
    records: &std::sync::Mutex<Vec<serde_json::Value>>,
) {
    let calls = records
        .lock()
        .map(|mut records| std::mem::take(&mut *records))
        .unwrap_or_default();
    for call in calls {
        if let Err(error) = chat_design::append_provider_call(backend, &call).await {
            eprintln!("the provider call could not be journalled: {error}");
        }
    }
}

async fn chat_route(state: Arc<State>, request: ChatRequest) -> OutResponse {
    let started = std::time::Instant::now();
    let mut id = [0_u8; 16];
    if getrandom::fill(&mut id).is_err() {
        return geometry_unavailable("could not identify the chat turn");
    }
    let turn_id: String = id.iter().map(|byte| format!("{byte:02x}")).collect();
    let call_records = Arc::new(std::sync::Mutex::new(Vec::new()));
    let pending_flushes: Arc<std::sync::Mutex<Vec<tokio::task::JoinHandle<()>>>> =
        Arc::new(std::sync::Mutex::new(Vec::new()));
    // ADR-0012: the shape of an edit turn is refused before anything else --
    // before the store is read and before any model call. A request that can
    // never be a design turn never reaches the worker.
    if request.focus.is_some() && request.base_design_id.is_none() {
        return sorted(FlatError::new(
            400,
            "focus_requires_base_design",
            "a selected feature needs the stored design it belongs to",
            vec!["focus was sent without base_design_id".to_owned()],
        ));
    }
    if let Some(base_design_id) = request.base_design_id.as_deref() {
        if request.cad_provider.is_none() {
            return sorted(FlatError::new(
                400,
                "edit_requires_design_turn",
                "an edit turn needs a CAD target to build the revised design",
                vec![format!(
                    "base_design_id={} was sent without cad_provider",
                    crate::errors::truncate_chars(base_design_id, 64)
                )],
            ));
        }
        if request.provider.spec().kind == ProviderKind::Builtin {
            return sorted(FlatError::new(
                400,
                "edit_requires_model",
                "the local helper cannot edit a stored design",
                vec![format!(
                    "base_design_id={} needs a model provider",
                    crate::errors::truncate_chars(base_design_id, 64)
                )],
            ));
        }
        if !valid_design_id(base_design_id) {
            return design_not_found(base_design_id);
        }
    }

    let (environ, stored, stored_options) = match state.environ_and_stored() {
        Ok(value) => value,
        Err(error) => {
            eprintln!(
                "unhandled studio failure: {}",
                error.python_exception_name()
            );
            return internal_error();
        }
    };

    // The base design of an edit turn: exactly the bytes the `script` artifact
    // serves, so the model revises the part that was measured, not a
    // re-encoding of it. A base design is never mutated.
    let base = match request.base_design_id.as_deref() {
        Some(design_id) => {
            let Some(backend) = state.backend.clone() else {
                return geometry_unavailable("no geometry worker is attached to this studio");
            };
            match chat_design::load_base_design(backend.as_ref(), design_id).await {
                Ok(script) => Some(chat_design::BaseDesign {
                    script,
                    focus: request.focus.clone(),
                }),
                Err(chat_design::BaseDesignError::NotFound) => {
                    return design_not_found(design_id);
                }
                Err(chat_design::BaseDesignError::Backend(error)) => {
                    return backend_failure(error);
                }
                Err(chat_design::BaseDesignError::Unusable(detail)) => {
                    return sorted(FlatError::new(
                        502,
                        "base_design_unavailable",
                        "the stored design could not be used as the base of this turn",
                        vec![detail],
                    ));
                }
            }
        }
        None => None,
    };

    if let (Some(parts), Some(base)) = (&request.parts, &base) {
        let script: Value = serde_json::from_str(&base.script).unwrap_or_default();
        let components = script
            .pointer("/script/components")
            .or_else(|| script.get("components"))
            .and_then(Value::as_array);
        for part in parts {
            if !components.is_some_and(|items| {
                items
                    .iter()
                    .any(|item| item.get("name").and_then(Value::as_str) == Some(part))
            }) {
                return sorted(FlatError::new(
                    400,
                    "unknown_part",
                    "the selected part does not exist in the base design",
                    vec![format!("unknown part: {part}")],
                ));
            }
        }
    }

    // A retry of missing parts needs the plan stored with its base design,
    // and every name must be one of that plan's parts.
    let retry_plan: Option<Value> = match (&request.retry_parts, request.base_design_id.as_deref())
    {
        (Some(names), Some(design_id)) => {
            let path = plan_path(&state.data_dir, design_id);
            let stored = crate::schemas::valid_design_id(design_id)
                .then(|| std::fs::read(&path).ok())
                .flatten();
            let Some(plan) = stored.and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            else {
                return sorted(FlatError::new(
                    400,
                    "retry_needs_plan",
                    "this design has no stored assembly plan",
                    Vec::new(),
                ));
            };
            let known: Vec<&str> = plan["parts"]
                .as_array()
                .map(|parts| {
                    parts
                        .iter()
                        .filter_map(|part| part["name"].as_str())
                        .collect()
                })
                .unwrap_or_default();
            if let Some(unknown) = names.iter().find(|name| !known.contains(&name.as_str())) {
                return sorted(FlatError::new(
                    400,
                    "unknown_part",
                    "the part is not in this design's assembly plan",
                    vec![format!("unknown part: {unknown}")],
                ));
            }
            Some(plan)
        }
        _ => None,
    };

    // The design hook: the worker owns the strict parser, so the front door
    // asks it whether the turn is a design request at all.
    let parsed = match state.backend.as_ref() {
        Some(backend) => chat_design::parse_intent(backend.as_ref(), &request.prompt)
            .await
            .ok(),
        None => None,
    };
    let parsed_is_design_request = parsed
        .as_ref()
        .is_some_and(chat_design::ParsedIntent::is_design_request);
    // A remote provider with an explicit CAD target is a design turn even when
    // no template family matches: the model authors a ConstructionScript from
    // the dimensions in the prompt. The local helper stays template-only. An
    // edit turn is always a design turn.
    let is_remote_design_request = parsed_is_design_request
        || base.is_some()
        || (request.provider.spec().kind != ProviderKind::Builtin
            && request.cad_provider.is_some());

    // Opt-in Concept Mode may consult the strictly allowlisted Wikipedia API,
    // and only when the request also allows remote egress, the studio is not
    // offline and no mock transport override is active. A lookup failure is
    // always `None` and never fails the chat turn.
    let offline = !crate::providers::any_remote_route_available(&environ, &stored);
    let web_reference = if request.concept_mode
        && request.allow_remote
        && is_remote_design_request
        && request.provider.spec().kind != ProviderKind::Builtin
        && !offline
        && !state.transport_override
    {
        crate::web_reference::lookup_reference(&request.prompt).await
    } else {
        None
    };

    let (outcome, turn) = if is_remote_design_request
        && request.provider.spec().kind != ProviderKind::Builtin
    {
        let Some(backend) = state.backend.clone() else {
            return geometry_unavailable("no geometry worker is attached to this studio");
        };
        let transport = Arc::clone(&state.transport);
        let environ = environ.clone();
        let stored = stored.clone();
        let stored_options = stored_options.clone();
        let provider = request.provider;
        let model = request.model.clone();
        let allow_remote = request.allow_remote;
        let reasoning = request
            .reasoning
            .filter(|level| *level != crate::providers::remote::Reasoning::Default);
        let conversation_id = request.conversation_id.clone();
        // The design path is the only caller that selects the longer
        // remote budget: the first call and the single repair call both
        // get it. A client cannot choose it; the route decides.
        let timeout = Duration::from_secs(STUDIO_DESIGN_REQUEST_TIMEOUT_SECONDS);
        let records = Arc::clone(&call_records);
        let call_turn_id = turn_id.clone();
        let call_backend = Arc::clone(&backend);
        let call_flushes = Arc::clone(&pending_flushes);
        let user_prompt_len = request.prompt.chars().count();
        let call = move |prompt: String, purpose: chat_design::CallPurpose| {
            let environ = environ.clone();
            let stored = stored.clone();
            let stored_options = stored_options.clone();
            let transport = Arc::clone(&transport);
            let model = model.clone();
            let conversation_id = conversation_id.clone();
            let records = Arc::clone(&records);
            let turn_id = call_turn_id.clone();
            let backend = Arc::clone(&call_backend);
            let pending_flushes = Arc::clone(&call_flushes);
            async move {
                let level = chat_design::call_reasoning(purpose, reasoning, user_prompt_len);
                let is_part = matches!(
                    purpose,
                    chat_design::CallPurpose::Part
                        | chat_design::CallPurpose::PartRepair
                        | chat_design::CallPurpose::PartRevision
                );
                let mut retry = 0;
                let part = chat_design::prompt_part_name(&prompt).map(str::to_owned);
                loop {
                    let reasoning_name = format!("{level:?}").to_lowercase();
                    chat_design::report_progress(
                        "call_started",
                        0,
                        0,
                        part.as_deref(),
                        Some(&format!(
                            "{} call · reasoning {reasoning_name}",
                            purpose.as_str().replace('_', " ")
                        )),
                    )
                    .await;
                    let mut timer = CallTimer {
                        started: std::time::Instant::now(),
                        records: Arc::clone(&records),
                        payload: serde_json::json!({"turn_id": turn_id.clone(), "conversation_id": conversation_id.clone(), "part": part.clone(), "provider": provider.as_str(), "purpose": purpose.as_str(), "model": model.clone(), "reasoning": reasoning_name, "input_tokens": null, "output_tokens": null, "reasoning_tokens": null, "result": "cancelled"}),
                    };
                    let result = crate::providers::dispatch_with_limits(
                        provider,
                        model.as_deref(),
                        &prompt,
                        allow_remote,
                        &environ,
                        &stored,
                        &stored_options,
                        transport.as_ref(),
                        timeout,
                        conversation_id.as_deref(),
                        level,
                        purpose.output_cap(),
                    )
                    .await;
                    match &result {
                        Ok(reply) => {
                            timer.payload["model"] = serde_json::json!(reply.model);
                            timer.payload["input_tokens"] =
                                serde_json::json!(reply.usage.input_tokens);
                            timer.payload["output_tokens"] =
                                serde_json::json!(reply.usage.output_tokens);
                            timer.payload["reasoning_tokens"] =
                                serde_json::json!(reply.usage.reasoning_tokens);
                            timer.payload["result"] = serde_json::json!("ok");
                        }
                        Err(failure) => {
                            timer.payload["result"] = serde_json::json!(failure.envelope_code())
                        }
                    }
                    drop(timer);
                    // Journal the call live, off the call's own path: the
                    // reply returns at once (a hedge that is not needed is
                    // never sent), and the turn waits for these writes before
                    // it journals itself, so every call precedes its turn.
                    let flush_backend = Arc::clone(&backend);
                    let flush_records = Arc::clone(&records);
                    let handle = tokio::spawn(async move {
                        flush_calls(flush_backend.as_ref(), &flush_records).await;
                    });
                    if let Ok(mut pending) = pending_flushes.lock() {
                        pending.push(handle);
                    }
                    let retryable = match &result {
                        Err(
                            crate::providers::ProviderFailure::Network(_)
                            | crate::providers::ProviderFailure::Timeout(_),
                        ) => true,
                        Err(crate::providers::ProviderFailure::Configuration { code, .. }) => {
                            *code == "provider_rate_limited"
                        }
                        Err(crate::providers::ProviderFailure::Protocol(message)) => message
                            .strip_prefix("the provider returned HTTP ")
                            .and_then(|rest| rest.get(..3))
                            .and_then(|status| status.parse::<u16>().ok())
                            .is_some_and(|status| status >= 500),
                        _ => false,
                    };
                    if !is_part || !retryable || retry == 2 {
                        break result;
                    }
                    let wait = if retry == 0 { 2 } else { 6 };
                    let note = format!(
                        "{} failed at the provider ({}); retrying in {wait} s",
                        purpose.as_str().replace('_', " "),
                        result
                            .as_ref()
                            .err()
                            .map_or("error", |failure| failure.envelope_code())
                    );
                    chat_design::report_progress("part_retry", 0, 0, part.as_deref(), Some(&note))
                        .await;
                    tokio::time::sleep(Duration::from_secs(wait)).await;
                    retry += 1;
                }
            }
        };
        let progress = chat_design::ProgressContext {
            turn_id: turn_id.clone(),
            conversation_id: request.conversation_id.clone(),
            backend: Arc::clone(&backend),
        };
        let options = chat_design::TurnOptions {
            concept_mode: request.concept_mode,
            web_reference: web_reference.as_ref(),
            analysis_context: request.analysis_context.as_ref(),
            datasheet_context: request.datasheet_context.as_ref(),
            silhouette_context: request.silhouette_context.as_ref(),
        };
        let result = chat_design::PROGRESS
            .scope(progress, async {
                if let (Some(names), Some(plan), Some(base)) =
                    (&request.retry_parts, &retry_plan, &base)
                {
                    chat_design::retry_parts_turn(
                        backend.as_ref(),
                        &request.prompt,
                        request.cad_provider.as_deref(),
                        base,
                        plan,
                        names,
                        call,
                    )
                    .await
                } else if let (Some(parts), Some(base)) = (&request.parts, &base) {
                    if parts.is_empty() {
                        chat_design::remote_design_turn_with_options(
                            backend.as_ref(),
                            &request.prompt,
                            request.cad_provider.as_deref(),
                            Some(base),
                            &request.history,
                            request.reference_step.as_ref(),
                            options,
                            call,
                        )
                        .await
                    } else {
                        chat_design::part_revision_turn_with_options(
                            backend.as_ref(),
                            &request.prompt,
                            request.cad_provider.as_deref(),
                            base,
                            parts,
                            request.reference_step.as_ref(),
                            options,
                            call,
                        )
                        .await
                    }
                } else {
                    chat_design::remote_design_turn_with_options(
                        backend.as_ref(),
                        &request.prompt,
                        request.cad_provider.as_deref(),
                        base.as_ref(),
                        &request.history,
                        request.reference_step.as_ref(),
                        options,
                        call,
                    )
                    .await
                }
            })
            .await;
        match result {
            Ok(turn) => {
                if let (Some(design_id), Some(plan)) = (&turn.design_id, &turn.plan) {
                    store_plan(&state.data_dir, design_id, plan);
                }
                let model = turn
                    .model
                    .clone()
                    .unwrap_or_else(|| request.model.clone().unwrap_or_default());
                let outcome = ChatOutcome::new(turn.text.clone(), model, false);
                (outcome, turn)
            }
            Err(chat_design::DesignTurnError::Provider(failure)) => {
                // A failed remote design turn is still one turn: journal
                // it with the envelope code before answering. A journal
                // failure must never mask the provider error.
                let code = failure.envelope_code();
                drain_flushes(&pending_flushes).await;
                flush_calls(backend.as_ref(), &call_records).await;
                if let Err(error) = chat_design::append_chat_turn(
                    backend.as_ref(),
                    &chat_design::ChatTurnRecord {
                        turn_id: &turn_id,
                        seconds: started.elapsed().as_secs_f64(),
                        provider: request.provider.as_str(),
                        model: request.model.as_deref(),
                        offline: false,
                        prompt: &request.prompt,
                        design_id: None,
                        design_requested: true,
                        cad_provider: request.cad_provider.as_deref(),
                        missing: &[],
                        failure: Some(code),
                        base_design_id: request.base_design_id.as_deref(),
                        focus_chars: focus_chars(&request),
                        usage: crate::providers::ChatUsage::NONE,
                    },
                )
                .await
                {
                    eprintln!("the failed studio chat turn could not be journalled: {error}");
                }
                return provider_failure(failure);
            }
            Err(chat_design::DesignTurnError::Backend(error)) => {
                drain_flushes(&pending_flushes).await;
                flush_calls(backend.as_ref(), &call_records).await;
                let _ = chat_design::append_chat_turn(
                    backend.as_ref(),
                    &chat_design::ChatTurnRecord {
                        turn_id: &turn_id,
                        seconds: started.elapsed().as_secs_f64(),
                        provider: request.provider.as_str(),
                        model: request.model.as_deref(),
                        offline: false,
                        prompt: &request.prompt,
                        design_id: None,
                        design_requested: true,
                        cad_provider: request.cad_provider.as_deref(),
                        missing: &[],
                        failure: Some("backend_failure"),
                        base_design_id: request.base_design_id.as_deref(),
                        focus_chars: focus_chars(&request),
                        usage: crate::providers::ChatUsage::NONE,
                    },
                )
                .await;
                return backend_failure(error);
            }
        }
    } else {
        // Only a remote dispatch receives prior context.
        // The local deterministic helper keeps the latest prompt alone,
        // and an empty history keeps the plain prompt bytes unchanged.
        let dispatch_prompt = if request.provider.spec().kind == ProviderKind::Builtin {
            request.prompt.clone()
        } else {
            crate::context::compose_chat_prompt(&request.prompt, &request.history)
        };
        let mut timer = (request.provider.spec().kind != ProviderKind::Builtin).then(|| CallTimer {
                started: std::time::Instant::now(), records: Arc::clone(&call_records),
                payload: serde_json::json!({"turn_id": turn_id, "provider": request.provider.as_str(), "purpose": "chat", "model": request.model, "reasoning": format!("{:?}", request.reasoning.unwrap_or_default()).to_lowercase(), "input_tokens": null, "output_tokens": null, "reasoning_tokens": null, "result": "cancelled"}),
            });
        let outcome = match crate::providers::dispatch_with_reasoning(
            request.provider,
            request.model.as_deref(),
            &dispatch_prompt,
            request.allow_remote,
            &environ,
            &stored,
            &stored_options,
            state.transport.as_ref(),
            Duration::from_secs(STUDIO_REQUEST_TIMEOUT_SECONDS),
            request.conversation_id.as_deref(),
            request.reasoning.unwrap_or_default(),
        )
        .await
        {
            Ok(outcome) => {
                if let Some(timer) = timer.as_mut() {
                    timer.payload["model"] = serde_json::json!(outcome.model);
                    timer.payload["input_tokens"] = serde_json::json!(outcome.usage.input_tokens);
                    timer.payload["output_tokens"] = serde_json::json!(outcome.usage.output_tokens);
                    timer.payload["reasoning_tokens"] =
                        serde_json::json!(outcome.usage.reasoning_tokens);
                    timer.payload["result"] = serde_json::json!("ok");
                }
                outcome
            }
            Err(failure) => {
                if let Some(timer) = timer.as_mut() {
                    timer.payload["result"] = serde_json::json!(failure.envelope_code());
                }
                drop(timer);
                if let Some(backend) = state.backend.as_ref() {
                    drain_flushes(&pending_flushes).await;
                    flush_calls(backend.as_ref(), &call_records).await;
                    let _ = chat_design::append_chat_turn(
                        backend.as_ref(),
                        &chat_design::ChatTurnRecord {
                            turn_id: &turn_id,
                            seconds: started.elapsed().as_secs_f64(),
                            provider: request.provider.as_str(),
                            model: request.model.as_deref(),
                            offline: false,
                            prompt: &request.prompt,
                            design_id: None,
                            design_requested: false,
                            cad_provider: request.cad_provider.as_deref(),
                            missing: &[],
                            failure: Some(failure.envelope_code()),
                            base_design_id: request.base_design_id.as_deref(),
                            focus_chars: focus_chars(&request),
                            usage: crate::providers::ChatUsage::NONE,
                        },
                    )
                    .await;
                }
                return provider_failure(failure);
            }
        };
        drop(timer);
        if parsed_is_design_request {
            let Some(backend) = state.backend.clone() else {
                return geometry_unavailable("no geometry worker is attached to this studio");
            };
            let parsed = parsed.unwrap_or_default();
            let turn = chat_design::local_design_turn(
                backend.as_ref(),
                &parsed,
                request.cad_provider.as_deref(),
                &request.prompt,
            )
            .await;
            let outcome =
                ChatOutcome::new(turn.text.clone(), outcome.model.clone(), outcome.offline);
            (outcome, turn)
        } else {
            let mut outcome = outcome;
            let mut turn = chat_design::DesignTurn::default();
            if let Some(result) = crate::calc::try_local_calc(&request.prompt) {
                outcome.text.clone_from(&result.summary);
                turn.calculations = vec![result];
            }
            (outcome, turn)
        }
    };

    // The journal turn. A worker that is down must not take the native chat
    // route down with it, so a refused append is reported locally and the
    // answer is still returned.
    //
    // The token counts of the turn are every call's counts: the design call
    // and the one repair call when a design path spent it.
    let usage = turn.usage.merge(outcome.usage);
    // Only the harness's own no-build sentence is journaled, with any quoted
    // model text removed: the journal never stores replies.
    let no_build_reason = (turn.design_requested && turn.design_id.is_none())
        .then(|| chat_design::no_build_reason(&turn.text))
        .flatten();
    if let Some(backend) = state.backend.as_ref() {
        drain_flushes(&pending_flushes).await;
        flush_calls(backend.as_ref(), &call_records).await;
        if let Err(error) = chat_design::append_chat_turn(
            backend.as_ref(),
            &chat_design::ChatTurnRecord {
                turn_id: &turn_id,
                seconds: started.elapsed().as_secs_f64(),
                provider: request.provider.as_str(),
                model: Some(outcome.model.as_str()),
                offline: outcome.offline,
                prompt: &request.prompt,
                design_id: turn.design_id.as_deref(),
                design_requested: turn.design_requested,
                cad_provider: request.cad_provider.as_deref(),
                missing: &turn.missing,
                failure: no_build_reason.as_deref(),
                base_design_id: request.base_design_id.as_deref(),
                focus_chars: focus_chars(&request),
                usage,
            },
        )
        .await
        {
            eprintln!("the studio chat turn could not be journalled: {error}");
        }
    }

    if request
        .parts
        .as_ref()
        .is_some_and(|parts| !parts.is_empty())
    {
        if let (Some(backend), Some(design_id)) =
            (state.backend.as_ref(), turn.design_id.as_deref())
        {
            let event = serde_json::json!({"event_type":"design.suggestions", "aggregate_id":chat_design::JOURNAL_AGGREGATE_ID, "payload":{"design_id":design_id,"suggestions":turn.suggestions}});
            match backend
                .journal_append(
                    &serde_json::to_vec(&event).unwrap_or_default(),
                    Some("application/json"),
                )
                .await
            {
                Ok(response) if !(200..300).contains(&response.status) => eprintln!(
                    "suggestions could not be journalled: status {}",
                    response.status
                ),
                Ok(_) => {}
                Err(error) => eprintln!("suggestions could not be journalled: {error}"),
            }
        }
    }
    chat_success(
        &request,
        &outcome,
        turn.design.as_ref(),
        usage,
        &turn.suggestions,
        &turn.missing_parts,
        turn.clarification.as_ref(),
        &turn.calculations,
    )
}

/// Validate the body of a deterministic calculation request.
fn validate_calc(
    map: &serde_json::Map<String, Value>,
) -> Result<crate::calc::CalcRequest, FlatError> {
    serde_json::from_value(Value::Object(map.clone())).map_err(|error| {
        FlatError::new(
            422,
            "invalid_request",
            VALIDATION_MESSAGE,
            vec![error.to_string()],
        )
    })
}

async fn analysis_providers_response() -> OutResponse {
    let solvers = crate::analysis::probe_analysis_solvers().await;
    match serde_json::to_vec(&serde_json::json!({ "solvers": solvers })) {
        Ok(body) => OutResponse::json(StatusCode::OK, body),
        Err(_) => internal_error(),
    }
}

async fn datasheet_route(body: &[u8], query: Option<&str>) -> OutResponse {
    let filename = crate::datasheet::filename_from_query(query);
    match crate::datasheet::extract_datasheet(body, Some(&filename)).await {
        Ok(result) => match serde_json::to_vec(&result) {
            Ok(bytes) => OutResponse::json(StatusCode::OK, bytes),
            Err(_) => internal_error(),
        },
        Err(error) => sorted(FlatError::new(
            error.status(),
            error.code(),
            error.message(),
            vec![error.detail().to_owned()],
        )),
    }
}

async fn reference_images_route(state: &State, query: Option<&str>) -> OutResponse {
    let Some(raw_query) = query_parameter(query, "q") else {
        return sorted(FlatError::new(
            400,
            "invalid_query",
            "the q query parameter is required",
            vec!["q is required".to_owned()],
        ));
    };
    let query_text = raw_query.trim();
    if query_text.is_empty() {
        return sorted(FlatError::new(
            400,
            "invalid_query",
            "the q query parameter is required",
            Vec::new(),
        ));
    }
    if state.transport_override {
        return value_response(serde_json::json!({ "images": [], "offline": true }));
    }
    let (images, offline) = crate::web_reference::lookup_reference_images(query_text).await;
    if offline {
        value_response(serde_json::json!({ "images": [], "offline": true }))
    } else {
        value_response(serde_json::json!({ "images": images }))
    }
}

async fn reference_image_proxy_route(state: &State, query: Option<&str>) -> OutResponse {
    let Some(url) = query_parameter(query, "url") else {
        return sorted(FlatError::new(
            400,
            "invalid_image_url",
            "only https://upload.wikimedia.org/ image URLs are allowed",
            vec!["url is required".to_owned()],
        ));
    };
    if !crate::web_reference::is_allowed_thumbnail_url(&url) {
        return sorted(FlatError::new(
            400,
            "invalid_image_url",
            "only https://upload.wikimedia.org/ image URLs are allowed",
            Vec::new(),
        ));
    }
    if state.transport_override {
        return sorted(FlatError::new(
            502,
            "reference_image_unavailable",
            "the remote reference image could not be fetched",
            Vec::new(),
        ));
    }
    match crate::web_reference::fetch_reference_image(&url).await {
        Ok(image) => OutResponse {
            status: StatusCode::OK,
            headers: vec![
                ("content-type".to_owned(), image.content_type),
                ("content-length".to_owned(), image.bytes.len().to_string()),
            ],
            body: image.bytes,
            challenge: None,
            profile: HeaderProfile::Api,
        },
        Err(crate::web_reference::ImageFetchError::InvalidUrl) => sorted(FlatError::new(
            400,
            "invalid_image_url",
            "only https://upload.wikimedia.org/ image URLs are allowed",
            Vec::new(),
        )),
        Err(crate::web_reference::ImageFetchError::TooLarge) => sorted(FlatError::new(
            502,
            "reference_image_too_large",
            "the remote reference image exceeds the proxy size limit",
            vec![format!(
                "images are capped at {} bytes",
                crate::web_reference::MAX_IMAGE_BYTES
            )],
        )),
        Err(crate::web_reference::ImageFetchError::UnsupportedType) => sorted(FlatError::new(
            502,
            "reference_image_type_unsupported",
            "the remote image type is not an allowed raster image",
            vec!["only image/jpeg, image/png and image/webp are allowed".to_owned()],
        )),
        Err(crate::web_reference::ImageFetchError::Upstream) => sorted(FlatError::new(
            502,
            "reference_image_unavailable",
            "the remote reference image could not be fetched",
            Vec::new(),
        )),
    }
}

/// Validate the body of a local static structural analysis request.
fn validate_analyze_request(
    map: &serde_json::Map<String, Value>,
) -> Result<crate::analysis::AnalysisRunRequest, FlatError> {
    let request: crate::analysis::AnalysisRunRequest =
        serde_json::from_value(Value::Object(map.clone())).map_err(|error| {
            FlatError::new(
                422,
                "invalid_request",
                VALIDATION_MESSAGE,
                vec![error.to_string()],
            )
        })?;
    crate::analysis::validate_run_request(&request).map_err(|detail| {
        FlatError::new(
            422,
            "invalid_request",
            VALIDATION_MESSAGE,
            vec![detail],
        )
    })?;
    Ok(request)
}

/// The at-most-two concurrent local FEA solves shared by the process.
static ANALYSIS_SEMAPHORE: std::sync::OnceLock<tokio::sync::Semaphore> =
    std::sync::OnceLock::new();

fn analysis_semaphore() -> &'static tokio::sync::Semaphore {
    ANALYSIS_SEMAPHORE.get_or_init(|| tokio::sync::Semaphore::new(2))
}

async fn analyze_route(
    state: &State,
    request: crate::analysis::AnalysisRunRequest,
) -> OutResponse {
    let Ok(_permit) = analysis_semaphore().try_acquire() else {
        return sorted(FlatError::new(
            429,
            "analysis_busy",
            "another FEA solve is already running; wait for it to finish and retry",
            vec!["at most two local FEA solves can run at once".to_owned()],
        ));
    };
    let Some(backend) = state.backend.as_ref() else {
        return geometry_unavailable("no geometry worker is attached to this studio");
    };
    let response = match backend.artifact(&request.design_id, "step").await {
        Ok(response) => response,
        Err(error) => return backend_failure(error),
    };
    if response.status == 404 {
        return design_not_found(&request.design_id);
    }
    if !(200..300).contains(&response.status) {
        return sorted(FlatError::new(
            502,
            "analysis_step_unavailable",
            "the stored design STEP artifact could not be fetched",
            vec![format!(
                "the geometry worker answered with status {}",
                response.status
            )],
        ));
    }
    let result = crate::analysis::run_calculix_analysis(&request, &response.body).await;
    match serde_json::to_vec(&result) {
        Ok(bytes) => OutResponse::json(StatusCode::OK, bytes),
        Err(_) => internal_error(),
    }
}

/// The number of characters of the selected feature, when the turn named one.
///
/// The journal records the length only: the focus text itself is never
/// written.
fn focus_chars(request: &ChatRequest) -> Option<usize> {
    request.focus.as_ref().map(|focus| focus.chars().count())
}

/// The refusal of a `base_design_id` the store does not hold.
fn design_not_found(design_id: &str) -> OutResponse {
    sorted(FlatError::new(
        404,
        "design_not_found",
        "the stored design does not exist",
        vec![format!(
            "design_id={}",
            crate::errors::truncate_chars(design_id, 64)
        )],
    ))
}

#[allow(clippy::too_many_arguments)]
fn chat_success(
    request: &ChatRequest,
    outcome: &ChatOutcome,
    design: Option<&Value>,
    usage: crate::providers::ChatUsage,
    suggestions: &[crate::assembly::Suggestion],
    missing_parts: &[chat_design::MissingPart],
    clarification: Option<&crate::clarification::ClarificationSpec>,
    calculations: &[crate::calc::CalcResult],
) -> OutResponse {
    // `ChatResponse.model` is bounded to 256 characters. The Python route
    // constructs the response model, so a provider that names a longer model
    // raises a Pydantic `ValidationError` and FastAPI's 500 handler answers
    // with the sanitized internal-error envelope. Truncating or substituting
    // the model would silently widen the source contract.
    if outcome.model.chars().count() > MAX_MODEL_ID_LENGTH {
        eprintln!("unhandled studio failure: ValidationError");
        return internal_error();
    }
    let text: String = outcome.text.chars().take(4_096).collect();
    let design = match design {
        Some(value) => match serde_json::to_string(value) {
            Ok(text) => Json::Raw(text),
            Err(_) => return internal_error(),
        },
        None => Json::Null,
    };
    let mut fields = vec![
        ("text", Json::String(text)),
        (
            "provider",
            Json::String(request.provider.as_str().to_owned()),
        ),
        ("model", Json::String(outcome.model.clone())),
        ("offline", Json::Bool(outcome.offline)),
        ("design", design),
        ("usage", usage_json(usage)),
    ];
    // Only a part revision turn carries knock-on suggestions; every other
    // turn keeps the response it always had.
    if !suggestions.is_empty() {
        fields.push((
            "suggestions",
            Json::Raw(serde_json::to_string(suggestions).unwrap_or_else(|_| "[]".to_owned())),
        ));
    }
    if !missing_parts.is_empty() {
        fields.push((
            "missing_parts",
            Json::Raw(serde_json::to_string(missing_parts).unwrap_or_else(|_| "[]".to_owned())),
        ));
    }
    if let Some(clarification) = clarification {
        if let Ok(encoded) = serde_json::to_string(clarification) {
            fields.push(("clarification", Json::Raw(encoded)));
        }
    }
    if !calculations.is_empty() {
        if let Ok(encoded) = serde_json::to_string(calculations) {
            fields.push(("calculations", Json::Raw(encoded)));
        }
    }
    let body = Json::object(fields);
    json_response(StatusCode::OK, &body)
}

/// The response form of the token counts a turn reported.
///
/// The field is always present; `null` means no call of the turn reported a
/// count, never "the turn used no tokens".
fn usage_json(usage: crate::providers::ChatUsage) -> Json {
    if !usage.is_reported() {
        return Json::Null;
    }
    let count = |value: Option<u64>| value.map(Json::UInt).unwrap_or(Json::Null);
    Json::object(vec![
        ("input_tokens", count(usage.input_tokens)),
        ("output_tokens", count(usage.output_tokens)),
    ])
}

/// The error envelope for one provider failure.
fn provider_failure(failure: ProviderFailure) -> OutResponse {
    let code = failure.envelope_code();
    let (status, message, detail) = match failure {
        ProviderFailure::Unavailable(message) => (
            503,
            "the chat provider is not available in this studio build",
            message,
        ),
        // A provider's own HTTP refusal is never answered with 401/403: the
        // client reads those as "the Studio token is invalid".
        ProviderFailure::Configuration {
            code: "provider_auth_failed",
            message,
        } => (502, "the provider rejected the API key", message),
        ProviderFailure::Configuration {
            code: "provider_model_not_found",
            message,
        } => (502, "the provider does not offer this model", message),
        ProviderFailure::Configuration {
            code: "provider_rate_limited",
            message,
        } => (502, "the provider's usage limit is reached", message),
        ProviderFailure::Configuration { message, .. } => (
            400,
            "the chat provider is not configured for this request",
            message,
        ),
        ProviderFailure::Timeout(message) => (
            504,
            "the chat provider exceeded its bounded timeout",
            message,
        ),
        ProviderFailure::Network(message) => (
            502,
            "the studio could not reach the configured provider",
            message,
        ),
        ProviderFailure::Protocol(message) => {
            (502, "the provider returned an unparseable payload", message)
        }
        ProviderFailure::Subprocess(message) => {
            (502, "the chat provider subprocess failed", message)
        }
        ProviderFailure::Internal(message) => {
            eprintln!("unhandled studio provider failure");
            let _ = message;
            return internal_error();
        }
    };
    sorted(FlatError::new(
        status,
        code,
        message,
        vec![crate::errors::truncate_chars(&detail, 256)],
    ))
}

fn json_response(status: StatusCode, body: &Json) -> OutResponse {
    match body.to_bytes() {
        Ok(bytes) => OutResponse::json(status, bytes),
        Err(_) => internal_error(),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn call_timers_record_purpose_and_cancellation_without_text() {
        let records = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        for purpose in ["design", "part"] {
            let mut timer = super::CallTimer {
                started: std::time::Instant::now(),
                records: records.clone(),
                payload: serde_json::json!({"purpose": purpose, "result": "cancelled"}),
            };
            if purpose == "design" {
                timer.payload["result"] = serde_json::json!("ok");
            }
        }
        let calls = records.lock().unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0]["purpose"], "design");
        assert_eq!(calls[0]["result"], "ok");
        assert_eq!(calls[1]["purpose"], "part");
        assert_eq!(calls[1]["result"], "cancelled");
        assert!(
            calls
                .iter()
                .all(|call| call["seconds"].is_number() && call.get("prompt").is_none())
        );
    }

    use super::*;

    #[test]
    fn percent_decoding_matches_starlette() {
        assert_eq!(percent_decode("/api/studio/he%61lth"), "/api/studio/health");
        assert_eq!(percent_decode("/a%2Fb"), "/a/b");
        assert_eq!(percent_decode("/%ZZ"), "/%ZZ");
    }

    #[test]
    fn body_limit_validation_matches_python() {
        assert_eq!(StudioConfig::validate_body_limit(1024).unwrap(), 1024);
        assert!(StudioConfig::validate_body_limit(1023).is_err());
        assert!(StudioConfig::validate_body_limit(1_048_577).is_err());
    }

    #[test]
    fn the_routes_are_classified() {
        assert_eq!(classify("/api/studio/health").unwrap().0, RouteKind::Health);
        assert_eq!(
            classify("/api/studio/journal/verify").unwrap().0,
            RouteKind::JournalVerify
        );
        let (kind, design_id) = classify("/api/studio/design/abc/drawing").unwrap();
        assert_eq!(kind, RouteKind::Drawing);
        assert_eq!(design_id.as_deref(), Some("abc"));
        let (kind, provider) = classify("/api/studio/providers/openrouter/models").unwrap();
        assert_eq!(kind, RouteKind::ProviderModels);
        assert_eq!(provider.as_deref(), Some("openrouter"));
        assert!(classify("/api/studio/providers//models").is_none());
        assert!(classify("/api/studio/providers/a/b/models").is_none());
        assert!(classify("/api/studio/providers/openrouter").is_none());
        assert!(classify("/api/studio/design//drawing").is_none());
        assert!(classify("/api/studio/design/a/b/drawing").is_none());
        assert!(classify("/api/studio/nope").is_none());
    }

    #[tokio::test]
    async fn open_route_accepts_only_provider_and_calls_backend() {
        struct FakeBackend(std::sync::atomic::AtomicUsize);
        impl GeometryBackend for FakeBackend {
            fn open_design<'a>(
                &'a self,
                _id: &'a str,
                _mode: &'a str,
            ) -> crate::geometry_backend::BackendFuture<'a, Result<WorkerResponse, BackendError>>
            {
                self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Box::pin(async {
                    Ok(WorkerResponse {
                        status: 200,
                        headers: vec![],
                        body: b"{}".to_vec(),
                    })
                })
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let backend = Arc::new(FakeBackend(std::sync::atomic::AtomicUsize::new(0)));
        let service = StudioService::new(StudioConfig {
            data_dir: Some(dir.path().to_path_buf()),
            api_token: Some("a".repeat(32)),
            geometry_backend: Some(backend.clone()),
            ..StudioConfig::default()
        })
        .unwrap();
        let id = "a".repeat(64);
        let send = |body: &'static [u8]| {
            route(
                service.state.clone(),
                RouteKind::OpenDesign,
                Some(&id),
                &Method::POST,
                body,
                Some("application/json"),
                None,
            )
        };
        assert_eq!(send(br#"{"cad":"freecad"}"#).await.status, StatusCode::OK);
        assert_eq!(
            send(br#"{"cad":"solidedge"}"#).await.status,
            StatusCode::NOT_IMPLEMENTED
        );
        assert_eq!(
            send(br#"{"cad":"freecad","path":"/tmp/x"}"#).await.status,
            StatusCode::UNPROCESSABLE_ENTITY
        );
        assert_eq!(
            send(br#"{"cad":"freecad","mode":"live"}"#).await.status,
            StatusCode::OK
        );
        assert_eq!(
            send(br#"{"cad":"freecad","mode":"bad"}"#).await.status,
            StatusCode::UNPROCESSABLE_ENTITY
        );
        assert_eq!(
            send(br#"{"cad":"freecad","mode":null}"#).await.status,
            StatusCode::UNPROCESSABLE_ENTITY
        );
        assert_eq!(backend.0.load(std::sync::atomic::Ordering::SeqCst), 2);
        assert!(RouteKind::OpenDesign.requires_route_bearer());
    }

    #[test]
    fn the_import_route_has_its_own_body_limit() {
        let shared = 262_144;
        assert_eq!(body_limit(Some(RouteKind::Preview), shared, 64_000), shared);
        assert_eq!(body_limit(Some(RouteKind::Import), shared, 64_000), 64_000);
        // The import ceiling is the worker's own, even when it is below the
        // shared Studio limit.
        assert_eq!(body_limit(Some(RouteKind::Import), shared, 1_024), 1_024);
    }

    #[test]
    fn the_datasheet_route_has_a_strict_ten_mib_body_limit() {
        assert_eq!(
            body_limit(Some(RouteKind::Datasheet), 262_144, 64_000),
            crate::datasheet::MAX_DATASHEET_BYTES
        );
        assert_eq!(crate::datasheet::MAX_DATASHEET_BYTES, 10 * 1024 * 1024);
        assert_eq!(allowed_methods(RouteKind::Datasheet), &[Method::POST]);
        assert_eq!(classify("/api/studio/datasheet"), Some((RouteKind::Datasheet, None)));
    }

    #[test]
    fn the_reference_image_routes_are_classified_and_bearer_gated() {
        assert_eq!(
            classify("/api/studio/reference-images"),
            Some((RouteKind::ReferenceImages, None))
        );
        assert_eq!(
            classify("/api/studio/reference-image-proxy"),
            Some((RouteKind::ReferenceImageProxy, None))
        );
        assert_eq!(allowed_methods(RouteKind::ReferenceImages), &[Method::GET]);
        assert_eq!(
            allowed_methods(RouteKind::ReferenceImageProxy),
            &[Method::GET]
        );
        assert!(RouteKind::ReferenceImages.requires_route_bearer());
        assert!(RouteKind::ReferenceImageProxy.requires_route_bearer());
        assert_eq!(
            query_parameter(Some("q=Mahindra%20Thar+Roxx&x=1"), "q").as_deref(),
            Some("Mahindra Thar Roxx")
        );
        assert_eq!(
            query_parameter(
                Some("url=https%3A%2F%2Fupload.wikimedia.org%2Fa%2Fb.jpg"),
                "url"
            )
            .as_deref(),
            Some("https://upload.wikimedia.org/a/b.jpg")
        );
        assert_eq!(query_parameter(None, "q"), None);
        assert_eq!(query_parameter(Some("other=1"), "q"), None);
    }

    #[tokio::test]
    async fn the_reference_image_routes_are_offline_safe_and_reject_external_urls() {
        struct StubTransport;
        impl HttpTransport for StubTransport {
            fn post<'a>(
                &'a self,
                _request: crate::providers::remote::RemoteRequest,
            ) -> std::pin::Pin<
                Box<
                    dyn std::future::Future<
                            Output = Result<
                                crate::providers::remote::RemoteResponse,
                                crate::providers::remote::TransportError,
                            >,
                        > + Send
                        + 'a,
                >,
            > {
                Box::pin(async {
                    Err(crate::providers::remote::TransportError::Network(
                        "stub offline".to_owned(),
                    ))
                })
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let service = StudioService::new(StudioConfig {
            data_dir: Some(dir.path().to_path_buf()),
            api_token: Some("a".repeat(32)),
            environ: Some(HashMap::new()),
            transport: Some(Arc::new(StubTransport)),
            ..StudioConfig::default()
        })
        .unwrap();
        let response =
            reference_images_route(&service.state, Some("q=Mahindra%20Thar%20side%20view")).await;
        assert_eq!(response.status, StatusCode::OK);
        let document: Value = serde_json::from_slice(&response.body).unwrap();
        assert_eq!(document["images"], serde_json::json!([]));
        assert_eq!(document["offline"], serde_json::json!(true));

        let missing = reference_images_route(&service.state, None).await;
        assert_eq!(missing.status, StatusCode::BAD_REQUEST);

        for query in [
            None,
            Some("url=https%3A%2F%2Fevil.example%2Fimage.png"),
            Some("url=http%3A%2F%2Fupload.wikimedia.org%2Fwikipedia%2Fa%2Fb.jpg"),
            Some("url=https%3A%2F%2Fupload.wikimedia.org.evil.example%2Fwikipedia%2Fa%2Fb.jpg"),
            Some("url=https%3A%2F%2Fupload.wikimedia.org%2Fwikipedia%2F..%2Fb.jpg"),
            Some("url=https%3A%2F%2Fupload.wikimedia.org%2F%3Fa%3Db"),
        ] {
            let response = reference_image_proxy_route(&service.state, query).await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{query:?}");
        }

        // Valid Wikimedia URL under transport_override must never hit live network.
        let stubbed = reference_image_proxy_route(
            &service.state,
            Some("url=https%3A%2F%2Fupload.wikimedia.org%2Fwikipedia%2Fcommons%2Fa%2Fb.jpg"),
        )
        .await;
        assert_eq!(stubbed.status, StatusCode::BAD_GATEWAY);
    }

    #[test]
    fn the_cad_provider_route_carries_the_route_bearer_gate() {
        assert!(RouteKind::ProvidersCad.requires_route_bearer());
        assert!(RouteKind::ProviderModels.requires_route_bearer());
        assert!(RouteKind::Journal.requires_route_bearer());
        assert!(RouteKind::Compare.requires_route_bearer());
        assert!(RouteKind::Feature.requires_route_bearer());
        assert!(RouteKind::Manufacturing.requires_route_bearer());
        assert!(!RouteKind::Health.requires_route_bearer());
        assert!(!RouteKind::Providers.requires_route_bearer());
    }

    #[test]
    fn design_identifiers_are_sha256_digests() {
        assert!(valid_design_id(&"a".repeat(64)));
        assert!(!valid_design_id(&"a".repeat(63)));
        assert!(!valid_design_id(&"A".repeat(64)));
        assert!(!valid_design_id(""));
    }

    /// The headers a worker answer may contribute to the front door's response.
    fn forwarded_names(response: &OutResponse) -> Vec<String> {
        response
            .headers
            .iter()
            .map(|(name, _)| name.clone())
            .collect()
    }

    #[test]
    fn a_worker_answer_cannot_replace_or_add_security_headers() {
        let response = WorkerResponse {
            status: 200,
            headers: vec![
                ("content-type".to_owned(), "image/svg+xml".to_owned()),
                ("content-disposition".to_owned(), "inline".to_owned()),
                ("x-studio-design-id".to_owned(), "abc".to_owned()),
                // Everything below is dropped: no worker header may weaken
                // this origin.
                (
                    "content-security-policy".to_owned(),
                    "default-src *".to_owned(),
                ),
                ("x-frame-options".to_owned(), "ALLOWALL".to_owned()),
                ("set-cookie".to_owned(), "studio=attacker".to_owned()),
                ("access-control-allow-origin".to_owned(), "*".to_owned()),
                (
                    "cache-control".to_owned(),
                    "public, max-age=31536000".to_owned(),
                ),
                (
                    "strict-transport-security".to_owned(),
                    "max-age=0".to_owned(),
                ),
                (
                    "Content-Security-Policy".to_owned(),
                    "default-src *".to_owned(),
                ),
            ],
            body: b"<svg/>".to_vec(),
        };

        let forwarded = worker_response(response);
        let names = forwarded_names(&forwarded);
        assert!(names.contains(&"content-type".to_owned()));
        assert!(names.contains(&"content-disposition".to_owned()));
        assert!(names.contains(&"x-studio-design-id".to_owned()));
        for dropped in [
            "content-security-policy",
            "x-frame-options",
            "set-cookie",
            "access-control-allow-origin",
            "cache-control",
            "strict-transport-security",
        ] {
            assert!(
                !names.iter().any(|name| name == dropped),
                "{dropped} must not be forwarded from the worker"
            );
        }

        // The finished response carries the front door's own values.
        let built = finish(forwarded, false);
        for (name, value) in SECURITY_HEADERS {
            assert_eq!(
                built
                    .headers()
                    .get(*name)
                    .and_then(|value| value.to_str().ok()),
                Some(*value),
                "{name} is the front door's value"
            );
        }
        assert!(built.headers().get("set-cookie").is_none());
    }

    #[test]
    fn the_front_door_security_headers_always_win() {
        let mut response = OutResponse::json(StatusCode::OK, b"{}".to_vec());
        // A route handler may try to relax the header set; it must not
        // succeed.
        response
            .headers
            .push(("x-frame-options".to_owned(), "ALLOWALL".to_owned()));
        response.headers.push((
            "content-security-policy".to_owned(),
            "default-src *".to_owned(),
        ));
        let built = finish(response, false);
        for (name, value) in SECURITY_HEADERS {
            assert_eq!(
                built
                    .headers()
                    .get(*name)
                    .and_then(|value| value.to_str().ok()),
                Some(*value),
                "{name} is the front door's value"
            );
        }
        assert_eq!(
            built.headers().get_all("x-frame-options").iter().count(),
            1,
            "the relaxed value is replaced, not duplicated"
        );
    }

    #[test]
    fn static_responses_change_only_the_cache_and_the_html_csp() {
        let asset = finish(
            OutResponse::static_file(
                "text/javascript; charset=utf-8",
                crate::static_files::STATIC_IMMUTABLE_CACHE,
                false,
                b"console.log(1);".to_vec(),
            ),
            false,
        );
        assert_eq!(
            asset
                .headers()
                .get("cache-control")
                .and_then(|value| value.to_str().ok()),
            Some(crate::static_files::STATIC_IMMUTABLE_CACHE)
        );
        assert_eq!(
            asset
                .headers()
                .get("content-security-policy")
                .and_then(|value| value.to_str().ok()),
            Some(API_CSP)
        );
        for name in [
            "cross-origin-opener-policy",
            "cross-origin-resource-policy",
            "referrer-policy",
            "x-content-type-options",
            "x-frame-options",
        ] {
            assert!(asset.headers().get(name).is_some(), "{name} is present");
        }

        let html = finish(
            OutResponse::static_file(
                "text/html; charset=utf-8",
                crate::static_files::STATIC_NO_CACHE,
                true,
                b"<!doctype html>".to_vec(),
            ),
            false,
        );
        assert_eq!(
            html.headers()
                .get("content-security-policy")
                .and_then(|value| value.to_str().ok()),
            Some(STATIC_HTML_CSP)
        );
        assert!(STATIC_HTML_CSP.contains("worker-src 'self' blob:"));
        assert!(STATIC_HTML_CSP.contains("img-src 'self' data: blob:"));
        assert_eq!(
            html.headers()
                .get("cache-control")
                .and_then(|value| value.to_str().ok()),
            Some(crate::static_files::STATIC_NO_CACHE)
        );
    }

    #[test]
    fn the_launch_nonce_is_header_safe_or_absent() {
        let mut environ = BTreeMap::new();
        assert_eq!(launch_nonce_from(&environ), None);
        environ.insert(LAUNCH_NONCE_ENV_VAR.to_owned(), "  ".to_owned());
        assert_eq!(launch_nonce_from(&environ), None);
        environ.insert(
            LAUNCH_NONCE_ENV_VAR.to_owned(),
            " nonce-abc_123 ".to_owned(),
        );
        assert_eq!(
            launch_nonce_from(&environ).as_deref(),
            Some("nonce-abc_123")
        );
        environ.insert(LAUNCH_NONCE_ENV_VAR.to_owned(), "bad\nnonce".to_owned());
        assert_eq!(launch_nonce_from(&environ), None);
        environ.insert(LAUNCH_NONCE_ENV_VAR.to_owned(), "a".repeat(257));
        assert_eq!(launch_nonce_from(&environ), None);
    }
}
