//! Remote chat protocols with a fixed allowlist and bounded transport.
//!
//! Every request is built from one [`ProviderSpec`](super::registry::ProviderSpec):
//! the endpoint, the authentication header and the body shape are decided by
//! the spec's protocol, never by the caller. Redirects are refused, the
//! credential is read only from the stored settings or the documented
//! environment name, a plain chat request times out after 120 seconds, a design
//! turn after 180 seconds, and the response body is capped at 1,000,000
//! bytes. The caller passes the timeout explicitly; it is never chosen by the
//! HTTP request. A [`HttpTransport`] seam exists so tests can verify the wire
//! request and error mapping without a live provider; the production
//! implementation is [`ReqwestTransport`].
//!
//! The final URL is checked against the spec's host before it is sent: the
//! fixed host, the templated Bedrock/Azure host built from a validated option,
//! or a loopback address for a local provider. Nothing else is reachable.

use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::OnceLock;
use std::time::Duration;

use serde_json::Value;

use crate::json::quote_ascii;
use crate::json_input::{JsonInputError, decode_json_bytes};
use crate::pytext;
use crate::schemas::has_overwide_integer;
use crate::settings::{StoredKeys, StoredOptions};

use super::registry::{
    ModelsSource, OptionSpec, Protocol, ProviderKind, ProviderSpec, encode_path_segment,
    is_opencode, matches_pattern, opencode_user_agent,
};
use super::{ChatOutcome, ChatUsage, ProviderFailure, usage};

/// The budget of one plain chat reply. Reasoning models (DeepSeek, Kimi, GLM
/// on OpenCode Go) routinely think for longer than 30 seconds before the
/// first token, so a plain chat gets two minutes.
pub const STUDIO_REQUEST_TIMEOUT_SECONDS: u64 = 120;
/// The longer budget a remote design turn gets: free and reasoning models need
/// more than a plain chat budget to author a non-template `ConstructionScript`, and the
/// turn may spend one repair call.
pub const STUDIO_DESIGN_REQUEST_TIMEOUT_SECONDS: u64 = 180;
/// The wall deadline of one streamed provider call. A reasoning model that
/// keeps sending tokens is never cut off by the silence budget, so this is
/// the bound on the whole call: 15 minutes.
pub const STREAM_WALL_TIMEOUT_SECONDS: u64 = 900;
/// The largest raw event stream one streamed call may send. Every token is
/// one SSE event of a few hundred bytes, so a long reasoning reply is many
/// megabytes on the wire while its assembled text stays small.
pub const MAX_STREAM_BYTES: usize = 64 * 1_000_000;
/// The largest reasoning text kept from one streamed reply.
const MAX_STREAM_REASONING_BYTES: usize = 200_000;
/// The wall deadline of one CAD build, in seconds.
pub const DESIGN_BUILD_TIMEOUT_SECONDS: u64 = 1_800;
/// A design turn builds at most twice: the first attempt and one repair build.
pub const DESIGN_TURN_BUILD_ATTEMPTS: u64 = 2;
/// A design turn calls the model at most three times: the design, one
/// validation repair and one build repair. The two repairs have separate
/// budgets, so a JSON slip never costs the turn its geometry repair.
pub const DESIGN_TURN_MODEL_CALLS: u64 = 3;
/// The backend's own worst-case wall time for one design turn, in seconds.
#[must_use]
pub const fn design_turn_budget_seconds() -> u64 {
    DESIGN_TURN_MODEL_CALLS * STREAM_WALL_TIMEOUT_SECONDS
        + DESIGN_TURN_BUILD_ATTEMPTS * DESIGN_BUILD_TIMEOUT_SECONDS
}
pub const MAX_HTTP_RESPONSE_BYTES: usize = 1_000_000;
pub const MAX_KEY_LENGTH: usize = 256;
pub const MAX_RESPONSE_TEXT_LENGTH: usize = 4_096;

const REFERER: &str = "https://dawn-cad-agent.local/studio";
const ANTHROPIC_VERSION: &str = "2023-06-01";
const ANTHROPIC_MAX_TOKENS: u64 = 8_192;
const BEDROCK_MAX_TOKENS: u64 = 8_192;

/// The process-wide OpenCode session id used when a turn carries none.
static FALLBACK_SESSION_ID: OnceLock<String> = OnceLock::new();

/// Reasoning requested for an individual provider call.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Reasoning {
    #[default]
    Default,
    Low,
    Medium,
    High,
    Off,
}

/// Live progress or token event emitted while a streamed `/api/studio/chat`
/// turn is in flight.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LiveChatEvent {
    Delta(String),
    Reasoning(String),
    Stage {
        stage: String,
        done: usize,
        total: usize,
        part: Option<String>,
        note: Option<String>,
    },
}

tokio::task_local! {
    /// Optional per-request channel receiving live token and stage events when
    /// the caller requested SSE (`Accept: text/event-stream`).
    pub static LIVE_CHAT_EVENTS: tokio::sync::mpsc::UnboundedSender<LiveChatEvent>;
}

/// Emit a live chat event when an SSE listener is attached to the current task.
pub fn emit_live_chat_event(event: LiveChatEvent) {
    let _ = LIVE_CHAT_EVENTS.try_with(|tx| {
        let _ = tx.send(event);
    });
}

/// One outbound HTTP request.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemoteRequest {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    /// Without streaming, the whole exchange's deadline. With streaming, the
    /// longest the provider may stay silent: before the headers and between
    /// two chunks. The stream as a whole is bounded by
    /// [`STREAM_WALL_TIMEOUT_SECONDS`].
    pub timeout: Duration,
    /// Ask an OpenAI-compatible provider to stream (`"stream": true`). The
    /// production transport reassembles the stream into the same
    /// `chat.completion` JSON a non-streamed reply carries, so every reader
    /// downstream stays unchanged. Test transports may ignore it.
    pub stream: bool,
}

/// One outbound bounded GET request (the provider model catalog).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GetRequest {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub timeout: Duration,
    pub max_bytes: usize,
}

/// One HTTP response after bounded reading.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemoteResponse {
    pub status: u16,
    pub reason: Option<String>,
    pub content_length: Option<u64>,
    pub body: Vec<u8>,
}

/// Transport failures with no credential or URL text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TransportError {
    Timeout,
    Network(String),
    TooLarge(String),
    /// A configuration failure that the route answers with a sanitized 500
    /// (for example an outbound header that cannot be encoded, or a malformed
    /// proxy URL).
    Internal(String),
}

/// Isolated transport seam for tests and the production reqwest client.
pub trait HttpTransport: Send + Sync {
    fn post<'a>(
        &'a self,
        request: RemoteRequest,
    ) -> Pin<Box<dyn Future<Output = Result<RemoteResponse, TransportError>> + Send + 'a>>;

    /// A bounded GET, used by the provider model catalog.
    ///
    /// Transports that only implement POST keep working: the default answers
    /// with a sanitized internal failure and never opens a connection.
    fn get<'a>(
        &'a self,
        request: GetRequest,
    ) -> Pin<Box<dyn Future<Output = Result<RemoteResponse, TransportError>> + Send + 'a>> {
        let _ = request;
        Box::pin(async move {
            Err(TransportError::Internal(
                "the transport does not support GET".to_owned(),
            ))
        })
    }
}

/// Production HTTPS transport backed by reqwest + rustls.
#[derive(Debug)]
pub struct ReqwestTransport {
    /// The direct client (no proxy attached).
    client: reqwest::Client,
    /// One client per proxy URL, built lazily like Python's per-request
    /// `build_opener`.
    proxied: std::sync::Mutex<std::collections::HashMap<String, reqwest::Client>>,
}

/// Build one provider client: no redirects, the plain-chat timeout as the
/// client default, Python proxy semantics resolved per request, and the
/// source's system trust model. A request that carries its own
/// [`RemoteRequest::timeout`] overrides the client default (reqwest's
/// per-request timeout wins), which is how a design turn gets 180 seconds
/// while a plain chat keeps 120.
fn build_client(proxy: Option<&str>) -> Result<reqwest::Client, String> {
    let builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(STUDIO_REQUEST_TIMEOUT_SECONDS))
        .no_proxy();
    let builder = crate::tls::configure_roots(builder)?;
    let builder = match proxy {
        Some(proxy_url) => builder.proxy(
            reqwest::Proxy::https(proxy_url)
                .map_err(|_| "the configured proxy could not be parsed".to_owned())?,
        ),
        None => builder,
    };
    builder
        .build()
        .map_err(|_| "the provider HTTPS client could not be initialised".to_owned())
}

impl ReqwestTransport {
    /// Build a client that never follows redirects; its timeout is the
    /// plain-chat default, and each request's own budget overrides it.
    ///
    /// Proxy handling is *not* delegated to reqwest's system matcher: the
    /// transport resolves Python's `urllib` environment rules per request
    /// (`src/proxy.rs`) and attaches the resulting proxy explicitly, so
    /// `ALL_PROXY`, uppercase/lowercase precedence and the CGI
    /// `HTTP_PROXY` suppression behave like the source.
    ///
    /// # Errors
    ///
    /// Returns a sanitized message when the client cannot be constructed.
    pub fn new() -> Result<Self, String> {
        Ok(Self {
            client: build_client(None)?,
            proxied: std::sync::Mutex::new(std::collections::HashMap::new()),
        })
    }

    /// The client to use for one proxy URL, built once per URL.
    fn client_for_proxy(&self, proxy_url: &str) -> Result<reqwest::Client, TransportError> {
        let mut cache = self
            .proxied
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(client) = cache.get(proxy_url) {
            return Ok(client.clone());
        }
        let client = build_client(Some(proxy_url)).map_err(TransportError::Internal)?;
        cache.insert(proxy_url.to_owned(), client.clone());
        Ok(client)
    }
}

/// The value `urllib` would use as `req.host` for proxy bypass.
fn request_host(url: &reqwest::Url) -> String {
    let Some(host) = url.host_str() else {
        return String::new();
    };
    let default_port = match url.scheme() {
        "https" => Some(443),
        "http" => Some(80),
        _ => None,
    };
    match url.port() {
        Some(port) if Some(port) != default_port => format!("{host}:{port}"),
        _ => host.to_owned(),
    }
}

