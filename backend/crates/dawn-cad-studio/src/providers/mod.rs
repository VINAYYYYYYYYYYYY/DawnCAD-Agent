//! Provider dispatch, the provider registry and the transport seam.

pub mod catalog;
pub mod local;
pub mod registry;
pub mod remote;
pub mod usage;

use std::borrow::Cow;
use std::collections::BTreeMap;

use crate::schemas::ProviderId;
use crate::settings::{CredentialSource, StoredKeys, StoredOptions};

pub use registry::{PROVIDER_IDS, Protocol, ProviderKind, ProviderSpec};
pub use remote::{
    DESIGN_BUILD_TIMEOUT_SECONDS, DESIGN_TURN_BUILD_ATTEMPTS, HttpTransport, ReqwestTransport,
    STUDIO_DESIGN_REQUEST_TIMEOUT_SECONDS, STUDIO_REQUEST_TIMEOUT_SECONDS,
    design_turn_budget_seconds,
};
pub use usage::ChatUsage;

/// One configurable option in `GET /api/studio/providers`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProviderOptionRecord {
    pub name: &'static str,
    pub label: &'static str,
    /// The effective value: the stored value, the environment value or the
    /// registry default.
    pub value: Option<String>,
    pub required: bool,
    pub placeholder: Option<&'static str>,
}

/// One row in `GET /api/studio/providers`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProviderRecord {
    pub id: &'static str,
    pub name: &'static str,
    pub configured: bool,
    pub notes: String,
    /// The availability probe's verdict. The registry has no CLI probe, so
    /// this is always `None`; the UI treats `None` as "not probed".
    pub available: Option<bool>,
    /// Why the provider is unavailable, when it is.
    pub reason: Option<String>,
    /// `"environment"`, `"stored"` or `None`.
    pub source: Option<&'static str>,
    /// `"builtin"`, `"api_key"` or `"local"`.
    pub kind: &'static str,
    pub key_env: Option<&'static str>,
    pub key_url: Option<&'static str>,
    pub options: Vec<ProviderOptionRecord>,
    pub default_model: Option<&'static str>,
    pub reasoning_supported: bool,
}

/// A chat reply.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChatOutcome {
    /// The display text, bounded to
    /// [`MAX_RESPONSE_TEXT_LENGTH`](super::remote::MAX_RESPONSE_TEXT_LENGTH)
    /// characters.
    pub text: String,
    /// The model's full reply, before the display bound.
    pub reply: String,
    pub model: String,
    pub offline: bool,
    pub reasoning: Option<String>,
    pub thinking_signature: Option<String>,
    pub usage: ChatUsage,
}

impl ChatOutcome {
    /// Build one reply: the display text keeps the 4 096-character bound and
    /// the full reply is kept for design extraction.
    #[must_use]
    pub fn new(text: String, model: String, offline: bool) -> Self {
        let display: String = text
            .chars()
            .take(crate::providers::remote::MAX_RESPONSE_TEXT_LENGTH)
            .collect();
        Self {
            text: display,
            reply: text,
            model,
            offline,
            reasoning: None,
            thinking_signature: None,
            usage: ChatUsage::NONE,
        }
    }

    /// Attach the provider's reasoning text and its opaque signature.
    #[must_use]
    pub fn with_reasoning(
        mut self,
        reasoning: Option<String>,
        thinking_signature: Option<String>,
    ) -> Self {
        self.reasoning = reasoning;
        self.thinking_signature = thinking_signature;
        self
    }

    /// Attach the token counts the provider reported.
    #[must_use]
    pub fn with_usage(mut self, usage: ChatUsage) -> Self {
        self.usage = usage;
        self
    }
}

/// A typed provider failure. The route maps each variant onto the same
/// statuses and codes as the Python server.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProviderFailure {
    Unavailable(String),
    Configuration {
        code: &'static str,
        message: String,
    },
    Timeout(String),
    Network(String),
    Protocol(String),
    Subprocess(String),
    /// A failure the route does not map and returns as a sanitized 500.
    Internal(String),
}

impl ProviderFailure {
    #[must_use]
    pub fn configuration(message: impl Into<String>) -> Self {
        Self::Configuration {
            code: "provider_not_configured",
            message: message.into(),
        }
    }

    #[must_use]
    pub fn missing_credential(message: impl Into<String>) -> Self {
        Self::Configuration {
            code: "missing_api_key",
            message: message.into(),
        }
    }

    /// The envelope code the route answers for this failure.
    #[must_use]
    pub fn envelope_code(&self) -> &'static str {
        match self {
            Self::Unavailable(_) => "provider_unavailable",
            Self::Configuration { code, .. } => code,
            Self::Timeout(_) => "provider_timeout",
            Self::Network(_) => "provider_network_error",
            Self::Protocol(_) => "provider_protocol_error",
            Self::Subprocess(_) => "provider_subprocess_error",
            Self::Internal(_) => "internal_error",
        }
    }
}

