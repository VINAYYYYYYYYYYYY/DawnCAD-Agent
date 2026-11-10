//! The provider model catalog behind `GET /api/studio/providers/{id}/models`.
//!
//! The route answers one envelope for every registry provider:
//!
//! ```json
//! {"provider":"openrouter","source":"openrouter",
//!  "fetched_at":"2026-10-20T12:00:00Z",
//!  "models":[{"id":"minimax/minimax-m3.1-flash:free",
//!             "name":"MiniMax M3.1 Flash (free)",
//!             "context_length":262144,
//!             "pricing":{"prompt":0.0,"completion":0.0},
//!             "free":true,"supports_tools":true}]}
//! ```
//!
//! `pricing.prompt` and `pricing.completion` are the provider's own numbers
//! in its own unit (OpenRouter reports USD per token); the backend neither
//! converts nor invents them. A provider failure is reported inside the same
//! envelope: HTTP 200, `models: []`, `source: "none"` and `error` set. Only
//! an unknown provider (404) and a missing remote-egress consent (403) are
//! route-level errors.
//!
//! # Sources
//!
//! The registry decides where a listing comes from:
//!
//! * a `ModelsSource::Url` row sends one bounded GET with the protocol's own
//!   auth header (Bearer, `x-api-key`, or `x-goog-api-key`). OpenCode's
//!   catalog drops every `-free` model id because OpenCode documents that
//!   free chat models are only available in its own app.
//! * a `ModelsSource::Static` row lists the registry's short suggestions and
//!   opens no connection.
//! * the built-in local helper lists one static row.
//!
//! # Limits
//!
//! The transport timeout is [`CATALOG_REQUEST_TIMEOUT_SECONDS`], the remote
//! body is capped at [`MAX_CATALOG_RESPONSE_BYTES`], and the listing at
//! [`MAX_MODELS`] rows. A successful remote listing is cached in memory for
//! [`MODEL_CACHE_TTL_SECONDS`] per provider and key/URL fingerprint (a SHA-256
//! digest, never the key). The key is never written to a log, a cache entry,
//! an error or a response.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::json::Json;
use crate::providers::ProviderFailure;
use crate::providers::registry::{
    self, ModelsSource, Protocol, ProviderKind, ProviderSpec, is_opencode,
};
use crate::providers::remote::{
    GetRequest, HttpTransport, RemoteResponse, TransportError, credential, models_url,
    resolved_options, session_id_for,
};
use crate::settings::{StoredKeys, StoredOptions};

/// The lifetime of one successful cached model listing.
pub const MODEL_CACHE_TTL_SECONDS: u64 = 600;
/// The bounded timeout of one remote model listing.
pub const CATALOG_REQUEST_TIMEOUT_SECONDS: u64 = 15;
/// The largest remote model-listing body the transport reads.
pub const MAX_CATALOG_RESPONSE_BYTES: usize = 4_000_000;
/// The largest number of rows one listing carries.
pub const MAX_MODELS: usize = 500;
/// The largest number of cached listings one service keeps.
pub const MAX_CACHE_ENTRIES: usize = 32;
/// The largest model name kept in a row; the id is never truncated.
pub const MAX_MODEL_NAME_LENGTH: usize = 200;
/// The fixed OpenRouter model-listing endpoint.
pub const OPENROUTER_MODELS_URL: &str = "https://openrouter.ai/api/v1/models";

const REFERER: &str = "https://dawn-cad-agent.local/studio";
const ANTHROPIC_VERSION: &str = "2023-06-01";

/// Where one listing came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CatalogSource {
    OpenRouter,
    OpenAi,
    Static,
    None,
    /// A provider whose registry row supplied the listing.
    Provider(&'static str),
}

impl CatalogSource {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::OpenRouter => "openrouter",
            Self::OpenAi => "openai",
            Self::Static => "static",
            Self::None => "none",
            Self::Provider(id) => id,
        }
    }
}

/// The prices of one model in the provider's own currency and unit.
#[derive(Clone, Debug, PartialEq)]
pub struct ModelPricing {
    pub prompt: f64,
    pub completion: f64,
}

/// One model a provider can use.
#[derive(Clone, Debug, PartialEq)]
pub struct ModelEntry {
    pub id: String,
    pub name: String,
    pub context_length: Option<u64>,
    pub pricing: Option<ModelPricing>,
    pub free: bool,
    pub supports_tools: Option<bool>,
}

impl ModelEntry {
    fn static_entry(id: &str, name: &str, free: bool) -> Self {
        Self {
            id: id.to_owned(),
            name: name.to_owned(),
            context_length: None,
            pricing: None,
            free,
            supports_tools: None,
        }
    }

    fn to_json(&self) -> Json {
        let mut entries: Vec<(&'static str, Json)> = vec![
            ("id", Json::String(self.id.clone())),
            ("name", Json::String(self.name.clone())),
        ];
        if let Some(context_length) = self.context_length {
            entries.push(("context_length", Json::UInt(context_length)));
        }
        if let Some(pricing) = &self.pricing {
            entries.push((
                "pricing",
                Json::object(vec![
                    ("prompt", Json::Float(pricing.prompt)),
                    ("completion", Json::Float(pricing.completion)),
                ]),
            ));
        }
        entries.push(("free", Json::Bool(self.free)));
        if let Some(supports_tools) = self.supports_tools {
            entries.push(("supports_tools", Json::Bool(supports_tools)));
        }
        Json::object(entries)
    }
}