impl HttpTransport for ReqwestTransport {
    fn post<'a>(
        &'a self,
        request: RemoteRequest,
    ) -> Pin<Box<dyn Future<Output = Result<RemoteResponse, TransportError>> + Send + 'a>> {
        Box::pin(async move {
            // `urllib` reads the process environment per request
            // (`build_opener` constructs a fresh `ProxyHandler`), so the same
            // resolution runs here rather than at client construction.
            let client = match reqwest::Url::parse(&request.url) {
                Ok(url) if url.scheme() == "https" => {
                    let environ = crate::boundary::process_environ();
                    match crate::proxy::proxy_for(&environ, "https", &request_host(&url)) {
                        Some(proxy_url) => self.client_for_proxy(&proxy_url)?,
                        None => self.client.clone(),
                    }
                }
                _ => self.client.clone(),
            };
            if request.stream {
                return post_streamed(&client, request).await;
            }
            let mut builder = client
                .post(&request.url)
                .timeout(request.timeout)
                .body(request.body);
            for (name, value) in request.headers {
                builder = builder.header(name, value);
            }
            let response = match builder.send().await {
                Ok(response) => response,
                Err(error) => return Err(map_reqwest_error(&error)),
            };
            let status = response.status().as_u16();
            let reason = response
                .status()
                .canonical_reason()
                .map(std::string::ToString::to_string);
            let content_length = response.content_length();
            if content_length.is_some_and(|value| value > MAX_HTTP_RESPONSE_BYTES as u64) {
                return Err(TransportError::TooLarge(
                    "the provider response is larger than the bounded size".to_owned(),
                ));
            }
            let mut response = response;
            let mut body = Vec::new();
            loop {
                match response.chunk().await {
                    Ok(Some(chunk)) => {
                        if body.len() + chunk.len() > MAX_HTTP_RESPONSE_BYTES {
                            return Err(TransportError::TooLarge(
                                "the provider response exceeded the bounded size during read"
                                    .to_owned(),
                            ));
                        }
                        body.extend_from_slice(&chunk);
                    }
                    Ok(None) => break,
                    Err(error) => return Err(map_reqwest_error(&error)),
                }
            }
            Ok(RemoteResponse {
                status,
                reason,
                content_length,
                body,
            })
        })
    }

    fn get<'a>(
        &'a self,
        request: GetRequest,
    ) -> Pin<Box<dyn Future<Output = Result<RemoteResponse, TransportError>> + Send + 'a>> {
        Box::pin(async move {
            let GetRequest {
                url,
                headers,
                timeout,
                max_bytes,
            } = request;
            // Like `post`, the proxy is resolved per request from the process
            // environment; a plain `http` URL (a loopback OpenAI-compatible
            // endpoint) uses the direct client.
            let client = match reqwest::Url::parse(&url) {
                Ok(parsed) if parsed.scheme() == "https" => {
                    let environ = crate::boundary::process_environ();
                    match crate::proxy::proxy_for(&environ, "https", &request_host(&parsed)) {
                        Some(proxy_url) => self.client_for_proxy(&proxy_url)?,
                        None => self.client.clone(),
                    }
                }
                _ => self.client.clone(),
            };
            let mut builder = client.get(url).timeout(timeout);
            for (name, value) in headers {
                builder = builder.header(name, value);
            }
            let response = match builder.send().await {
                Ok(response) => response,
                Err(error) => return Err(map_reqwest_error(&error)),
            };
            let status = response.status().as_u16();
            let reason = response
                .status()
                .canonical_reason()
                .map(std::string::ToString::to_string);
            let content_length = response.content_length();
            if content_length.is_some_and(|value| value > max_bytes as u64) {
                return Err(TransportError::TooLarge(
                    "the provider response is larger than the bounded size".to_owned(),
                ));
            }
            let mut response = response;
            let mut body = Vec::new();
            loop {
                match response.chunk().await {
                    Ok(Some(chunk)) => {
                        if body.len() + chunk.len() > max_bytes {
                            return Err(TransportError::TooLarge(
                                "the provider response exceeded the bounded size during read"
                                    .to_owned(),
                            ));
                        }
                        body.extend_from_slice(&chunk);
                    }
                    Ok(None) => break,
                    Err(error) => return Err(map_reqwest_error(&error)),
                }
            }
            Ok(RemoteResponse {
                status,
                reason,
                content_length,
                body,
            })
        })
    }
}

/// Turn a non-streamed OpenAI chat body into its streamed form: the same
/// request with `"stream": true` and usage in the final chunk.
fn streamed_body(body: &[u8]) -> Result<Vec<u8>, TransportError> {
    let mut value: Value = serde_json::from_slice(body).map_err(|_| {
        TransportError::Internal("the provider request body is not JSON".to_owned())
    })?;
    let Value::Object(object) = &mut value else {
        return Err(TransportError::Internal(
            "the provider request body is not a JSON object".to_owned(),
        ));
    };
    object.insert("stream".to_owned(), Value::Bool(true));
    object.insert(
        "stream_options".to_owned(),
        serde_json::json!({"include_usage": true}),
    );
    serde_json::to_vec(&value)
        .map_err(|_| TransportError::Internal("the provider request body is not JSON".to_owned()))
}

/// One streamed OpenAI-compatible chat call, reassembled.
///
/// `request.timeout` bounds every silence (until the headers, then between
/// two chunks); [`STREAM_WALL_TIMEOUT_SECONDS`] bounds the whole call. An
/// error status, or a provider that answers with plain JSON instead of an
/// event stream, is read as one bounded body exactly like a non-streamed
/// call.
async fn post_streamed(
    client: &reqwest::Client,
    request: RemoteRequest,
) -> Result<RemoteResponse, TransportError> {
    let silence = request.timeout;
    let body = streamed_body(&request.body)?;
    let mut builder = client
        .post(&request.url)
        .timeout(Duration::from_secs(STREAM_WALL_TIMEOUT_SECONDS))
        .body(body);
    for (name, value) in request.headers {
        builder = builder.header(name, value);
    }
    let mut response = match tokio::time::timeout(silence, builder.send()).await {
        Err(_) => return Err(TransportError::Timeout),
        Ok(Err(error)) => return Err(map_reqwest_error(&error)),
        Ok(Ok(response)) => response,
    };
    let status = response.status().as_u16();
    let reason = response
        .status()
        .canonical_reason()
        .map(std::string::ToString::to_string);
    let is_event_stream = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.to_ascii_lowercase().contains("text/event-stream"));
    let limit = if status == 200 && is_event_stream {
        MAX_STREAM_BYTES
    } else {
        MAX_HTTP_RESPONSE_BYTES
    };
    let mut raw = Vec::new();
    let mut assembler = StreamAssembler::default();
    loop {
        let chunk = match tokio::time::timeout(silence, response.chunk()).await {
            Err(_) => return Err(TransportError::Timeout),
            Ok(Err(error)) => return Err(map_reqwest_error(&error)),
            Ok(Ok(None)) => break,
            Ok(Ok(Some(chunk))) => chunk,
        };
        if raw.len() + chunk.len() > limit {
            return Err(TransportError::TooLarge(
                "the provider response exceeded the bounded size during read".to_owned(),
            ));
        }
        raw.extend_from_slice(&chunk);
        if limit == MAX_STREAM_BYTES {
            // Consume whole lines as they arrive so the buffer stays small.
            while let Some(end) = raw.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = raw.drain(..=end).collect();
                assembler.line(&line);
            }
            if assembler.done {
                break;
            }
        }
    }
    let (status, body) = if limit == MAX_STREAM_BYTES {
        if !raw.is_empty() {
            assembler.line(&raw);
        }
        let failed = assembler.error.is_some();
        let body = assembler.finish()?;
        // An error event inside a 200 stream is a provider failure: answer
        // it with an error status so the usual status mapping reads it.
        (if failed { 500 } else { status }, body)
    } else {
        (status, raw)
    };
    Ok(RemoteResponse {
        status,
        reason,
        content_length: Some(body.len() as u64),
        body,
    })
}

/// Rebuilds one `chat.completion` object from OpenAI-style SSE chunks.
#[derive(Default)]
struct StreamAssembler {
    id: Option<Value>,
    model: Option<Value>,
    content: String,
    reasoning: String,
    finish_reason: Option<Value>,
    usage: Option<Value>,
    error: Option<Value>,
    events: usize,
    done: bool,
}

impl StreamAssembler {
    fn line(&mut self, line: &[u8]) {
        let Ok(line) = std::str::from_utf8(line) else {
            return;
        };
        let line = line.trim();
        let Some(data) = line.strip_prefix("data:") else {
            return;
        };
        let data = data.trim();
        if data == "[DONE]" {
            self.done = true;
            return;
        }
        let Ok(Value::Object(event)) = serde_json::from_str::<Value>(data) else {
            return;
        };
        self.events += 1;
        if let Some(error) = event.get("error") {
            self.error = Some(error.clone());
            return;
        }
        if self.id.is_none() {
            self.id = event.get("id").cloned();
        }
        if self.model.is_none() {
            self.model = event.get("model").cloned();
        }
        if let Some(usage) = event.get("usage").filter(|usage| usage.is_object()) {
            self.usage = Some(usage.clone());
        }
        let Some(Value::Array(choices)) = event.get("choices") else {
            return;
        };
        let Some(Value::Object(choice)) = choices.first() else {
            return;
        };
        if let Some(reason) = choice.get("finish_reason").filter(|value| !value.is_null()) {
            self.finish_reason = Some(reason.clone());
        }
        let Some(Value::Object(delta)) = choice.get("delta") else {
            return;
        };
        if let Some(Value::String(text)) = delta.get("content") {
            if self.content.len() + text.len() <= MAX_HTTP_RESPONSE_BYTES {
                self.content.push_str(text);
                if !text.is_empty() {
                    emit_live_chat_event(LiveChatEvent::Delta(text.clone()));
                }
            }
        }
        for key in ["reasoning_content", "reasoning"] {
            if let Some(Value::String(text)) = delta.get(key) {
                if self.reasoning.len() + text.len() <= MAX_STREAM_REASONING_BYTES {
                    self.reasoning.push_str(text);
                    if !text.is_empty() {
                        emit_live_chat_event(LiveChatEvent::Reasoning(text.clone()));
                    }
                }
            }
        }
    }

    fn finish(self) -> Result<Vec<u8>, TransportError> {
        if let Some(error) = self.error {
            // A mid-stream error event: hand back the provider's own error
            // object so the usual error reading names it.
            return serde_json::to_vec(&serde_json::json!({ "error": error })).map_err(|_| {
                TransportError::Internal("the provider stream could not be assembled".to_owned())
            });
        }
        if self.events == 0 {
            return Err(TransportError::Network(
                "the provider stream ended before any event".to_owned(),
            ));
        }
        let mut message = serde_json::Map::new();
        message.insert("role".to_owned(), Value::String("assistant".to_owned()));
        message.insert("content".to_owned(), Value::String(self.content));
        if !self.reasoning.is_empty() {
            message.insert(
                "reasoning_content".to_owned(),
                Value::String(self.reasoning),
            );
        }
        let mut object = serde_json::Map::new();
        if let Some(id) = self.id {
            object.insert("id".to_owned(), id);
        }
        object.insert(
            "object".to_owned(),
            Value::String("chat.completion".to_owned()),
        );
        if let Some(model) = self.model {
            object.insert("model".to_owned(), model);
        }
        object.insert(
            "choices".to_owned(),
            serde_json::json!([{
                "index": 0,
                "finish_reason": self.finish_reason.unwrap_or(Value::Null),
                "message": Value::Object(message),
            }]),
        );
        if let Some(usage) = self.usage {
            object.insert("usage".to_owned(), usage);
        }
        serde_json::to_vec(&Value::Object(object)).map_err(|_| {
            TransportError::Internal("the provider stream could not be assembled".to_owned())
        })
    }
}

fn map_reqwest_error(error: &reqwest::Error) -> TransportError {
    if error.is_timeout() {
        return TransportError::Timeout;
    }
    let debug = format!("{error:?}");
    let class = if error.is_connect() {
        if debug.to_ascii_lowercase().contains("dns") {
            "gaierror"
        } else {
            "ConnectionRefusedError"
        }
    } else if debug.to_ascii_lowercase().contains("tls")
        || debug.to_ascii_lowercase().contains("certificate")
    {
        "SSLError"
    } else {
        "URLError"
    };
    TransportError::Network(class.to_owned())
}