/// Where one provider's active key comes from.
fn credential_source(
    environ: &BTreeMap<String, String>,
    stored: &StoredKeys,
    spec: &ProviderSpec,
) -> CredentialSource {
    if crate::settings::stored_key_configured(stored, spec.id) {
        return CredentialSource::Stored;
    }
    if let Some(name) = spec.key_env {
        if environ
            .get(name)
            .is_some_and(|value| !crate::pytext::trim(value).is_empty())
        {
            return CredentialSource::Environment;
        }
    }
    CredentialSource::None
}

/// Whether one registry provider has an API credential or needs none.
#[must_use]
pub fn provider_configured(
    environ: &BTreeMap<String, String>,
    stored: &StoredKeys,
    spec: &ProviderSpec,
) -> bool {
    match spec.kind {
        ProviderKind::ApiKey => credential_source(environ, stored, spec) != CredentialSource::None,
        ProviderKind::Builtin | ProviderKind::Local => true,
    }
}

/// Return the sanitized provider list in registry order.
#[must_use]
pub fn list_provider_records(
    environ: &BTreeMap<String, String>,
    stored: &StoredKeys,
    stored_options: &StoredOptions,
) -> Vec<ProviderRecord> {
    registry::PROVIDERS
        .iter()
        .map(|spec| {
            let source = credential_source(environ, stored, spec);
            ProviderRecord {
                id: spec.id,
                name: spec.name,
                configured: provider_configured(environ, stored, spec),
                notes: spec.notes.to_owned(),
                available: None,
                reason: None,
                source: match source {
                    CredentialSource::None => None,
                    CredentialSource::Environment => Some("environment"),
                    CredentialSource::Stored => Some("stored"),
                },
                kind: spec.kind.as_str(),
                key_env: spec.key_env,
                key_url: spec.key_url,
                options: spec
                    .options
                    .iter()
                    .map(|option| ProviderOptionRecord {
                        name: option.name,
                        label: option.label,
                        value: remote::option_display_value(spec, option, environ, stored_options),
                        required: option.required,
                        placeholder: option.placeholder,
                    })
                    .collect(),
                default_model: spec.default_model,
                reasoning_supported: spec.protocol == Protocol::OpenAiChat,
            }
        })
        .collect()
}