/// One provider's model-catalog envelope.
#[derive(Clone, Debug, PartialEq)]
pub struct CatalogListing {
    pub provider: String,
    pub source: CatalogSource,
    pub fetched_at: String,
    pub models: Vec<ModelEntry>,
    pub error: Option<String>,
}

impl CatalogListing {
    /// Render the exact wire shape of the route.
    #[must_use]
    pub fn to_json(&self) -> Json {
        let mut entries = vec![
            ("provider", Json::String(self.provider.clone())),
            ("source", Json::String(self.source.as_str().to_owned())),
            ("fetched_at", Json::String(self.fetched_at.clone())),
            (
                "models",
                Json::Array(self.models.iter().map(ModelEntry::to_json).collect()),
            ),
        ];
        if let Some(error) = &self.error {
            entries.push(("error", Json::String(error.clone())));
        }
        Json::object(entries)
    }
}

/// The only failures that are not carried inside the envelope.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CatalogFailure {
    /// The provider id is not a catalog provider.
    UnknownProvider,
    /// A remote listing was requested without `allow_remote=true`.
    ConsentRequired,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct CacheKey {
    provider: &'static str,
    fingerprint: String,
}

#[derive(Clone, Debug)]
struct CachedListing {
    fetched_at_epoch: u64,
    listing: CatalogListing,
}

/// The in-memory model-listing cache.
pub struct ModelCatalog {
    ttl_seconds: u64,
    now: Arc<dyn Fn() -> u64 + Send + Sync>,
    entries: Mutex<HashMap<CacheKey, CachedListing>>,
}

impl std::fmt::Debug for ModelCatalog {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let entries = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        formatter
            .debug_struct("ModelCatalog")
            .field("ttl_seconds", &self.ttl_seconds)
            .field("entries", &entries.len())
            .finish()
    }
}

impl Default for ModelCatalog {
    fn default() -> Self {
        Self::new()
    }
}

impl ModelCatalog {
    /// A cache with the product TTL and the wall clock.
    #[must_use]
    pub fn new() -> Self {
        Self::with_clock(
            MODEL_CACHE_TTL_SECONDS,
            Arc::new(current_epoch_seconds as fn() -> u64),
        )
    }

    /// A cache with an explicit TTL and clock (the test seam).
    #[must_use]
    pub fn with_clock(ttl_seconds: u64, now: Arc<dyn Fn() -> u64 + Send + Sync>) -> Self {
        Self {
            ttl_seconds,
            now,
            entries: Mutex::new(HashMap::new()),
        }
    }

    /// The configured lifetime of one cached listing.
    #[must_use]
    pub fn ttl_seconds(&self) -> u64 {
        self.ttl_seconds
    }

    /// Drop every cached listing.
    pub fn clear(&self) {
        self.entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
    }

    fn now_epoch(&self) -> u64 {
        (self.now)()
    }

    fn lookup(&self, key: &CacheKey) -> Option<CatalogListing> {
        let now = self.now_epoch();
        let entries = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let cached = entries.get(key)?;
        if now.saturating_sub(cached.fetched_at_epoch) < self.ttl_seconds {
            Some(cached.listing.clone())
        } else {
            None
        }
    }

    fn store(&self, key: CacheKey, fetched_at_epoch: u64, listing: &CatalogListing) {
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        entries.retain(|_, cached| {
            fetched_at_epoch.saturating_sub(cached.fetched_at_epoch) < self.ttl_seconds
        });
        if entries.len() >= MAX_CACHE_ENTRIES && !entries.contains_key(&key) {
            let oldest = entries
                .iter()
                .min_by_key(|(_, cached)| cached.fetched_at_epoch)
                .map(|(key, _)| key.clone());
            if let Some(oldest) = oldest {
                entries.remove(&oldest);
            }
        }
        entries.insert(
            key,
            CachedListing {
                fetched_at_epoch,
                listing: listing.clone(),
            },
        );
    }
}

/// Return the model catalog of one provider.
///
/// `allow_remote` is the operator's per-request remote-egress consent. A
/// URL-based API-key listing refuses without it; a static list and a local
/// loopback server open no remote connection and need none.
///
/// # Errors
///
/// Returns [`CatalogFailure::UnknownProvider`] for an id that is not a
/// registry provider and [`CatalogFailure::ConsentRequired`] when a remote
/// listing is requested without consent. Provider, transport and parse
/// failures are reported inside the returned envelope.
#[allow(clippy::too_many_arguments)]
pub async fn list_models(
    catalog: &ModelCatalog,
    provider_id: &str,
    allow_remote: bool,
    environ: &BTreeMap<String, String>,
    stored: &StoredKeys,
    stored_options: &StoredOptions,
    transport: &dyn HttpTransport,
) -> Result<CatalogListing, CatalogFailure> {
    let spec = registry::spec(provider_id).ok_or(CatalogFailure::UnknownProvider)?;
    match spec.models {
        ModelsSource::Static(rows) => Ok(static_listing(
            spec,
            catalog.now_epoch(),
            rows,
            spec.kind == ProviderKind::Builtin,
        )),
        ModelsSource::Url(_) => {
            if spec.kind == ProviderKind::ApiKey && !allow_remote {
                return Err(CatalogFailure::ConsentRequired);
            }
            Ok(remote_listing(catalog, spec, environ, stored, stored_options, transport).await)
        }
    }
}