/// The credential of one API-key provider: a stored key wins over the
/// documented environment variable.
///
/// The stored value keeps Python code-point fidelity; one that cannot be
/// encoded as a UTF-8 header is a sanitized internal failure.
///
/// # Errors
///
/// Returns `missing_api_key` when neither source carries a value and
/// `provider_not_configured` for an over-long key.
pub fn credential(
    spec: &ProviderSpec,
    environ: &BTreeMap<String, String>,
    stored: &StoredKeys,
) -> Result<String, ProviderFailure> {
    let Some(name) = spec.key_env else {
        return Err(ProviderFailure::configuration(format!(
            "provider '{}' does not use an API key",
            spec.id
        )));
    };
    if let Some(value) = stored.get(spec.id) {
        if !value.code_points().is_empty() {
            return match value.to_utf8() {
                Ok(text) => {
                    if text.chars().count() > MAX_KEY_LENGTH {
                        Err(ProviderFailure::configuration(format!(
                            "{name} is longer than the bounded length"
                        )))
                    } else {
                        Ok(text)
                    }
                }
                Err(_) => Err(ProviderFailure::Internal(
                    "the provider credential cannot be encoded as a header".to_owned(),
                )),
            };
        }
    }
    if let Some(value) = environ.get(name) {
        let stripped = pytext::trim(value);
        if !stripped.is_empty() {
            if stripped.chars().count() > MAX_KEY_LENGTH {
                return Err(ProviderFailure::configuration(format!(
                    "{name} is longer than the bounded length"
                )));
            }
            return Ok(stripped.to_owned());
        }
    }
    Err(ProviderFailure::missing_credential(format!(
        "provider '{}' is not configured (set the documented env key)",
        spec.id
    )))
}

/// Validate one provider option value.
///
/// A `null`/empty value clears the option (`Ok(None)`). The returned value is
/// the normalised form that is stored and used.
///
/// # Errors
///
/// Returns a message naming the option, never the submitted URL or key.
pub fn validate_option_value(
    spec: &ProviderSpec,
    option: &OptionSpec,
    raw: &str,
) -> Result<Option<String>, String> {
    let text = pytext::trim(raw);
    if text.is_empty() {
        return Ok(None);
    }
    if text.chars().count() > option.max_length {
        return Err(format!(
            "the '{}' option of provider '{}' is longer than the bounded length",
            option.name, spec.id
        ));
    }
    if let Some(pattern) = option.pattern {
        if !matches_pattern(text, pattern) {
            return Err(format!(
                "the '{}' option of provider '{}' is not valid",
                option.name, spec.id
            ));
        }
    }
    if option.name == "base_url" {
        return validate_loopback_base_url(text)
            .map(Some)
            .map_err(|message| {
                format!("the 'base_url' option of provider '{}': {message}", spec.id)
            });
    }
    Ok(Some(text.to_owned()))
}

/// Validate and normalise a local provider's base URL.
///
/// The request must stay on this machine: only `http(s)` and a loopback host
/// are accepted, with no credentials, query or fragment. A trailing `/v1` is
/// removed because the caller appends the provider's own path.
fn validate_loopback_base_url(raw: &str) -> Result<String, String> {
    if raw.chars().count() > super::registry::MAX_BASE_URL_LENGTH {
        return Err("the base URL is longer than the bounded length".to_owned());
    }
    let parsed =
        reqwest::Url::parse(raw).map_err(|_| "the base URL is not a valid URL".to_owned())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("the base URL must use http or https".to_owned());
    }
    if !is_loopback_host(parsed.host_str()) {
        return Err("the base URL must name a loopback address".to_owned());
    }
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err("the base URL must not carry credentials, a query or a fragment".to_owned());
    }
    let mut base = raw.trim_end_matches('/').to_owned();
    if base.ends_with("/v1") {
        base.truncate(base.len() - 3);
        base = base.trim_end_matches('/').to_owned();
    }
    Ok(base)
}

fn is_loopback_host(host: Option<&str>) -> bool {
    match host {
        Some("localhost") => true,
        Some(host) => host
            .trim_start_matches('[')
            .trim_end_matches(']')
            .parse::<std::net::IpAddr>()
            .is_ok_and(|address| address.is_loopback()),
        None => false,
    }
}

/// Resolve every option of a provider: stored value, then its environment
/// variable, then the documented default.
///
/// # Errors
///
/// Returns `provider_not_configured` when a required option has no value and
/// `invalid_option` when a resolved value fails its validation.
pub fn resolved_options(
    spec: &ProviderSpec,
    environ: &BTreeMap<String, String>,
    stored: &StoredOptions,
) -> Result<BTreeMap<&'static str, String>, ProviderFailure> {
    let mut resolved = BTreeMap::new();
    for option in spec.options {
        let candidate = stored
            .get(spec.id)
            .and_then(|values| values.get(option.name))
            .map(String::as_str)
            .or_else(|| {
                option
                    .env
                    .and_then(|name| environ.get(name))
                    .map(|value| pytext::trim(value))
                    .filter(|value| !value.is_empty())
            })
            .or(option.default);
        match candidate {
            Some(raw) => match validate_option_value(spec, option, raw) {
                Ok(Some(value)) => {
                    resolved.insert(option.name, value);
                }
                Ok(None) => {}
                Err(message) => {
                    return Err(ProviderFailure::Configuration {
                        code: "invalid_option",
                        message,
                    });
                }
            },
            None if option.required => {
                return Err(ProviderFailure::configuration(format!(
                    "provider '{}' requires the '{}' option",
                    spec.id, option.name
                )));
            }
            None => {}
        }
    }
    Ok(resolved)
}

/// The effective value of one option for the provider rows.
#[must_use]
pub fn option_display_value(
    spec: &ProviderSpec,
    option: &OptionSpec,
    environ: &BTreeMap<String, String>,
    stored: &StoredOptions,
) -> Option<String> {
    stored
        .get(spec.id)
        .and_then(|values| values.get(option.name))
        .cloned()
        .or_else(|| {
            option
                .env
                .and_then(|name| environ.get(name))
                .map(|value| pytext::trim(value).to_owned())
                .filter(|value| !value.is_empty())
        })
        .or_else(|| option.default.map(str::to_owned))
}

/// Build the chat endpoint of one provider from its validated options.
///
/// # Errors
///
/// Returns a configuration failure when a template placeholder has no value
/// or the resulting URL is not on the provider's allowlist.
pub fn endpoint_url(
    spec: &ProviderSpec,
    model: &str,
    options: &BTreeMap<&'static str, String>,
) -> Result<String, ProviderFailure> {
    let url = render_template(spec, spec.endpoint, model, options)?;
    check_url(spec, &url, options)?;
    Ok(url)
}

/// Build the model-catalog URL of one provider.
///
/// # Errors
///
/// Returns a configuration failure when the URL cannot be built or is not on
/// the provider's allowlist. A static catalog returns `None`.
pub fn models_url(
    spec: &ProviderSpec,
    options: &BTreeMap<&'static str, String>,
) -> Result<Option<String>, ProviderFailure> {
    let ModelsSource::Url(template) = spec.models else {
        return Ok(None);
    };
    let url = render_template(spec, template, "", options)?;
    check_url(spec, &url, options)?;
    Ok(Some(url))
}

fn render_template(
    spec: &ProviderSpec,
    template: &str,
    model: &str,
    options: &BTreeMap<&'static str, String>,
) -> Result<String, ProviderFailure> {
    let mut url = template.replace("{model}", &encode_path_segment(model));
    if let Some(region) = template
        .contains("{region}")
        .then(|| options.get("region"))
        .flatten()
    {
        url = url.replace("{region}", &encode_path_segment(region));
    }
    if let Some(resource) = template
        .contains("{resource}")
        .then(|| options.get("resource"))
        .flatten()
    {
        url = url.replace("{resource}", &encode_path_segment(resource));
    }
    if let Some(base) = template
        .contains("{base}")
        .then(|| options.get("base_url"))
        .flatten()
    {
        url = url.replace("{base}", base.trim_end_matches('/'));
    }
    if url.contains('{') {
        return Err(ProviderFailure::configuration(format!(
            "provider '{}' is missing a value for its endpoint template",
            spec.id
        )));
    }
    Ok(url)
}

/// Refuse a final URL that leaves the provider's documented host.
fn check_url(
    spec: &ProviderSpec,
    url: &str,
    options: &BTreeMap<&'static str, String>,
) -> Result<(), ProviderFailure> {
    let invalid = |message: &str| ProviderFailure::Configuration {
        code: "invalid_endpoint",
        message: message.to_owned(),
    };
    let parsed = reqwest::Url::parse(url)
        .map_err(|_| invalid("the provider endpoint is not a valid URL"))?;
    match spec.kind {
        ProviderKind::Local => {
            if parsed.scheme() != "http" && parsed.scheme() != "https" {
                return Err(invalid("a local provider must use http or https"));
            }
        }
        _ => {
            if parsed.scheme() != "https" {
                return Err(invalid("a remote provider must use https"));
            }
        }
    }
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(invalid(
            "the provider endpoint must not carry credentials, a query or a fragment",
        ));
    }
    let host = parsed.host_str().unwrap_or("");
    let expected_host = match spec.id {
        "bedrock" => {
            let region = options.get("region").map(String::as_str).unwrap_or("");
            if !matches_pattern(region, super::registry::REGION_PATTERN) {
                return Err(invalid("the Bedrock region is not valid"));
            }
            format!("bedrock-runtime.{region}.amazonaws.com")
        }
        "azure_openai" => {
            let resource = options.get("resource").map(String::as_str).unwrap_or("");
            if !matches_pattern(resource, super::registry::AZURE_RESOURCE_PATTERN) {
                return Err(invalid("the Azure resource name is not valid"));
            }
            format!("{resource}.openai.azure.com")
        }
        _ if spec.kind == ProviderKind::Local => {
            if !is_loopback_host(Some(host)) {
                return Err(invalid("a local provider must use a loopback address"));
            }
            String::new()
        }
        _ => reqwest::Url::parse(spec.endpoint)
            .ok()
            .and_then(|url| url.host_str().map(str::to_owned))
            .unwrap_or_default(),
    };
    if spec.kind != ProviderKind::Local && host != expected_host {
        return Err(invalid(
            "the provider endpoint is not on its documented host",
        ));
    }
    if spec.kind != ProviderKind::Local {
        if let Some(port) = parsed.port() {
            if port != 443 {
                return Err(invalid(
                    "the provider endpoint must use its documented port",
                ));
            }
        }
    }
    Ok(())
}

const USER_REQUEST_SPLIT_MARKER: &str = "\n\nUser request:\n";

/// Split a composed Studio prompt into `(stable_prefix, dynamic_suffix)` at the
/// last `\n\nUser request:\n` boundary when the prefix is non-empty.
#[must_use]
pub fn split_prefix_stable_prompt(prompt: &str) -> Option<(&str, &str)> {
    let index = prompt.rfind(USER_REQUEST_SPLIT_MARKER)?;
    if index == 0 {
        return None;
    }
    let prefix = &prompt[..index];
    let suffix = &prompt[index + 2..];
    Some((prefix, suffix))
}