/// Dispatch one chat request.
///
/// `timeout` is the whole-request budget: a plain chat passes
/// [`remote::STUDIO_REQUEST_TIMEOUT_SECONDS`], the design path passes
/// [`remote::STUDIO_DESIGN_REQUEST_TIMEOUT_SECONDS`].
///
/// Every non-local provider is an egress route, so the prompt is passed
/// through the accepted model-gateway redactor before it leaves the process.
/// The local deterministic helper never leaves the process and keeps its
/// input verbatim.
///
/// # Errors
///
/// Returns the typed provider failure the route maps onto a sanitized body.
#[allow(clippy::too_many_arguments)]
pub async fn dispatch(
    provider: ProviderId,
    model: Option<&str>,
    prompt: &str,
    allow_remote: bool,
    environ: &BTreeMap<String, String>,
    stored: &StoredKeys,
    stored_options: &StoredOptions,
    transport: &dyn HttpTransport,
    timeout: std::time::Duration,
    conversation_id: Option<&str>,
) -> Result<ChatOutcome, ProviderFailure> {
    dispatch_with_reasoning(
        provider,
        model,
        prompt,
        allow_remote,
        environ,
        stored,
        stored_options,
        transport,
        timeout,
        conversation_id,
        remote::Reasoning::Default,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn dispatch_with_reasoning(
    provider: ProviderId,
    model: Option<&str>,
    prompt: &str,
    allow_remote: bool,
    environ: &BTreeMap<String, String>,
    stored: &StoredKeys,
    stored_options: &StoredOptions,
    transport: &dyn HttpTransport,
    timeout: std::time::Duration,
    conversation_id: Option<&str>,
    reasoning: remote::Reasoning,
) -> Result<ChatOutcome, ProviderFailure> {
    dispatch_with_limits(
        provider,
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

/// Dispatch a chat call with an optional output token limit.
///
/// # Errors
/// Returns the typed provider failure.
#[allow(clippy::too_many_arguments)]
pub async fn dispatch_with_limits(
    provider: ProviderId,
    model: Option<&str>,
    prompt: &str,
    allow_remote: bool,
    environ: &BTreeMap<String, String>,
    stored: &StoredKeys,
    stored_options: &StoredOptions,
    transport: &dyn HttpTransport,
    timeout: std::time::Duration,
    conversation_id: Option<&str>,
    reasoning: remote::Reasoning,
    max_tokens: Option<u32>,
) -> Result<ChatOutcome, ProviderFailure> {
    let spec = provider.spec();
    if spec.kind == ProviderKind::Builtin {
        return local::local_chat(prompt, model);
    }
    let prompt: Cow<'_, str> =
        Cow::Owned(dawn_cad_runtime::gateway::redact::redact_secrets(prompt).0);
    remote::chat_with_limits(
        spec,
        model,
        prompt.as_ref(),
        allow_remote,
        environ,
        stored,
        stored_options,
        transport,
        timeout,
        conversation_id,
        reasoning,
        max_tokens,
    )
    .await
}

/// Whether at least one API-key provider has a credential.
///
/// Local providers never leave the machine, so they do not change the
/// `offline` answer.
#[must_use]
pub fn any_remote_provider_configured(
    environ: &BTreeMap<String, String>,
    stored: &StoredKeys,
) -> bool {
    registry::PROVIDERS
        .iter()
        .filter(|spec| spec.kind == ProviderKind::ApiKey)
        .any(|spec| provider_configured(environ, stored, spec))
}

/// Whether a remote turn is possible right now.
///
/// Kept as the single answer `/health` and `/settings` use; with the CLI
/// routes removed it is exactly the API-key question.
#[must_use]
pub fn any_remote_route_available(environ: &BTreeMap<String, String>, stored: &StoredKeys) -> bool {
    any_remote_provider_configured(environ, stored)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::registry;

    #[test]
    fn every_provider_failure_names_its_envelope_code() {
        assert_eq!(
            ProviderFailure::Unavailable("off".to_owned()).envelope_code(),
            "provider_unavailable"
        );
        assert_eq!(
            ProviderFailure::configuration("no key").envelope_code(),
            "provider_not_configured"
        );
        assert_eq!(
            ProviderFailure::missing_credential("no key").envelope_code(),
            "missing_api_key"
        );
        assert_eq!(
            ProviderFailure::Configuration {
                code: "provider_rate_limited",
                message: "usage limit reached".to_owned(),
            }
            .envelope_code(),
            "provider_rate_limited"
        );
        assert_eq!(
            ProviderFailure::Timeout("slow".to_owned()).envelope_code(),
            "provider_timeout"
        );
        assert_eq!(
            ProviderFailure::Network("down".to_owned()).envelope_code(),
            "provider_network_error"
        );
        assert_eq!(
            ProviderFailure::Protocol("garbage".to_owned()).envelope_code(),
            "provider_protocol_error"
        );
        assert_eq!(
            ProviderFailure::Subprocess("crashed".to_owned()).envelope_code(),
            "provider_subprocess_error"
        );
        assert_eq!(
            ProviderFailure::Internal("too large".to_owned()).envelope_code(),
            "internal_error"
        );
    }

    #[test]
    fn records_follow_the_registry_and_report_sources() {
        let mut environ = BTreeMap::new();
        environ.insert("OPENAI_API_KEY".to_owned(), "sk-env".to_owned());
        let mut stored = StoredKeys::new();
        stored.insert("anthropic", dawn_cad_json::JsonText::new("sk-stored"));
        let mut options = StoredOptions::new();
        options.insert(
            "bedrock",
            [("region", "eu-central-1".to_owned())]
                .into_iter()
                .collect(),
        );
        let records = list_provider_records(&environ, &stored, &options);
        assert_eq!(records.len(), registry::PROVIDER_IDS.len());
        assert_eq!(records[0].id, "local");
        assert!(records[0].configured);
        assert_eq!(records[0].kind, "builtin");
        let openai = records.iter().find(|record| record.id == "openai").unwrap();
        assert!(openai.configured);
        assert_eq!(openai.source, Some("environment"));
        let anthropic = records
            .iter()
            .find(|record| record.id == "anthropic")
            .unwrap();
        assert_eq!(anthropic.source, Some("stored"));
        let bedrock = records
            .iter()
            .find(|record| record.id == "bedrock")
            .unwrap();
        assert_eq!(bedrock.options[0].value.as_deref(), Some("eu-central-1"));
        let ollama = records.iter().find(|record| record.id == "ollama").unwrap();
        assert!(ollama.configured);
        assert_eq!(ollama.kind, "local");
        assert_eq!(ollama.key_env, None);
        assert_eq!(
            ollama.options[0].value.as_deref(),
            Some("http://127.0.0.1:11434")
        );
    }

    #[test]
    fn offline_is_the_api_key_question_only() {
        let environ = BTreeMap::new();
        assert!(!any_remote_provider_configured(
            &environ,
            &StoredKeys::new()
        ));
        let mut stored = StoredKeys::new();
        stored.insert("deepseek", dawn_cad_json::JsonText::new("sk-x"));
        assert!(any_remote_provider_configured(&environ, &stored));
    }
}