async fn remote_listing(
    catalog: &ModelCatalog,
    spec: &'static ProviderSpec,
    environ: &BTreeMap<String, String>,
    stored: &StoredKeys,
    stored_options: &StoredOptions,
    transport: &dyn HttpTransport,
) -> CatalogListing {
    let key = match spec.kind {
        ProviderKind::ApiKey => match credential(spec, environ, stored) {
            Ok(key) => Some(key),
            Err(failure) => return error_listing(catalog, spec.id, &failure),
        },
        _ => None,
    };
    let options = match resolved_options(spec, environ, stored_options) {
        Ok(options) => options,
        Err(failure) => return error_listing(catalog, spec.id, &failure),
    };
    let url = match models_url(spec, &options) {
        Ok(Some(url)) => url,
        Ok(None) => {
            return error_listing(
                catalog,
                spec.id,
                &ProviderFailure::Protocol("the provider has no model list endpoint".to_owned()),
            );
        }
        Err(failure) => return error_listing(catalog, spec.id, &failure),
    };
    let fingerprint = fingerprint(spec.id, key.as_deref().unwrap_or(""), &url);
    let cache_key = CacheKey {
        provider: spec.id,
        fingerprint,
    };
    if let Some(hit) = catalog.lookup(&cache_key) {
        return hit;
    }
    let fetched_at = catalog.now_epoch();
    let request = GetRequest {
        url: url.clone(),
        headers: catalog_headers(spec, key.as_deref()),
        timeout: Duration::from_secs(CATALOG_REQUEST_TIMEOUT_SECONDS),
        max_bytes: MAX_CATALOG_RESPONSE_BYTES,
    };
    let response = match transport.get(request).await {
        Ok(response) => response,
        Err(error) => return error_listing(catalog, spec.id, &transport_failure(error)),
    };
    let body = match checked_body(response) {
        Ok(body) => body,
        Err(failure) => return error_listing(catalog, spec.id, &failure),
    };
    let models = match spec.protocol {
        Protocol::OpenAiChat if spec.id == "openrouter" => {
            parse_model_list(&body, openrouter_entry)
        }
        Protocol::OpenAiChat => parse_model_list(&body, openai_entry),
        Protocol::AnthropicMessages => parse_model_list(&body, anthropic_entry),
        Protocol::Gemini => parse_gemini_list(&body),
        Protocol::BedrockConverse | Protocol::Builtin => Ok(Vec::new()),
    };
    let mut models = match models {
        Ok(models) => models,
        Err(failure) => return error_listing(catalog, spec.id, &failure),
    };
    if is_opencode(spec) {
        // OpenCode documents that its free chat models need the OpenCode app
        // itself; offering those ids here would promise a route the user
        // cannot use.
        models.retain(|model| !model.id.ends_with("-free"));
        models.truncate(MAX_MODELS);
    }
    let listing = CatalogListing {
        provider: spec.id.to_owned(),
        source: match spec.id {
            "openrouter" => CatalogSource::OpenRouter,
            "openai" => CatalogSource::OpenAi,
            _ => CatalogSource::Provider(spec.id),
        },
        fetched_at: format_timestamp(fetched_at),
        models,
        error: None,
    };
    catalog.store(cache_key, fetched_at, &listing);
    listing
}

/// The auth header of one model listing, which is the protocol's own header.
fn catalog_headers(spec: &ProviderSpec, key: Option<&str>) -> Vec<(String, String)> {
    let mut headers = vec![
        ("Accept".to_owned(), "application/json".to_owned()),
        ("User-Agent".to_owned(), registry::opencode_user_agent()),
    ];
    if spec.id == "openrouter" {
        headers.push(("HTTP-Referer".to_owned(), REFERER.to_owned()));
        headers.push(("X-Title".to_owned(), "dawn-cad-studio".to_owned()));
    }
    if let Some(key) = key {
        match spec.protocol {
            Protocol::OpenAiChat if spec.id == "azure_openai" => {
                headers.push(("api-key".to_owned(), key.to_owned()));
            }
            Protocol::AnthropicMessages => {
                headers.push(("x-api-key".to_owned(), key.to_owned()));
                headers.push(("anthropic-version".to_owned(), ANTHROPIC_VERSION.to_owned()));
            }
            Protocol::Gemini => {
                headers.push(("x-goog-api-key".to_owned(), key.to_owned()));
            }
            Protocol::OpenAiChat | Protocol::BedrockConverse => {
                headers.push(("Authorization".to_owned(), format!("Bearer {key}")));
            }
            Protocol::Builtin => {}
        }
    }
    if is_opencode(spec) {
        headers.push(("x-opencode-session".to_owned(), session_id_for(None)));
    }
    headers
}