/// Build the plain OpenAI-compatible chat request body.
#[must_use]
pub fn request_body(model: &str, prompt: &str) -> Vec<u8> {
    let body = format!(
        "{{\"model\": {}, \"messages\": [{{\"role\": \"user\", \"content\": {}}}], \"temperature\": 0.2, \"stream\": false}}",
        quote_ascii(model),
        quote_ascii(prompt)
    );
    body.into_bytes()
}

fn request_body_with_reasoning(
    spec: &ProviderSpec,
    model: &str,
    prompt: &str,
    reasoning: Reasoning,
) -> Vec<u8> {
    let mut body = request_body(model, prompt);
    if reasoning == Reasoning::Default {
        return body;
    }
    body.pop();
    let disabled = reasoning == Reasoning::Off
        && (spec.id == "deepseek"
            || spec.id == "opencode_go"
            || model.to_ascii_lowercase().contains("deepseek"));
    body.extend_from_slice(if disabled {
        br#", "thinking": {"type": "disabled"}}"#
    } else {
        match reasoning {
            Reasoning::Medium => br#", "reasoning_effort": "medium"}"#,
            Reasoning::High => br#", "reasoning_effort": "high"}"#,
            _ => br#", "reasoning_effort": "low"}"#,
        }
    });
    body
}

/// Build an OpenAI-compatible chat request body that places the static system/schema
/// prefix in a leading `system` message and the dynamic suffix in the `user` message
/// when [`split_prefix_stable_prompt`] finds a boundary. When `cache_control` is `true`,
/// the `system` content block carries `"cache_control": {"type": "ephemeral"}`.
#[must_use]
pub fn request_body_prefix_stable(model: &str, prompt: &str, cache_control: bool) -> Vec<u8> {
    let Some((prefix, suffix)) = split_prefix_stable_prompt(prompt) else {
        return request_body(model, prompt);
    };
    let system_content = if cache_control {
        format!(
            "[{{\"type\": \"text\", \"text\": {}, \"cache_control\": {{\"type\": \"ephemeral\"}}}}]",
            quote_ascii(prefix)
        )
    } else {
        quote_ascii(prefix)
    };
    let body = format!(
        "{{\"model\": {}, \"messages\": [{{\"role\": \"system\", \"content\": {}}}, {{\"role\": \"user\", \"content\": {}}}], \"temperature\": 0.2, \"stream\": false}}",
        quote_ascii(model),
        system_content,
        quote_ascii(suffix)
    );
    body.into_bytes()
}

fn anthropic_body(model: &str, prompt: &str) -> Vec<u8> {
    let system = split_prefix_stable_prompt(prompt)
        .map(|(prefix, _)| format!(", \"system\": {}", quote_ascii(prefix)))
        .unwrap_or_default();
    let user = split_prefix_stable_prompt(prompt)
        .map(|(_, suffix)| suffix)
        .unwrap_or(prompt);
    format!(
        "{{\"model\": {}, \"max_tokens\": {ANTHROPIC_MAX_TOKENS}{system}, \"messages\": [{{\"role\": \"user\", \"content\": {}}}]}}",
        quote_ascii(model),
        quote_ascii(user)
    )
    .into_bytes()
}

fn gemini_body(prompt: &str) -> Vec<u8> {
    format!(
        "{{\"contents\": [{{\"role\": \"user\", \"parts\": [{{\"text\": {}}}]}}]}}",
        quote_ascii(prompt)
    )
    .into_bytes()
}

fn bedrock_body(prompt: &str) -> Vec<u8> {
    format!(
        "{{\"messages\": [{{\"role\": \"user\", \"content\": [{{\"text\": {}}}]}}], \"inferenceConfig\": {{\"maxTokens\": {BEDROCK_MAX_TOKENS}}}}}",
        quote_ascii(prompt)
    )
    .into_bytes()
}

fn base_headers(spec: &ProviderSpec) -> Vec<(String, String)> {
    let mut headers = vec![
        ("Content-Type".to_owned(), "application/json".to_owned()),
        ("Accept".to_owned(), "application/json".to_owned()),
        ("User-Agent".to_owned(), opencode_user_agent()),
    ];
    if spec.id == "openrouter" {
        headers.push(("HTTP-Referer".to_owned(), REFERER.to_owned()));
        headers.push(("X-Title".to_owned(), "dawn-cad-studio".to_owned()));
    }
    headers
}

/// The authorization headers of one protocol.
fn auth_headers(
    spec: &ProviderSpec,
    key: Option<&str>,
) -> Result<Vec<(String, String)>, ProviderFailure> {
    let mut headers = base_headers(spec);
    let key = match (spec.kind, key) {
        (ProviderKind::ApiKey, Some(key)) => key,
        (ProviderKind::ApiKey, None) => {
            return Err(ProviderFailure::missing_credential(format!(
                "provider '{}' is not configured",
                spec.id
            )));
        }
        _ => {
            return Ok(headers);
        }
    };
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
    Ok(headers)
}

/// The session id an OpenCode request carries.
///
/// The caller passes the turn's conversation id; a turn without one uses one
/// random id per Studio process, so routing and prompt caching stay stable
/// for the process lifetime.
#[must_use]
pub fn session_id_for(conversation_id: Option<&str>) -> String {
    let Some(conversation_id) = conversation_id.filter(|value| {
        !value.is_empty()
            && value.chars().count() <= 128
            && !value.chars().any(|character| character.is_control())
    }) else {
        return fallback_session_id().to_owned();
    };
    conversation_id.to_owned()
}

fn fallback_session_id() -> &'static str {
    FALLBACK_SESSION_ID.get_or_init(|| {
        let mut bytes = [0_u8; 16];
        if getrandom::fill(&mut bytes).is_err() {
            let seed = format!(
                "{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_or(0, |value| value.as_nanos())
            );
            return format!("{:016x}", fnv1a(&seed));
        }
        let mut id = String::with_capacity(32);
        for byte in bytes {
            id.push_str(&format!("{byte:02x}"));
        }
        id
    })
}

fn fnv1a(value: &str) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for byte in value.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// Send a chat request with the provider's default reasoning.
///
/// # Errors
/// Returns the provider failure when the request fails.
#[allow(clippy::too_many_arguments)]
pub async fn chat(
    spec: &'static ProviderSpec,
    model: Option<&str>,
    prompt: &str,
    allow_remote: bool,
    environ: &BTreeMap<String, String>,
    stored: &StoredKeys,
    stored_options: &StoredOptions,
    transport: &dyn HttpTransport,
    timeout: Duration,
    conversation_id: Option<&str>,
) -> Result<ChatOutcome, ProviderFailure> {
    chat_with_reasoning(
        spec,
        model,
        prompt,
        allow_remote,
        environ,
        stored,
        stored_options,
        transport,
        timeout,
        conversation_id,
        Reasoning::Default,
    )
    .await
}

/// Send one bounded chat request to the provider described by `spec`.
///
/// `timeout` is the caller's whole-request budget. The design path passes
/// [`STUDIO_DESIGN_REQUEST_TIMEOUT_SECONDS`]; a plain chat passes
/// [`STUDIO_REQUEST_TIMEOUT_SECONDS`]. It is never taken from the request
/// body, so a client cannot extend it.
///
/// # Errors
///
/// Returns the typed provider failure the Studio route maps to a sanitized
/// status. No endpoint or credential appears in a failure message.
#[allow(clippy::too_many_arguments)]
pub async fn chat_with_reasoning(
    spec: &'static ProviderSpec,
    model: Option<&str>,
    prompt: &str,
    allow_remote: bool,
    environ: &BTreeMap<String, String>,
    stored: &StoredKeys,
    stored_options: &StoredOptions,
    transport: &dyn HttpTransport,
    timeout: Duration,
    conversation_id: Option<&str>,
    reasoning: Reasoning,
) -> Result<ChatOutcome, ProviderFailure> {
    chat_with_limits(
        spec,
        model,
        prompt,
        allow_remote,
        environ,
        stored,
        stored_options,
        transport,
        timeout,
        conversation_id,
        reasoning,
        None,
    )
    .await
}

/// Send a chat request with an optional output token limit.
///
/// # Errors
/// Returns the provider failure when the request fails.
#[allow(clippy::too_many_arguments)]
pub async fn chat_with_limits(
    spec: &'static ProviderSpec,
    model: Option<&str>,
    prompt: &str,
    allow_remote: bool,
    environ: &BTreeMap<String, String>,
    stored: &StoredKeys,
    stored_options: &StoredOptions,
    transport: &dyn HttpTransport,
    timeout: Duration,
    conversation_id: Option<&str>,
    reasoning: Reasoning,
    max_tokens: Option<u32>,
) -> Result<ChatOutcome, ProviderFailure> {
    if spec.protocol == Protocol::Builtin {
        return Err(ProviderFailure::Internal(
            "the built-in provider has no remote protocol".to_owned(),
        ));
    }
    let model = model
        .map(pytext::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            ProviderFailure::configuration(match spec.id {
                "openai" => "openai provider requires a model id (e.g. 'gpt-4o-mini')".to_owned(),
                id => format!("{id} provider requires a model id"),
            })
        })?;
    if spec.kind != ProviderKind::Local && !allow_remote {
        return Err(ProviderFailure::configuration(
            "remote calls require explicit allow_remote=true",
        ));
    }
    let key = match spec.kind {
        ProviderKind::ApiKey => Some(credential(spec, environ, stored)?),
        _ => None,
    };
    let options = resolved_options(spec, environ, stored_options)?;
    let url = endpoint_url(spec, model, &options)?;
    let mut headers = auth_headers(spec, key.as_deref())?;
    if is_opencode(spec) {
        headers.push((
            "x-opencode-session".to_owned(),
            session_id_for(conversation_id),
        ));
    }
    let body = match spec.protocol {
        Protocol::OpenAiChat => request_body_with_reasoning(spec, model, prompt, reasoning),
        Protocol::AnthropicMessages => anthropic_body(model, prompt),
        Protocol::Gemini => gemini_body(prompt),
        Protocol::BedrockConverse => bedrock_body(prompt),
        Protocol::Builtin => unreachable!("checked above"),
    };
    let body = apply_output_cap(body, spec.protocol, max_tokens);
    let request = RemoteRequest {
        url,
        headers,
        body,
        timeout,
        stream: spec.protocol == Protocol::OpenAiChat,
    };
    let response = match transport.post(request).await {
        Ok(response) => response,
        Err(TransportError::Timeout) => {
            return Err(ProviderFailure::Timeout(
                "the provider request exceeded its bounded timeout".to_owned(),
            ));
        }
        Err(TransportError::Network(class)) => {
            return Err(ProviderFailure::Network(format!(
                "the provider network call failed: {class}"
            )));
        }
        Err(TransportError::TooLarge(message)) | Err(TransportError::Internal(message)) => {
            return Err(ProviderFailure::Internal(message));
        }
    };
    checked_response(&response)?;
    let (text, observed_model, reasoning, thinking_signature, usage) = match spec.protocol {
        Protocol::OpenAiChat => {
            read_openai_response_with_cap(&response.body, max_tokens.is_some())?
        }
        Protocol::AnthropicMessages => {
            read_anthropic_response_with_cap(&response.body, max_tokens.is_some())?
        }
        Protocol::Gemini => read_gemini_response(&response.body)?,
        Protocol::BedrockConverse => read_bedrock_response(&response.body)?,
        Protocol::Builtin => unreachable!("checked above"),
    };
    Ok(ChatOutcome::new(
        text,
        observed_model.unwrap_or_else(|| model.to_owned()),
        false,
    )
    .with_reasoning(reasoning, thinking_signature)
    .with_usage(usage))
}