/// The canonical catalog provider id, or `None`.
#[must_use]
pub fn canonical_provider(provider_id: &str) -> Option<&'static str> {
    registry::spec(provider_id).map(|spec| spec.id)
}

/// Whether a query string carries `name=true`.
///
/// The flag is deliberately exact: at least one member must be the literal
/// `true`. A missing, empty or differently cased value does not consent, and
/// a second `false` member cannot revoke an explicit `true`.
#[must_use]
pub fn query_flag_true(query: Option<&str>, name: &str) -> bool {
    let Some(query) = query else {
        return false;
    };
    query.split('&').any(|pair| {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        percent_decode(key) == name && percent_decode(value) == "true"
    })
}

/// Decode one query component like a browser form value.
fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'+' => {
                decoded.push(b' ');
                index += 1;
            }
            b'%' if index + 2 < bytes.len() => {
                match (hex_value(bytes[index + 1]), hex_value(bytes[index + 2])) {
                    (Some(high), Some(low)) => {
                        decoded.push((high << 4) | low);
                        index += 3;
                    }
                    _ => {
                        decoded.push(b'%');
                        index += 1;
                    }
                }
            }
            byte => {
                decoded.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Render an aware UTC timestamp (`%Y-%m-%dT%H:%M:%SZ`).
#[must_use]
pub fn format_timestamp(epoch_seconds: u64) -> String {
    let days = i64::try_from(epoch_seconds / 86_400).unwrap_or(i64::MAX);
    let seconds = epoch_seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        seconds / 3_600,
        (seconds % 3_600) / 60,
        seconds % 60
    )
}

/// Howard Hinnant's `civil_from_days`, for days since 1970-01-01.
fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = month_index + if month_index < 10 { 3 } else { -9 };
    (
        year + i64::from(month <= 2),
        u32::try_from(month).unwrap_or(1),
        u32::try_from(day).unwrap_or(1),
    )
}

fn current_epoch_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn static_listing(
    spec: &ProviderSpec,
    fetched_at_epoch: u64,
    rows: &[(&str, &str)],
    free: bool,
) -> CatalogListing {
    CatalogListing {
        provider: spec.id.to_owned(),
        source: CatalogSource::Static,
        fetched_at: format_timestamp(fetched_at_epoch),
        models: rows
            .iter()
            .filter(|(id, _)| !(is_opencode(spec) && id.ends_with("-free")))
            .map(|(id, name)| ModelEntry::static_entry(id, name, free))
            .collect(),
        error: None,
    }
}

/// A cache fingerprint: a SHA-256 digest of the provider, the key and the
/// resolved models URL. The key itself is never stored.
fn fingerprint(provider: &str, key: &str, url: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(provider.as_bytes());
    hasher.update([0]);
    hasher.update(key.as_bytes());
    hasher.update([0]);
    hasher.update(url.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        hex.push_str(&format!("{byte:02x}"));
    }
    hex
}

fn transport_failure(error: TransportError) -> ProviderFailure {
    match error {
        TransportError::Timeout => ProviderFailure::Timeout(
            "the provider model listing exceeded its bounded timeout".to_owned(),
        ),
        TransportError::Network(class) => {
            ProviderFailure::Network(format!("the provider network call failed: {class}"))
        }
        TransportError::TooLarge(message) | TransportError::Internal(message) => {
            ProviderFailure::Internal(message)
        }
    }
}

fn checked_body(response: RemoteResponse) -> Result<Vec<u8>, ProviderFailure> {
    if (300..400).contains(&response.status) {
        return Err(ProviderFailure::Network(
            "redirects to a different origin are refused".to_owned(),
        ));
    }
    if !(200..300).contains(&response.status) {
        // The reason phrase is server-controlled and could reflect anything,
        // including the credential the provider just received. The status
        // and our own explanation are returned; the phrase never is.
        let message = if response.status == 401 || response.status == 403 {
            format!(
                "the provider rejected the stored credential (HTTP {})",
                response.status
            )
        } else if response.status == 429 {
            "usage limit reached".to_owned()
        } else {
            format!("the provider returned HTTP {}", response.status)
        };
        return Err(ProviderFailure::Protocol(message));
    }
    if response
        .content_length
        .is_some_and(|value| value > MAX_CATALOG_RESPONSE_BYTES as u64)
        || response.body.len() > MAX_CATALOG_RESPONSE_BYTES
    {
        return Err(ProviderFailure::Internal(
            "the provider response exceeded the bounded size".to_owned(),
        ));
    }
    Ok(response.body)
}

fn parse_model_list(
    body: &[u8],
    mapper: fn(&Value) -> Option<ModelEntry>,
) -> Result<Vec<ModelEntry>, ProviderFailure> {
    let payload: Value = serde_json::from_slice(body).map_err(|_| {
        ProviderFailure::Protocol("the provider response was not valid JSON".to_owned())
    })?;
    let rows = match &payload {
        Value::Object(object) => match object.get("data") {
            Some(Value::Array(rows)) => rows.as_slice(),
            _ => {
                return Err(ProviderFailure::Protocol(
                    "the provider response did not declare a model list".to_owned(),
                ));
            }
        },
        Value::Array(rows) => rows.as_slice(),
        _ => {
            return Err(ProviderFailure::Protocol(
                "the provider response was not a JSON object".to_owned(),
            ));
        }
    };
    let mut models = Vec::new();
    for row in rows {
        if let Some(entry) = mapper(row) {
            models.push(entry);
            if models.len() >= MAX_MODELS {
                break;
            }
        }
    }
    Ok(models)
}

/// Parse Gemini's `{"models":[...]}` list.
fn parse_gemini_list(body: &[u8]) -> Result<Vec<ModelEntry>, ProviderFailure> {
    let payload: Value = serde_json::from_slice(body).map_err(|_| {
        ProviderFailure::Protocol("the provider response was not valid JSON".to_owned())
    })?;
    let Some(Value::Array(rows)) = payload.get("models") else {
        return Err(ProviderFailure::Protocol(
            "the provider response did not declare a model list".to_owned(),
        ));
    };
    let mut models = Vec::new();
    for row in rows {
        let Some(object) = row.as_object() else {
            continue;
        };
        let Some(name) = object.get("name").and_then(Value::as_str) else {
            continue;
        };
        let id = name.rsplit('/').next().unwrap_or(name);
        if !valid_model_id(id) {
            continue;
        }
        let display_name = object
            .get("displayName")
            .and_then(Value::as_str)
            .map(bounded_name)
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| id.to_owned());
        models.push(ModelEntry {
            id: id.to_owned(),
            name: display_name,
            context_length: object
                .get("inputTokenLimit")
                .and_then(Value::as_u64)
                .filter(|value| *value > 0),
            pricing: None,
            free: id.ends_with("-free"),
            supports_tools: None,
        });
        if models.len() >= MAX_MODELS {
            break;
        }
    }
    Ok(models)
}

fn openrouter_entry(value: &Value) -> Option<ModelEntry> {
    let object = value.as_object()?;
    let id = object.get("id")?.as_str()?;
    if !valid_model_id(id) {
        return None;
    }
    let name = object
        .get("name")
        .and_then(Value::as_str)
        .map(bounded_name)
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| id.to_owned());
    let context_length = object
        .get("context_length")
        .and_then(Value::as_u64)
        .filter(|value| *value > 0);
    let pricing = object.get("pricing").and_then(openrouter_pricing);
    let free = pricing
        .as_ref()
        .is_some_and(|pricing| pricing.prompt == 0.0 && pricing.completion == 0.0)
        || id.ends_with(":free");
    let supports_tools = object.get("supported_parameters").map(|parameters| {
        parameters
            .as_array()
            .is_some_and(|values| values.iter().any(|value| value.as_str() == Some("tools")))
    });
    Some(ModelEntry {
        id: id.to_owned(),
        name,
        context_length,
        pricing,
        free,
        supports_tools,
    })
}

fn openai_entry(value: &Value) -> Option<ModelEntry> {
    let object = value.as_object()?;
    let id = object.get("id")?.as_str()?;
    if !valid_model_id(id) {
        return None;
    }
    let name = object
        .get("name")
        .or_else(|| object.get("display_name"))
        .and_then(Value::as_str)
        .map(bounded_name)
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| id.to_owned());
    Some(ModelEntry {
        id: id.to_owned(),
        name,
        context_length: object
            .get("context_length")
            .and_then(Value::as_u64)
            .filter(|value| *value > 0),
        pricing: None,
        free: id.ends_with(":free"),
        supports_tools: None,
    })
}

fn anthropic_entry(value: &Value) -> Option<ModelEntry> {
    let object = value.as_object()?;
    let id = object.get("id")?.as_str()?;
    if !valid_model_id(id) {
        return None;
    }
    let name = object
        .get("display_name")
        .or_else(|| object.get("name"))
        .and_then(Value::as_str)
        .map(bounded_name)
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| id.to_owned());
    Some(ModelEntry {
        id: id.to_owned(),
        name,
        context_length: None,
        pricing: None,
        free: false,
        supports_tools: None,
    })
}

fn openrouter_pricing(value: &Value) -> Option<ModelPricing> {
    let object = value.as_object()?;
    Some(ModelPricing {
        prompt: price_number(object.get("prompt")?)?,
        completion: price_number(object.get("completion")?)?,
    })
}

fn price_number(value: &Value) -> Option<f64> {
    let parsed = match value {
        Value::String(text) => text.parse::<f64>().ok()?,
        Value::Number(number) => number.as_f64()?,
        _ => return None,
    };
    if parsed.is_finite() && parsed >= 0.0 {
        Some(parsed)
    } else {
        None
    }
}

fn valid_model_id(id: &str) -> bool {
    !id.is_empty()
        && id.chars().count() <= crate::schemas::MAX_MODEL_ID_LENGTH
        && id.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | ':' | '/' | '-')
        })
}

fn bounded_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|character| !character.is_control())
        .take(MAX_MODEL_NAME_LENGTH)
        .collect();
    cleaned.trim().to_owned()
}