fn apply_output_cap(body: Vec<u8>, protocol: Protocol, max_tokens: Option<u32>) -> Vec<u8> {
    let Some(max_tokens) = max_tokens else {
        return body;
    };
    // Every body is built as a JSON object here; one that is not is sent
    // unchanged rather than failing the call.
    let Ok(Value::Object(mut value)) = serde_json::from_slice::<Value>(&body) else {
        return body;
    };
    // Merge into a nested config object, keeping what is already there
    // (Gemini's thinkingConfig lives beside maxOutputTokens).
    let mut nested = |section: &str, key: &str| {
        let entry = value
            .entry(section.to_owned())
            .or_insert_with(|| Value::Object(serde_json::Map::new()));
        if let Value::Object(map) = entry {
            map.insert(key.to_owned(), max_tokens.into());
        }
    };
    match protocol {
        Protocol::OpenAiChat | Protocol::AnthropicMessages => {
            value.insert("max_tokens".to_owned(), max_tokens.into());
        }
        Protocol::Gemini => nested("generationConfig", "maxOutputTokens"),
        Protocol::BedrockConverse => nested("inferenceConfig", "maxTokens"),
        Protocol::Builtin => {}
    }
    serde_json::to_vec(&Value::Object(value)).unwrap_or(body)
}

/// The shared status and bound checks of every protocol.
fn checked_response(response: &RemoteResponse) -> Result<(), ProviderFailure> {
    if (300..400).contains(&response.status) {
        return Err(ProviderFailure::Network(
            "redirects to a different origin are refused".to_owned(),
        ));
    }
    if !(200..300).contains(&response.status) {
        if response.status == 429 || body_mentions_usage_limit(&response.body) {
            return Err(ProviderFailure::Configuration {
                code: "provider_rate_limited",
                message: "usage limit reached".to_owned(),
            });
        }
        if matches!(response.status, 401 | 403) {
            return Err(ProviderFailure::Configuration {
                code: "provider_auth_failed",
                message: format!(
                    "the provider rejected the API key (HTTP {})",
                    response.status
                ),
            });
        }
        if response.status == 404 {
            return Err(ProviderFailure::Configuration {
                code: "provider_model_not_found",
                message: "the provider does not offer this model at this endpoint (HTTP 404)"
                    .to_owned(),
            });
        }
        return Err(ProviderFailure::Protocol(format!(
            "the provider returned HTTP {}: {}",
            response.status,
            response.reason.as_deref().unwrap_or_default()
        )));
    }
    if response
        .content_length
        .is_some_and(|value| value > MAX_HTTP_RESPONSE_BYTES as u64)
    {
        return Err(ProviderFailure::Internal(
            "the provider response is larger than the bounded size".to_owned(),
        ));
    }
    if response.body.len() > MAX_HTTP_RESPONSE_BYTES {
        return Err(ProviderFailure::Internal(
            "the provider response exceeded the bounded size during read".to_owned(),
        ));
    }
    Ok(())
}

/// Whether an error body names a usage, free or rate limit.
///
/// Only the wording is inspected; the body text itself is never copied into
/// an error message or a log.
fn body_mentions_usage_limit(body: &[u8]) -> bool {
    let text = String::from_utf8_lossy(body).to_ascii_lowercase();
    [
        "usage limit",
        "usage_limit",
        "free-limit",
        "free limit",
        "free usage",
        "rate limit",
        "rate_limit",
        "rate-limit",
        "quota",
        "too many requests",
    ]
    .iter()
    .any(|needle| text.contains(needle))
}

type ParsedChatResponse = (
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    ChatUsage,
);

/// Decode a provider body into one JSON object with the accepted code-point
/// and integer rules.
fn read_json_object(data: &[u8]) -> Result<serde_json::Map<String, Value>, ProviderFailure> {
    // CPython `json.loads(bytes)` detects UTF-8 BOM, UTF-16 and UTF-32; the
    // source provider parser inherits that accepted domain. A decode failure
    // propagates as `UnicodeDecodeError` in Python and becomes the route's
    // sanitized 500, not a protocol 502.
    let text = match decode_json_bytes(data) {
        Ok(text) => text,
        Err(JsonInputError::Encoding | JsonInputError::Surrogate(_)) => {
            return Err(ProviderFailure::Internal(
                "the provider response was not valid UTF-8".to_owned(),
            ));
        }
        Err(JsonInputError::Syntax(_)) => {
            return Err(ProviderFailure::Protocol(
                "the provider response was not valid JSON".to_owned(),
            ));
        }
    };
    let substituted = crate::json_input::substitute_lone_surrogates(&text);
    let parse_source = substituted.as_deref().unwrap_or(&text);
    let normalised = crate::json_input::normalise_json_bytes(parse_source).map_err(|_| {
        ProviderFailure::Protocol("the provider response was not valid JSON".to_owned())
    })?;
    let payload: Value = serde_json::from_slice(&normalised).map_err(|_| {
        ProviderFailure::Protocol("the provider response was not valid JSON".to_owned())
    })?;
    if has_overwide_integer(&payload) {
        // CPython raises a plain `ValueError` for its integer digit limit,
        // which the source route does not map and therefore returns as 500.
        return Err(ProviderFailure::Internal(
            "the provider response exceeded the integer digit limit".to_owned(),
        ));
    }
    let Value::Object(object) = payload else {
        return Err(ProviderFailure::Protocol(
            "the provider response was not a JSON object".to_owned(),
        ));
    };
    Ok(object)
}

/// The model name a reply reports, when it is usable.
fn observed_model(
    object: &serde_json::Map<String, Value>,
) -> Result<Option<String>, ProviderFailure> {
    let value = match object.get("model") {
        Some(Value::String(value)) if !value.is_empty() => Some(value.clone()),
        _ => None,
    };
    if value
        .as_deref()
        .is_some_and(|model| model.contains(crate::json_input::LONE_SURROGATE_SENTINEL))
    {
        return Err(ProviderFailure::Internal(
            "the provider response contained a lone surrogate".to_owned(),
        ));
    }
    Ok(value)
}

/// Reject a lone surrogate in displayed text, exactly like Pydantic's
/// `ChatResponse.text`.
fn check_text(text: &str) -> Result<(), ProviderFailure> {
    if text
        .chars()
        .take(MAX_RESPONSE_TEXT_LENGTH)
        .any(|character| character == crate::json_input::LONE_SURROGATE_SENTINEL)
    {
        return Err(ProviderFailure::Internal(
            "the provider response contained a lone surrogate".to_owned(),
        ));
    }
    Ok(())
}

fn empty_content() -> ProviderFailure {
    ProviderFailure::Protocol("the provider choice had no readable message content".to_owned())
}

/// Parse one OpenAI-compatible chat reply.
#[cfg(test)]
fn read_openai_response(data: &[u8]) -> Result<ParsedChatResponse, ProviderFailure> {
    read_openai_response_with_cap(data, true)
}