fn error_listing(
    catalog: &ModelCatalog,
    provider: &str,
    failure: &ProviderFailure,
) -> CatalogListing {
    let message = match failure {
        ProviderFailure::Internal(_) => "the provider model list could not be fetched".to_owned(),
        ProviderFailure::Unavailable(message)
        | ProviderFailure::Timeout(message)
        | ProviderFailure::Network(message)
        | ProviderFailure::Protocol(message)
        | ProviderFailure::Subprocess(message) => message.clone(),
        ProviderFailure::Configuration { message, .. } => message.clone(),
    };
    CatalogListing {
        provider: provider.to_owned(),
        source: CatalogSource::None,
        fetched_at: format_timestamp(catalog.now_epoch()),
        models: Vec::new(),
        error: Some(message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::future::Future;
    use std::pin::Pin;
    use std::sync::atomic::{AtomicU64, Ordering};

    type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

    #[derive(Default)]
    struct MockTransport {
        requests: Mutex<Vec<GetRequest>>,
        responses: Mutex<VecDeque<Result<RemoteResponse, TransportError>>>,
    }

    impl MockTransport {
        fn push(&self, response: Result<RemoteResponse, TransportError>) {
            self.responses.lock().unwrap().push_back(response);
        }

        fn push_json(&self, body: &[u8]) {
            self.push(Ok(RemoteResponse {
                status: 200,
                reason: Some("OK".to_owned()),
                content_length: Some(body.len() as u64),
                body: body.to_vec(),
            }));
        }

        fn requests(&self) -> Vec<GetRequest> {
            self.requests.lock().unwrap().clone()
        }
    }

    impl HttpTransport for MockTransport {
        fn post<'a>(
            &'a self,
            _request: crate::providers::remote::RemoteRequest,
        ) -> BoxFuture<'a, Result<RemoteResponse, TransportError>> {
            Box::pin(async {
                Err(TransportError::Network(
                    "the catalog must not POST".to_owned(),
                ))
            })
        }

        fn get<'a>(
            &'a self,
            request: GetRequest,
        ) -> BoxFuture<'a, Result<RemoteResponse, TransportError>> {
            self.requests.lock().unwrap().push(request);
            let response = self
                .responses
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or(Err(TransportError::Network("no mock response".to_owned())));
            Box::pin(async move { response })
        }
    }

    fn environment() -> BTreeMap<String, String> {
        let mut environ = BTreeMap::new();
        environ.insert(
            "OPENROUTER_API_KEY".to_owned(),
            "sk-or-synthetic-catalog-key-0001".to_owned(),
        );
        environ.insert(
            "OPENAI_API_KEY".to_owned(),
            "sk-synthetic-catalog-key-0002".to_owned(),
        );
        environ.insert(
            "ANTHROPIC_API_KEY".to_owned(),
            "sk-ant-synthetic-catalog-key-0003".to_owned(),
        );
        environ.insert(
            "GEMINI_API_KEY".to_owned(),
            "gemini-synthetic-catalog-key-0004".to_owned(),
        );
        environ.insert(
            "OPENCODE_API_KEY".to_owned(),
            "opencode-synthetic-catalog-key-0005".to_owned(),
        );
        environ
    }

    fn catalog() -> ModelCatalog {
        ModelCatalog::new()
    }

    const OPENROUTER_BODY: &[u8] = br#"{
        "data": [
            {"id":"minimax/minimax-m3.1-flash:free","name":"MiniMax M3.1 Flash (free)",
             "context_length":262144,"pricing":{"prompt":"0","completion":"0"},
             "supported_parameters":["tools","temperature"]},
            {"id":"anthropic/claude-sonnet-4.5","name":"Claude Sonnet 4.5",
             "context_length":200000,"pricing":{"prompt":"0.000003","completion":"0.000015"},
             "supported_parameters":["max_tokens"]},
            {"id":"odd/model","name":"","pricing":{"prompt":"-1","completion":"-1"}},
            {"id":"bad id","name":"not addressable"}
        ]
    }"#;

    #[tokio::test]
    async fn openrouter_mapping_free_detection_and_headers() {
        let mock = MockTransport::default();
        mock.push_json(OPENROUTER_BODY);
        let listing = list_models(
            &catalog(),
            "openrouter",
            true,
            &environment(),
            &StoredKeys::new(),
            &StoredOptions::new(),
            &mock,
        )
        .await
        .unwrap();
        assert_eq!(listing.provider, "openrouter");
        assert_eq!(listing.source, CatalogSource::OpenRouter);
        assert_eq!(listing.error, None);
        assert_eq!(listing.models.len(), 3);
        assert!(listing.models[0].free);
        assert_eq!(
            listing.models[0].pricing,
            Some(ModelPricing {
                prompt: 0.0,
                completion: 0.0
            })
        );
        assert!(!listing.models[1].free);
        assert_eq!(listing.models[2].id, "odd/model");
        assert_eq!(listing.models[2].pricing, None);
        let requests = mock.requests();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].url, OPENROUTER_MODELS_URL);
        assert_eq!(requests[0].timeout, Duration::from_secs(15));
        assert!(
            requests[0]
                .headers
                .iter()
                .any(|(name, value)| name == "Authorization"
                    && value == "Bearer sk-or-synthetic-catalog-key-0001")
        );
        assert!(
            requests[0]
                .headers
                .iter()
                .any(|(name, value)| name == "HTTP-Referer" && value == REFERER)
        );
    }

    #[tokio::test]
    async fn anthropic_uses_its_own_headers_and_mapping() {
        let mock = MockTransport::default();
        mock.push_json(
            br#"{"data":[{"id":"claude-sonnet-4-5","display_name":"Claude Sonnet 4.5"}],"has_more":false}"#,
        );
        let listing = list_models(
            &catalog(),
            "anthropic",
            true,
            &environment(),
            &StoredKeys::new(),
            &StoredOptions::new(),
            &mock,
        )
        .await
        .unwrap();
        assert_eq!(listing.source, CatalogSource::Provider("anthropic"));
        assert_eq!(listing.models[0].id, "claude-sonnet-4-5");
        assert_eq!(listing.models[0].name, "Claude Sonnet 4.5");
        let request = &mock.requests()[0];
        assert_eq!(request.url, "https://api.anthropic.com/v1/models");
        assert!(request.headers.iter().any(
            |(name, value)| name == "x-api-key" && value == "sk-ant-synthetic-catalog-key-0003"
        ));
        assert!(
            request
                .headers
                .iter()
                .any(|(name, value)| name == "anthropic-version" && value == "2023-06-01")
        );
        assert!(
            !request
                .headers
                .iter()
                .any(|(name, _)| name == "Authorization")
        );
    }

    #[tokio::test]
    async fn gemini_uses_the_google_list_shape() {
        let mock = MockTransport::default();
        mock.push_json(
            br#"{"models":[{"name":"models/gemini-2.5-flash","displayName":"Gemini 2.5 Flash","inputTokenLimit":1048576},{"name":"models/gemini-2.5-pro"}]}"#,
        );
        let listing = list_models(
            &catalog(),
            "google",
            true,
            &environment(),
            &StoredKeys::new(),
            &StoredOptions::new(),
            &mock,
        )
        .await
        .unwrap();
        assert_eq!(listing.models[0].id, "gemini-2.5-flash");
        assert_eq!(listing.models[0].name, "Gemini 2.5 Flash");
        assert_eq!(listing.models[0].context_length, Some(1_048_576));
        assert_eq!(listing.models[1].id, "gemini-2.5-pro");
        let request = &mock.requests()[0];
        assert_eq!(
            request.url,
            "https://generativelanguage.googleapis.com/v1beta/models"
        );
        assert!(
            request
                .headers
                .iter()
                .any(|(name, value)| name == "x-goog-api-key"
                    && value == "gemini-synthetic-catalog-key-0004")
        );
    }

    #[tokio::test]
    async fn opencode_filters_free_models_and_sends_the_client_headers() {
        let mock = MockTransport::default();
        mock.push_json(
            br#"{"data":[{"id":"deepseek-v4.1-flash"},{"id":"grok-code-free"},{"id":"claude-sonnet-4-5"}]}"#,
        );
        let listing = list_models(
            &catalog(),
            "opencode_zen",
            true,
            &environment(),
            &StoredKeys::new(),
            &StoredOptions::new(),
            &mock,
        )
        .await
        .unwrap();
        let ids: Vec<&str> = listing
            .models
            .iter()
            .map(|model| model.id.as_str())
            .collect();
        assert_eq!(ids, ["deepseek-v4.1-flash", "claude-sonnet-4-5"]);
        let request = &mock.requests()[0];
        assert_eq!(request.url, "https://opencode.ai/inference/v1/models");
        assert!(
            request
                .headers
                .iter()
                .any(|(name, value)| name == "User-Agent" && value == "dawn-cad-agent/0.1.0")
        );
        assert!(
            request
                .headers
                .iter()
                .any(|(name, _)| name == "x-opencode-session")
        );
    }

    #[tokio::test]
    async fn static_lists_need_no_consent_and_open_no_connection() {
        let mock = MockTransport::default();
        let listing = list_models(
            &catalog(),
            "zhipu",
            false,
            &environment(),
            &StoredKeys::new(),
            &StoredOptions::new(),
            &mock,
        )
        .await
        .unwrap();
        assert_eq!(listing.source, CatalogSource::Static);
        assert_eq!(listing.models.len(), 3);
        assert!(mock.requests().is_empty());
    }

    #[tokio::test]
    async fn a_local_provider_lists_without_consent_or_key() {
        let mock = MockTransport::default();
        mock.push_json(br#"{"data":[{"id":"llama3.2"},{"id":"qwen3"}]}"#);
        let mut options = StoredOptions::new();
        options.insert(
            "ollama",
            [("base_url", "http://127.0.0.1:11434".to_owned())]
                .into_iter()
                .collect(),
        );
        let listing = list_models(
            &catalog(),
            "ollama",
            false,
            &environment(),
            &StoredKeys::new(),
            &options,
            &mock,
        )
        .await
        .unwrap();
        assert_eq!(listing.source, CatalogSource::Provider("ollama"));
        assert_eq!(listing.models[0].id, "llama3.2");
        assert_eq!(mock.requests()[0].url, "http://127.0.0.1:11434/v1/models");
    }

    #[tokio::test]
    async fn a_missing_key_is_reported_inside_the_envelope() {
        let mock = MockTransport::default();
        let listing = list_models(
            &catalog(),
            "openai",
            true,
            &BTreeMap::new(),
            &StoredKeys::new(),
            &StoredOptions::new(),
            &mock,
        )
        .await
        .unwrap();
        assert_eq!(listing.source, CatalogSource::None);
        assert!(listing.models.is_empty());
        assert!(listing.error.unwrap().contains("not configured"));
        assert!(mock.requests().is_empty());
    }

    #[tokio::test]
    async fn consent_is_required_for_a_url_listing() {
        let mock = MockTransport::default();
        assert_eq!(
            list_models(
                &catalog(),
                "openrouter",
                false,
                &environment(),
                &StoredKeys::new(),
                &StoredOptions::new(),
                &mock,
            )
            .await
            .unwrap_err(),
            CatalogFailure::ConsentRequired
        );
        assert_eq!(
            list_models(
                &catalog(),
                "nope",
                true,
                &environment(),
                &StoredKeys::new(),
                &StoredOptions::new(),
                &mock,
            )
            .await
            .unwrap_err(),
            CatalogFailure::UnknownProvider
        );
    }

    #[tokio::test]
    async fn cache_is_per_provider_and_key_fingerprint() {
        let clock = Arc::new(AtomicU64::new(1_000));
        let ticking = Arc::clone(&clock);
        let cache = ModelCatalog::with_clock(
            MODEL_CACHE_TTL_SECONDS,
            Arc::new(move || ticking.load(Ordering::SeqCst)),
        );
        let mock = MockTransport::default();
        mock.push_json(OPENROUTER_BODY);
        mock.push_json(OPENROUTER_BODY);
        mock.push_json(OPENROUTER_BODY);

        let first = list_models(
            &cache,
            "openrouter",
            true,
            &environment(),
            &StoredKeys::new(),
            &StoredOptions::new(),
            &mock,
        )
        .await
        .unwrap();
        clock.store(1_500, Ordering::SeqCst);
        let second = list_models(
            &cache,
            "openrouter",
            true,
            &environment(),
            &StoredKeys::new(),
            &StoredOptions::new(),
            &mock,
        )
        .await
        .unwrap();
        assert_eq!(first, second);
        assert_eq!(mock.requests().len(), 1);

        let mut other = environment();
        other.insert(
            "OPENROUTER_API_KEY".to_owned(),
            "sk-or-synthetic-catalog-key-9999".to_owned(),
        );
        list_models(
            &cache,
            "openrouter",
            true,
            &other,
            &StoredKeys::new(),
            &StoredOptions::new(),
            &mock,
        )
        .await
        .unwrap();
        assert_eq!(mock.requests().len(), 2);

        clock.store(1_500 + MODEL_CACHE_TTL_SECONDS - 1, Ordering::SeqCst);
        list_models(
            &cache,
            "openrouter",
            true,
            &other,
            &StoredKeys::new(),
            &StoredOptions::new(),
            &mock,
        )
        .await
        .unwrap();
        assert_eq!(mock.requests().len(), 2);
        clock.store(1_500 + MODEL_CACHE_TTL_SECONDS, Ordering::SeqCst);
        list_models(
            &cache,
            "openrouter",
            true,
            &other,
            &StoredKeys::new(),
            &StoredOptions::new(),
            &mock,
        )
        .await
        .unwrap();
        assert_eq!(mock.requests().len(), 3);
    }

    #[tokio::test]
    async fn remote_failures_are_reported_in_the_envelope() {
        let mock = MockTransport::default();
        mock.push(Ok(RemoteResponse {
            status: 401,
            reason: Some("Unauthorized".to_owned()),
            content_length: Some(2),
            body: b"{}".to_vec(),
        }));
        let listing = list_models(
            &catalog(),
            "openrouter",
            true,
            &environment(),
            &StoredKeys::new(),
            &StoredOptions::new(),
            &mock,
        )
        .await
        .unwrap();
        assert_eq!(listing.source, CatalogSource::None);
        assert!(listing.models.is_empty());
        let error = listing.error.unwrap();
        assert!(error.contains("rejected the stored credential"), "{error}");
        assert!(!error.contains("sk-or-synthetic"));

        mock.push(Ok(RemoteResponse {
            status: 429,
            reason: Some("Too Many Requests".to_owned()),
            content_length: None,
            body: Vec::new(),
        }));
        let listing = list_models(
            &catalog(),
            "openrouter",
            true,
            &environment(),
            &StoredKeys::new(),
            &StoredOptions::new(),
            &mock,
        )
        .await
        .unwrap();
        assert_eq!(listing.error.as_deref(), Some("usage limit reached"));
    }

    #[test]
    fn timestamps_are_utc_and_stable() {
        assert_eq!(format_timestamp(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_timestamp(1_700_000_000), "2023-11-14T22:13:20Z");
    }
}