fn read_openai_response_with_cap(
    data: &[u8],
    capped: bool,
) -> Result<ParsedChatResponse, ProviderFailure> {
    let object = read_json_object(data)?;
    let Some(Value::Array(choices)) = object.get("choices") else {
        return Err(ProviderFailure::Protocol(
            "the provider response did not declare any choices".to_owned(),
        ));
    };
    let Some(first) = choices.first() else {
        return Err(ProviderFailure::Protocol(
            "the provider response did not declare any choices".to_owned(),
        ));
    };
    let Value::Object(first) = first else {
        return Err(ProviderFailure::Protocol(
            "the provider response had a malformed choice".to_owned(),
        ));
    };
    let mut content = String::new();
    let mut reasoning: Option<String> = None;
    let mut thinking_signature: Option<String> = None;
    if let Some(Value::Object(message)) = first.get("message") {
        match message.get("content") {
            Some(Value::String(value)) => content = value.clone(),
            Some(Value::Array(blocks)) => {
                for block in blocks {
                    match block {
                        Value::String(text) => content.push_str(text),
                        Value::Object(block) => {
                            let block_type = block.get("type").and_then(Value::as_str);
                            match block_type {
                                Some("text") => {
                                    if let Some(Value::String(text)) = block.get("text") {
                                        content.push_str(text);
                                    }
                                }
                                Some("thinking") | Some("reasoning") => {
                                    if let Some(text) = block
                                        .get("thinking")
                                        .and_then(Value::as_str)
                                        .or_else(|| block.get("reasoning").and_then(Value::as_str))
                                        .or_else(|| block.get("text").and_then(Value::as_str))
                                    {
                                        if !text.is_empty() {
                                            match &mut reasoning {
                                                Some(existing) => existing.push_str(text),
                                                None => reasoning = Some(text.to_owned()),
                                            }
                                        }
                                    }
                                    if thinking_signature.is_none() {
                                        thinking_signature = block
                                            .get("signature")
                                            .and_then(Value::as_str)
                                            .or_else(|| {
                                                block
                                                    .get("thinking_signature")
                                                    .and_then(Value::as_str)
                                            })
                                            .filter(|signature| !signature.is_empty())
                                            .map(str::to_owned);
                                    }
                                }
                                _ => {}
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
        if reasoning.is_none() {
            reasoning =
                ["reasoning_content", "reasoning"]
                    .iter()
                    .find_map(|key| match message.get(*key) {
                        Some(Value::String(value)) if !value.is_empty() => Some(value.clone()),
                        _ => None,
                    });
        }
        if thinking_signature.is_none() {
            thinking_signature = ["thinking_signature", "signature"].iter().find_map(|key| {
                match message.get(*key) {
                    Some(Value::String(value)) if !value.is_empty() => Some(value.clone()),
                    _ => None,
                }
            });
        }
    }
    if capped && first.get("finish_reason").and_then(Value::as_str) == Some("length") {
        content = "The part reply was cut off by the output limit.".to_owned();
    }
    if content.is_empty() {
        return Err(empty_content());
    }
    check_text(&content)?;
    let observed_model = observed_model(&object)?;
    // The OpenAI-compatible usage block is advisory: a missing, malformed or
    // non-finite block means "not reported", never a failed turn.
    let usage = match object.get("usage").and_then(Value::as_object) {
        Some(usage) => ChatUsage {
            input_tokens: usage::count(usage.get("prompt_tokens")),
            output_tokens: usage::count(usage.get("completion_tokens")),
            reasoning_tokens: usage::count(
                usage
                    .get("completion_tokens_details")
                    .and_then(|v| v.get("reasoning_tokens")),
            ),
        },
        None => ChatUsage::NONE,
    };
    Ok((
        content,
        observed_model,
        reasoning,
        thinking_signature,
        usage,
    ))
}

/// Parse one Anthropic Messages reply.
fn read_anthropic_response_with_cap(
    data: &[u8],
    capped: bool,
) -> Result<ParsedChatResponse, ProviderFailure> {
    let object = read_json_object(data)?;
    let Some(Value::Array(blocks)) = object.get("content") else {
        return Err(ProviderFailure::Protocol(
            "the provider response did not declare any content".to_owned(),
        ));
    };
    let mut content = String::new();
    let mut reasoning: Option<String> = None;
    let mut thinking_signature: Option<String> = None;
    for block in blocks {
        let Value::Object(block) = block else {
            continue;
        };
        match block.get("type").and_then(Value::as_str) {
            Some("text") => {
                if let Some(Value::String(text)) = block.get("text") {
                    content.push_str(text);
                }
            }
            Some("thinking") | Some("reasoning") => {
                if let Some(Value::String(text)) = block
                    .get("thinking")
                    .or_else(|| block.get("text"))
                    .or_else(|| block.get("reasoning"))
                {
                    if !text.is_empty() {
                        match &mut reasoning {
                            Some(existing) => existing.push_str(text),
                            None => reasoning = Some(text.clone()),
                        }
                    }
                }
                if thinking_signature.is_none() {
                    thinking_signature = block
                        .get("signature")
                        .and_then(Value::as_str)
                        .filter(|signature| !signature.is_empty())
                        .map(str::to_owned);
                }
            }
            _ => {}
        }
    }
    if capped && object.get("stop_reason").and_then(Value::as_str) == Some("max_tokens") {
        content = "The part reply was cut off by the output limit.".to_owned();
    }
    if content.is_empty() {
        return Err(empty_content());
    }
    check_text(&content)?;
    let observed_model = observed_model(&object)?;
    let usage = match object.get("usage").and_then(Value::as_object) {
        Some(usage) => ChatUsage {
            input_tokens: usage::count(usage.get("input_tokens")),
            output_tokens: usage::count(usage.get("output_tokens")),
            reasoning_tokens: None,
        },
        None => ChatUsage::NONE,
    };
    Ok((
        content,
        observed_model,
        reasoning,
        thinking_signature,
        usage,
    ))
}

/// Parse one Gemini `generateContent` reply.
fn read_gemini_response(data: &[u8]) -> Result<ParsedChatResponse, ProviderFailure> {
    let object = read_json_object(data)?;
    let Some(Value::Array(candidates)) = object.get("candidates") else {
        return Err(ProviderFailure::Protocol(
            "the provider response did not declare any candidates".to_owned(),
        ));
    };
    let Some(Value::Object(first)) = candidates.first() else {
        return Err(ProviderFailure::Protocol(
            "the provider response did not declare any candidates".to_owned(),
        ));
    };
    let mut content = String::new();
    if let Some(Value::Array(parts)) = first
        .get("content")
        .and_then(Value::as_object)
        .and_then(|content| content.get("parts"))
    {
        for part in parts {
            let Value::Object(part) = part else {
                continue;
            };
            if let Some(Value::String(text)) = part.get("text") {
                content.push_str(text);
            }
        }
    }
    if content.is_empty() {
        return Err(empty_content());
    }
    check_text(&content)?;
    let observed_model = match object.get("modelVersion") {
        Some(Value::String(value)) if !value.is_empty() => Some(value.clone()),
        _ => observed_model(&object)?,
    };
    let usage = match object.get("usageMetadata").and_then(Value::as_object) {
        Some(usage) => ChatUsage {
            input_tokens: usage::count(usage.get("promptTokenCount")),
            output_tokens: usage::count(usage.get("candidatesTokenCount")),
            reasoning_tokens: None,
        },
        None => ChatUsage::NONE,
    };
    Ok((content, observed_model, None, None, usage))
}

/// Parse one Bedrock Converse reply.
fn read_bedrock_response(data: &[u8]) -> Result<ParsedChatResponse, ProviderFailure> {
    let object = read_json_object(data)?;
    let Some(Value::Array(blocks)) = object
        .get("output")
        .and_then(Value::as_object)
        .and_then(|output| output.get("message"))
        .and_then(Value::as_object)
        .and_then(|message| message.get("content"))
    else {
        return Err(ProviderFailure::Protocol(
            "the provider response did not declare any content".to_owned(),
        ));
    };
    let mut content = String::new();
    for block in blocks {
        if let Some(Value::String(text)) = block.as_object().and_then(|block| block.get("text")) {
            content.push_str(text);
        }
    }
    if content.is_empty() {
        return Err(empty_content());
    }
    check_text(&content)?;
    let observed_model = observed_model(&object)?;
    let usage = match object.get("usage").and_then(Value::as_object) {
        Some(usage) => ChatUsage {
            input_tokens: usage::count(usage.get("inputTokens")),
            output_tokens: usage::count(usage.get("outputTokens")),
            reasoning_tokens: None,
        },
        None => ChatUsage::NONE,
    };
    Ok((content, observed_model, None, None, usage))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct FakeTransport {
        response: Mutex<Option<Result<RemoteResponse, TransportError>>>,
        last: Mutex<Option<RemoteRequest>>,
    }

    impl FakeTransport {
        fn new(response: Result<RemoteResponse, TransportError>) -> Self {
            Self {
                response: Mutex::new(Some(response)),
                last: Mutex::new(None),
            }
        }
    }

    impl HttpTransport for FakeTransport {
        fn post<'a>(
            &'a self,
            request: RemoteRequest,
        ) -> Pin<Box<dyn Future<Output = Result<RemoteResponse, TransportError>> + Send + 'a>>
        {
            *self.last.lock().unwrap() = Some(request);
            let response = self
                .response
                .lock()
                .unwrap()
                .take()
                .unwrap_or(Err(TransportError::Network("unused".to_owned())));
            Box::pin(async move { response })
        }
    }

    fn environment() -> BTreeMap<String, String> {
        let mut map = BTreeMap::new();
        map.insert("OPENAI_API_KEY".to_owned(), "sk-test".to_owned());
        map.insert("ANTHROPIC_API_KEY".to_owned(), "sk-ant-test".to_owned());
        map.insert("GEMINI_API_KEY".to_owned(), "gemini-test".to_owned());
        map
    }

    fn ok(body: &[u8]) -> Result<RemoteResponse, TransportError> {
        Ok(RemoteResponse {
            status: 200,
            reason: Some("OK".to_owned()),
            content_length: Some(body.len() as u64),
            body: body.to_vec(),
        })
    }

    fn spec(id: &str) -> &'static ProviderSpec {
        super::super::registry::spec(id).unwrap()
    }

    async fn run(
        id: &str,
        model: Option<&str>,
        prompt: &str,
        transport: &FakeTransport,
        options: &StoredOptions,
        conversation_id: Option<&str>,
    ) -> Result<ChatOutcome, ProviderFailure> {
        chat(
            spec(id),
            model,
            prompt,
            true,
            &environment(),
            &StoredKeys::new(),
            options,
            transport,
            Duration::from_secs(STUDIO_REQUEST_TIMEOUT_SECONDS),
            conversation_id,
        )
        .await
    }

    #[tokio::test]
    async fn openai_wire_request_matches_the_fixed_shape() {
        let transport = FakeTransport::new(ok(
            br#"{"model":"gpt-4o-mini","choices":[{"message":{"content":"hi"}}]}"#,
        ));
        let outcome = run(
            "openai",
            Some("gpt-4o-mini"),
            "hello",
            &transport,
            &StoredOptions::new(),
            None,
        )
        .await
        .unwrap();
        assert_eq!(outcome.text, "hi");
        assert_eq!(outcome.model, "gpt-4o-mini");
        let request = transport.last.lock().unwrap().clone().unwrap();
        assert_eq!(
            request.url,
            super::super::registry::spec("openai").unwrap().endpoint
        );
        assert_eq!(
            String::from_utf8(request.body).unwrap(),
            "{\"model\": \"gpt-4o-mini\", \"messages\": [{\"role\": \"user\", \"content\": \"hello\"}], \"temperature\": 0.2, \"stream\": false}"
        );
        assert_eq!(request.headers[2].1, opencode_user_agent());
        assert!(
            request
                .headers
                .iter()
                .any(|(name, value)| name == "Authorization" && value == "Bearer sk-test")
        );
    }

    #[tokio::test]
    async fn anthropic_wire_request_and_usage() {
        let transport = FakeTransport::new(ok(
            br#"{"model":"claude-sonnet-4-5","content":[{"type":"text","text":"hi "},{"type":"text","text":"there"},{"type":"thinking","thinking":"checked","signature":"sig"}],"usage":{"input_tokens":11,"output_tokens":7}}"#,
        ));
        let outcome = run(
            "anthropic",
            Some("claude-sonnet-4-5"),
            "SCHEMA\n\nUser request:\nhello",
            &transport,
            &StoredOptions::new(),
            None,
        )
        .await
        .unwrap();
        assert_eq!(outcome.text, "hi there");
        assert_eq!(outcome.reasoning.as_deref(), Some("checked"));
        assert_eq!(outcome.thinking_signature.as_deref(), Some("sig"));
        assert_eq!(outcome.usage.input_tokens, Some(11));
        assert_eq!(outcome.usage.output_tokens, Some(7));
        let request = transport.last.lock().unwrap().clone().unwrap();
        assert_eq!(request.url, "https://api.anthropic.com/v1/messages");
        assert!(
            request
                .headers
                .iter()
                .any(|(name, value)| name == "x-api-key" && value == "sk-ant-test")
        );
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
        assert_eq!(
            String::from_utf8(request.body).unwrap(),
            r#"{"model": "claude-sonnet-4-5", "max_tokens": 8192, "system": "SCHEMA", "messages": [{"role": "user", "content": "User request:\nhello"}]}"#
        );
    }

    #[tokio::test]
    async fn gemini_wire_request_encodes_the_model_and_usage() {
        let transport = FakeTransport::new(ok(
            br#"{"modelVersion":"gemini-2.5-flash","candidates":[{"content":{"parts":[{"text":"hi"},{"text":" there"}]}}],"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":2}}"#,
        ));
        let outcome = run(
            "google",
            Some("gemini-2.5-flash"),
            "hello",
            &transport,
            &StoredOptions::new(),
            None,
        )
        .await
        .unwrap();
        assert_eq!(outcome.text, "hi there");
        assert_eq!(outcome.model, "gemini-2.5-flash");
        assert_eq!(outcome.usage.input_tokens, Some(3));
        assert_eq!(outcome.usage.output_tokens, Some(2));
        let request = transport.last.lock().unwrap().clone().unwrap();
        assert_eq!(
            request.url,
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
        );
        assert!(
            request
                .headers
                .iter()
                .any(|(name, value)| name == "x-goog-api-key" && value == "gemini-test")
        );
        assert_eq!(
            String::from_utf8(request.body).unwrap(),
            r#"{"contents": [{"role": "user", "parts": [{"text": "hello"}]}]}"#
        );
    }

    #[tokio::test]
    async fn bedrock_wire_request_templates_the_region() {
        let transport = FakeTransport::new(ok(
            br#"{"output":{"message":{"content":[{"text":"hi"}]}},"usage":{"inputTokens":5,"outputTokens":4}}"#,
        ));
        let mut stored = StoredKeys::new();
        stored.insert("bedrock", dawn_cad_json::JsonText::new("bedrock-key"));
        let mut options = StoredOptions::new();
        options.insert(
            "bedrock",
            [("region", "eu-central-1".to_owned())]
                .into_iter()
                .collect(),
        );
        let outcome = chat(
            spec("bedrock"),
            Some("anthropic.claude-sonnet-4-5-20250929-v1:0"),
            "hello",
            true,
            &environment(),
            &stored,
            &options,
            &transport,
            Duration::from_secs(STUDIO_REQUEST_TIMEOUT_SECONDS),
            None,
        )
        .await
        .unwrap();
        assert_eq!(outcome.text, "hi");
        assert_eq!(outcome.usage.input_tokens, Some(5));
        assert_eq!(outcome.usage.output_tokens, Some(4));
        let request = transport.last.lock().unwrap().clone().unwrap();
        assert_eq!(
            request.url,
            "https://bedrock-runtime.eu-central-1.amazonaws.com/model/anthropic.claude-sonnet-4-5-20250929-v1%3A0/converse"
        );
        assert!(
            request
                .headers
                .iter()
                .any(|(name, value)| name == "Authorization" && value == "Bearer bedrock-key")
        );
        assert_eq!(
            String::from_utf8(request.body).unwrap(),
            r#"{"messages": [{"role": "user", "content": [{"text": "hello"}]}], "inferenceConfig": {"maxTokens": 8192}}"#
        );
    }

    #[tokio::test]
    async fn bedrock_and_azure_options_are_validated() {
        let transport = FakeTransport::new(ok(br#"{"choices":[{"message":{"content":"hi"}}]}"#));
        let mut keys = StoredKeys::new();
        keys.insert("azure_openai", dawn_cad_json::JsonText::new("azure-key"));
        let mut options = StoredOptions::new();
        options.insert(
            "azure_openai",
            [("resource", "Bad_Resource".to_owned())]
                .into_iter()
                .collect(),
        );
        let failure = chat(
            spec("azure_openai"),
            Some("deployment"),
            "hello",
            true,
            &environment(),
            &keys,
            &options,
            &transport,
            Duration::from_secs(STUDIO_REQUEST_TIMEOUT_SECONDS),
            None,
        )
        .await
        .unwrap_err();
        assert!(matches!(
            failure,
            ProviderFailure::Configuration {
                code: "invalid_option",
                ..
            }
        ));

        let mut options = StoredOptions::new();
        options.insert(
            "bedrock",
            [("region", "US-EAST-1".to_owned())].into_iter().collect(),
        );
        let mut bedrock_keys = StoredKeys::new();
        bedrock_keys.insert("bedrock", dawn_cad_json::JsonText::new("bedrock-key"));
        let failure = chat(
            spec("bedrock"),
            Some("m"),
            "hello",
            true,
            &environment(),
            &bedrock_keys,
            &options,
            &transport,
            Duration::from_secs(STUDIO_REQUEST_TIMEOUT_SECONDS),
            None,
        )
        .await
        .unwrap_err();
        assert!(matches!(
            failure,
            ProviderFailure::Configuration {
                code: "invalid_option",
                ..
            }
        ));
    }

    #[tokio::test]
    async fn azure_uses_the_api_key_header_and_the_templated_host() {
        let transport = FakeTransport::new(ok(
            br#"{"choices":[{"message":{"content":"hi"}}],"usage":{"prompt_tokens":1,"completion_tokens":2}}"#,
        ));
        let mut keys = StoredKeys::new();
        keys.insert("azure_openai", dawn_cad_json::JsonText::new("azure-key"));
        let mut options = StoredOptions::new();
        options.insert(
            "azure_openai",
            [("resource", "my-resource".to_owned())]
                .into_iter()
                .collect(),
        );
        run_with(
            "azure_openai",
            "deployment",
            "hello",
            &keys,
            &options,
            &transport,
        )
        .await
        .unwrap();
        let request = transport.last.lock().unwrap().clone().unwrap();
        assert_eq!(
            request.url,
            "https://my-resource.openai.azure.com/openai/v1/chat/completions"
        );
        assert!(
            request
                .headers
                .iter()
                .any(|(name, value)| name == "api-key" && value == "azure-key")
        );
        assert!(
            !request
                .headers
                .iter()
                .any(|(name, _)| name == "Authorization")
        );
    }

    async fn run_with(
        id: &str,
        model: &str,
        prompt: &str,
        keys: &StoredKeys,
        options: &StoredOptions,
        transport: &FakeTransport,
    ) -> Result<ChatOutcome, ProviderFailure> {
        chat(
            spec(id),
            Some(model),
            prompt,
            true,
            &environment(),
            keys,
            options,
            transport,
            Duration::from_secs(STUDIO_REQUEST_TIMEOUT_SECONDS),
            None,
        )
        .await
    }

    #[tokio::test]
    async fn opencode_sends_both_documented_headers() {
        let transport = FakeTransport::new(ok(br#"{"choices":[{"message":{"content":"hi"}}]}"#));
        let mut keys = StoredKeys::new();
        keys.insert("opencode_go", dawn_cad_json::JsonText::new("opencode-key"));
        chat(
            spec("opencode_go"),
            Some("deepseek-v4.1-flash"),
            "hello",
            true,
            &environment(),
            &keys,
            &StoredOptions::new(),
            &transport,
            Duration::from_secs(STUDIO_REQUEST_TIMEOUT_SECONDS),
            Some("conversation-42"),
        )
        .await
        .unwrap();
        let request = transport.last.lock().unwrap().clone().unwrap();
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
                .any(|(name, value)| name == "x-opencode-session" && value == "conversation-42")
        );
        assert!(
            request
                .headers
                .iter()
                .any(|(name, value)| name == "Authorization" && value == "Bearer opencode-key")
        );
    }

    #[test]
    fn the_fallback_session_id_is_stable_for_the_process() {
        let first = session_id_for(None);
        let second = session_id_for(None);
        assert_eq!(first, second);
        assert_eq!(first.chars().count(), 32);
        assert_ne!(session_id_for(Some("conversation-1")), first);
        assert_eq!(
            session_id_for(Some("conversation-1")),
            "conversation-1".to_owned()
        );
    }

    #[tokio::test]
    async fn a_429_and_a_limit_body_map_to_usage_limit_reached() {
        for response in [
            RemoteResponse {
                status: 429,
                reason: Some("Too Many Requests".to_owned()),
                content_length: None,
                body: Vec::new(),
            },
            RemoteResponse {
                status: 402,
                reason: Some("Payment Required".to_owned()),
                content_length: None,
                body: br#"{"error":{"message":"free usage limit reached"}}"#.to_vec(),
            },
        ] {
            let transport = FakeTransport::new(Ok(response));
            let failure = run(
                "openai",
                Some("m"),
                "p",
                &transport,
                &StoredOptions::new(),
                None,
            )
            .await
            .unwrap_err();
            assert!(matches!(
                failure,
                ProviderFailure::Configuration { code: "provider_rate_limited", message } if message == "usage limit reached"
            ));
        }
    }

    #[tokio::test]
    async fn both_local_providers_reject_a_remote_base_url() {
        for provider in ["ollama", "lmstudio"] {
            let transport =
                FakeTransport::new(ok(br#"{"choices":[{"message":{"content":"hi"}}]}"#));
            let mut options = StoredOptions::new();
            options.insert(
                provider,
                [("base_url", "https://example.com".to_owned())]
                    .into_iter()
                    .collect(),
            );
            let failure = chat(
                spec(provider),
                Some("local-model"),
                "p",
                false,
                &environment(),
                &StoredKeys::new(),
                &options,
                &transport,
                Duration::from_secs(STUDIO_REQUEST_TIMEOUT_SECONDS),
                None,
            )
            .await
            .unwrap_err();
            assert!(
                matches!(
                    failure,
                    ProviderFailure::Configuration {
                        code: "invalid_option",
                        ..
                    }
                ),
                "provider {provider}"
            );
            assert!(transport.last.lock().unwrap().is_none());
        }
    }

    #[tokio::test]
    async fn local_providers_need_no_key_and_no_consent() {
        let transport = FakeTransport::new(ok(br#"{"choices":[{"message":{"content":"hi"}}]}"#));
        let mut options = StoredOptions::new();
        options.insert(
            "ollama",
            [("base_url", "http://localhost:11434".to_owned())]
                .into_iter()
                .collect(),
        );
        let outcome = chat(
            spec("ollama"),
            Some("llama3.2"),
            "p",
            false,
            &environment(),
            &StoredKeys::new(),
            &options,
            &transport,
            Duration::from_secs(STUDIO_REQUEST_TIMEOUT_SECONDS),
            None,
        )
        .await
        .unwrap();
        assert_eq!(outcome.text, "hi");
        let request = transport.last.lock().unwrap().clone().unwrap();
        assert_eq!(request.url, "http://localhost:11434/v1/chat/completions");
        assert!(
            !request
                .headers
                .iter()
                .any(|(name, _)| name.eq_ignore_ascii_case("authorization"))
        );
    }

    #[tokio::test]
    async fn protocol_and_network_failures_are_typed() {
        let transport = FakeTransport::new(Ok(RemoteResponse {
            status: 500,
            reason: Some("Internal Server Error".to_owned()),
            content_length: None,
            body: Vec::new(),
        }));
        let failure = run(
            "openai",
            Some("m"),
            "p",
            &transport,
            &StoredOptions::new(),
            None,
        )
        .await
        .unwrap_err();
        assert!(
            matches!(failure, ProviderFailure::Protocol(message) if message.contains("HTTP 500"))
        );

        let transport = FakeTransport::new(Err(TransportError::Timeout));
        let failure = run(
            "openai",
            Some("m"),
            "p",
            &transport,
            &StoredOptions::new(),
            None,
        )
        .await
        .unwrap_err();
        assert!(matches!(failure, ProviderFailure::Timeout(_)));
    }

    #[tokio::test]
    async fn redirects_are_refused() {
        let transport = FakeTransport::new(Ok(RemoteResponse {
            status: 302,
            reason: Some("Found".to_owned()),
            content_length: None,
            body: Vec::new(),
        }));
        let failure = run(
            "openai",
            Some("m"),
            "p",
            &transport,
            &StoredOptions::new(),
            None,
        )
        .await
        .unwrap_err();
        assert!(
            matches!(failure, ProviderFailure::Network(message) if message.contains("redirects"))
        );
    }

    #[tokio::test]
    async fn design_turn_requests_carry_180_seconds_plain_chat_carries_30() {
        let design = FakeTransport::new(ok(
            br#"{"model":"m","choices":[{"message":{"content":"hi"}}]}"#,
        ));
        chat(
            spec("openai"),
            Some("m"),
            "p",
            true,
            &environment(),
            &StoredKeys::new(),
            &StoredOptions::new(),
            &design,
            Duration::from_secs(STUDIO_DESIGN_REQUEST_TIMEOUT_SECONDS),
            None,
        )
        .await
        .unwrap();
        assert_eq!(
            design.last.lock().unwrap().as_ref().unwrap().timeout,
            Duration::from_secs(180)
        );

        let plain = FakeTransport::new(ok(
            br#"{"model":"m","choices":[{"message":{"content":"hi"}}]}"#,
        ));
        chat(
            spec("openai"),
            Some("m"),
            "p",
            true,
            &environment(),
            &StoredKeys::new(),
            &StoredOptions::new(),
            &plain,
            Duration::from_secs(STUDIO_REQUEST_TIMEOUT_SECONDS),
            None,
        )
        .await
        .unwrap();
        assert_eq!(
            plain.last.lock().unwrap().as_ref().unwrap().timeout,
            Duration::from_secs(120)
        );
    }

    #[test]
    fn output_caps_use_provider_fields() {
        let openai = apply_output_cap(
            request_body("model", "hello"),
            Protocol::OpenAiChat,
            Some(16_000),
        );
        let anthropic = apply_output_cap(
            anthropic_body("model", "hello"),
            Protocol::AnthropicMessages,
            Some(8_000),
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&openai).unwrap()["max_tokens"],
            16_000
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&anthropic).unwrap()["max_tokens"],
            8_000
        );
    }

    #[test]
    fn a_gemini_cap_keeps_the_thinking_config() {
        let body = br#"{"contents":[],"generationConfig":{"thinkingConfig":{"thinkingBudget":0}}}"#
            .to_vec();
        let capped = apply_output_cap(body, Protocol::Gemini, Some(16_000));
        let value: Value = serde_json::from_slice(&capped).unwrap();
        assert_eq!(value["generationConfig"]["maxOutputTokens"], 16_000);
        assert_eq!(
            value["generationConfig"]["thinkingConfig"]["thinkingBudget"],
            0
        );
        assert_eq!(
            apply_output_cap(b"not json".to_vec(), Protocol::OpenAiChat, Some(1)),
            b"not json"
        );
    }

    #[test]
    fn length_finish_is_a_refused_reply_even_if_empty() {
        let data = br#"{"choices":[{"finish_reason":"length","message":{"content":""}}]}"#;
        let (text, ..) = read_openai_response(data).unwrap();
        assert!(text.contains("cut off"));
    }

    #[test]
    fn read_openai_response_extracts_reasoning_content_and_thinking_signature() {
        let data = br#"{"model":"m","choices":[{"message":{"content":"hi","reasoning_content":"step by step","thinking_signature":"sig-1"}}]}"#;
        let (content, observed_model, reasoning, thinking_signature, _usage) =
            read_openai_response(data).unwrap();
        assert_eq!(content, "hi");
        assert_eq!(observed_model.as_deref(), Some("m"));
        assert_eq!(reasoning.as_deref(), Some("step by step"));
        assert_eq!(thinking_signature.as_deref(), Some("sig-1"));
    }

    #[test]
    fn reasoning_body_preserves_default_and_maps_supported_providers() {
        let openai = crate::providers::registry::PROVIDERS
            .iter()
            .find(|spec| spec.id == "openai")
            .unwrap();
        let go = crate::providers::registry::PROVIDERS
            .iter()
            .find(|spec| spec.id == "opencode_go")
            .unwrap();
        assert_eq!(
            request_body_with_reasoning(openai, "gpt", "hello", Reasoning::Default),
            request_body("gpt", "hello")
        );
        let low: Value = serde_json::from_slice(&request_body_with_reasoning(
            openai,
            "gpt",
            "hello",
            Reasoning::Low,
        ))
        .unwrap();
        assert_eq!(low["reasoning_effort"], "low");
        for (level, expected) in [(Reasoning::Medium, "medium"), (Reasoning::High, "high")] {
            let body: Value =
                serde_json::from_slice(&request_body_with_reasoning(openai, "gpt", "hello", level))
                    .unwrap();
            assert_eq!(body["reasoning_effort"], expected);
        }
        let fallback: Value = serde_json::from_slice(&request_body_with_reasoning(
            openai,
            "gpt",
            "hello",
            Reasoning::Off,
        ))
        .unwrap();
        assert_eq!(fallback["reasoning_effort"], "low");
        let off: Value = serde_json::from_slice(&request_body_with_reasoning(
            go,
            "deepseek-v4",
            "hello",
            Reasoning::Off,
        ))
        .unwrap();
        assert_eq!(off["thinking"]["type"], "disabled");
    }

    #[test]
    fn request_body_prefix_stable_splits_system_prefix_and_optional_cache_control() {
        let prompt = "SCHEMA\n\nUser request:\nmake a plate";
        let (prefix, suffix) = split_prefix_stable_prompt(prompt).unwrap();
        assert_eq!(prefix, "SCHEMA");
        assert_eq!(suffix, "User request:\nmake a plate");

        let body = String::from_utf8(request_body_prefix_stable("m", prompt, false)).unwrap();
        assert_eq!(
            body,
            r#"{"model": "m", "messages": [{"role": "system", "content": "SCHEMA"}, {"role": "user", "content": "User request:\nmake a plate"}], "temperature": 0.2, "stream": false}"#
        );

        let cached = String::from_utf8(request_body_prefix_stable("m", prompt, true)).unwrap();
        assert_eq!(
            cached,
            r#"{"model": "m", "messages": [{"role": "system", "content": [{"type": "text", "text": "SCHEMA", "cache_control": {"type": "ephemeral"}}]}, {"role": "user", "content": "User request:\nmake a plate"}], "temperature": 0.2, "stream": false}"#
        );
    }

    #[test]
    fn the_design_turn_budget_is_built_from_the_real_provider_budgets() {
        assert_eq!(DESIGN_TURN_BUILD_ATTEMPTS, 2);
        assert_eq!(design_turn_budget_seconds(), 6_300);
    }
}

#[cfg(test)]
mod status_mapping_tests {
    use super::*;

    fn response(status: u16, body: &str) -> RemoteResponse {
        RemoteResponse {
            status,
            reason: None,
            content_length: None,
            body: body.as_bytes().to_vec(),
        }
    }

    fn code(status: u16, body: &str) -> &'static str {
        checked_response(&response(status, body))
            .unwrap_err()
            .envelope_code()
    }

    #[test]
    fn provider_http_failures_get_their_own_codes() {
        assert_eq!(code(401, "{}"), "provider_auth_failed");
        assert_eq!(code(403, "{}"), "provider_auth_failed");
        assert_eq!(code(404, "{}"), "provider_model_not_found");
        assert_eq!(code(429, "{}"), "provider_rate_limited");
        assert_eq!(
            code(
                400,
                r#"{"error":{"type":"provider.free-limit","message":"Free usage limit reached."}}"#
            ),
            "provider_rate_limited"
        );
        assert_eq!(code(500, "{}"), "provider_protocol_error");
        assert!(checked_response(&response(200, "{}")).is_ok());
    }
}

#[cfg(test)]
mod stream_tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn event(delta: &str, extra: &str) -> String {
        format!(
            "data: {{\"id\":\"c1\",\"model\":\"m\",\"choices\":[{{\"index\":0,\"finish_reason\":null,\"delta\":{delta}}}]{extra}}}\n\n"
        )
    }

    #[test]
    fn the_assembler_rebuilds_one_chat_completion() {
        let mut assembler = StreamAssembler::default();
        for line in [
            event(r#"{"role":"assistant","content":""}"#, ""),
            event(r#"{"reasoning_content":"think "}"#, ""),
            event(r#"{"reasoning_content":"more"}"#, ""),
            event(r#"{"content":"Hi "}"#, ""),
            event(r#"{"content":"there"}"#, ""),
            r#"data: {"id":"c1","model":"m","choices":[{"index":0,"finish_reason":"stop","delta":{}}],"usage":{"prompt_tokens":3,"completion_tokens":5,"completion_tokens_details":{"reasoning_tokens":2}}}"#.to_owned(),
            "data: [DONE]".to_owned(),
        ] {
            for part in line.split_inclusive('\n') {
                assembler.line(part.as_bytes());
            }
        }
        assert!(assembler.done);
        let body = assembler.finish().unwrap();
        let (content, model, reasoning, _signature, usage) = read_openai_response(&body).unwrap();
        assert_eq!(content, "Hi there");
        assert_eq!(model.as_deref(), Some("m"));
        assert_eq!(reasoning.as_deref(), Some("think more"));
        assert_eq!(usage.input_tokens, Some(3));
        assert_eq!(usage.output_tokens, Some(5));
        assert_eq!(usage.reasoning_tokens, Some(2));
    }

    #[test]
    fn a_streamed_body_asks_for_the_stream_and_its_usage() {
        let body =
            streamed_body(br#"{"model": "m", "stream": false, "temperature": 0.2}"#).unwrap();
        let value: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(value["stream"], Value::Bool(true));
        assert_eq!(value["stream_options"]["include_usage"], Value::Bool(true));
        assert_eq!(value["model"], "m");
    }

    #[test]
    fn an_error_event_or_an_empty_stream_is_a_failure() {
        let mut assembler = StreamAssembler::default();
        assembler.line(br#"data: {"error":{"message":"usage limit reached"}}"#);
        assert!(assembler.error.is_some());
        let body = assembler.finish().unwrap();
        assert!(String::from_utf8(body).unwrap().contains("usage limit"));
        assert!(matches!(
            StreamAssembler::default().finish(),
            Err(TransportError::Network(_))
        ));
    }

    /// Serve one SSE reply: `events` chunks, `gap` apart, after `delay`.
    async fn sse_server(events: usize, gap: Duration, delay: Duration) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = vec![0_u8; 65_536];
            let _ = socket.read(&mut buffer).await;
            tokio::time::sleep(delay).await;
            let head = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n";
            if socket.write_all(head.as_bytes()).await.is_err() {
                return;
            }
            let send = |text: String| {
                let chunk = format!("{:x}\r\n{text}\r\n", text.len());
                chunk.into_bytes()
            };
            for index in 0..events {
                let text = event(&format!(r#"{{"content":"{index} "}}"#), "");
                if socket.write_all(&send(text)).await.is_err() {
                    return;
                }
                tokio::time::sleep(gap).await;
            }
            let _ = socket.write_all(&send("data: [DONE]\n\n".to_owned())).await;
            let _ = socket.write_all(b"0\r\n\r\n").await;
        });
        format!("http://{address}/v1/chat/completions")
    }

    fn streamed_request(url: String, silence: Duration) -> RemoteRequest {
        RemoteRequest {
            url,
            headers: vec![("Content-Type".to_owned(), "application/json".to_owned())],
            body: br#"{"model": "m", "messages": [], "stream": false}"#.to_vec(),
            timeout: silence,
            stream: true,
        }
    }

    #[tokio::test]
    async fn a_stream_that_keeps_talking_outlives_its_silence_budget() {
        // Eight chunks 150 ms apart: 1.2 s in all against a 500 ms silence budget.
        let url = sse_server(8, Duration::from_millis(150), Duration::ZERO).await;
        let transport = ReqwestTransport::new().unwrap();
        let response = transport
            .post(streamed_request(url, Duration::from_millis(500)))
            .await
            .unwrap();
        assert_eq!(response.status, 200);
        let (content, ..) = read_openai_response(&response.body).unwrap();
        assert_eq!(content, "0 1 2 3 4 5 6 7 ");
    }

    #[tokio::test]
    async fn a_silent_stream_times_out() {
        let url = sse_server(3, Duration::from_millis(900), Duration::ZERO).await;
        let transport = ReqwestTransport::new().unwrap();
        let error = transport
            .post(streamed_request(url, Duration::from_millis(300)))
            .await
            .unwrap_err();
        assert_eq!(error, TransportError::Timeout);

        let url = sse_server(1, Duration::ZERO, Duration::from_millis(900)).await;
        let error = transport
            .post(streamed_request(url, Duration::from_millis(300)))
            .await
            .unwrap_err();
        assert_eq!(error, TransportError::Timeout);
    }
}
