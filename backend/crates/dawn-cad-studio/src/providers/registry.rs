//! The provider registry: the single source of provider ids, names,
//! protocols, endpoints, key environment variables and model catalogs.
//!
//! Everything the Studio publishes about a provider derives from [`PROVIDERS`]:
//! the ordered id list, the credential providers, the env-var table and the
//! endpoint each request is sent to. Adding a provider means adding one row
//! here; no other module carries a second id or endpoint list.
//!
//! The table contains no credential. A key is read from the stored settings
//! overlaid on the documented environment variable; a local provider has no
//! key at all.

use std::sync::LazyLock;

use regex::Regex;

/// What kind of authentication a provider uses.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProviderKind {
    /// The offline deterministic helper; it never opens a socket.
    Builtin,
    /// A provider that needs an API key, read from the store or the env.
    ApiKey,
    /// A model server on this machine; it needs no key and never leaves it.
    Local,
}

impl ProviderKind {
    /// The wire name of the kind.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Builtin => "builtin",
            Self::ApiKey => "api_key",
            Self::Local => "local",
        }
    }
}

/// The request/response protocol one provider speaks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Protocol {
    /// The built-in deterministic helper; no HTTP request at all.
    Builtin,
    /// OpenAI chat completions (also spoken by every compatible gateway).
    OpenAiChat,
    /// Anthropic Messages (`POST /v1/messages`).
    AnthropicMessages,
    /// Google Gemini `generateContent`.
    Gemini,
    /// Amazon Bedrock `Converse`.
    BedrockConverse,
}

impl Protocol {
    /// The wire name of the protocol.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Builtin => "builtin",
            Self::OpenAiChat => "openai-chat",
            Self::AnthropicMessages => "anthropic-messages",
            Self::Gemini => "gemini",
            Self::BedrockConverse => "bedrock-converse",
        }
    }
}

/// Where a provider's model catalog comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModelsSource {
    /// A `GET` of this URL (it may contain the same placeholders as the
    /// chat endpoint).
    Url(&'static str),
    /// A short list of suggestions, because the provider publishes no list
    /// endpoint (or the list is not useful for this product).
    Static(&'static [(&'static str, &'static str)]),
}

/// One configurable provider option (a region, a resource name, a base URL).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OptionSpec {
    pub name: &'static str,
    pub label: &'static str,
    /// Whether a chat fails when neither the store, the env nor a default
    /// supplies a value.
    pub required: bool,
    pub placeholder: Option<&'static str>,
    /// The value used when neither the store nor the environment names one.
    pub default: Option<&'static str>,
    /// The environment variable that supplies the option, when one exists.
    pub env: Option<&'static str>,
    /// The maximum length of the submitted value, in characters.
    pub max_length: usize,
    /// An optional full-match pattern for the submitted value.
    pub pattern: Option<&'static str>,
}

/// One provider of the registry.
#[derive(Debug)]
pub struct ProviderSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub kind: ProviderKind,
    pub protocol: Protocol,
    /// The chat endpoint template. It may contain `{model}` (percent-encoded),
    /// `{region}`, `{resource}` or `{base}` (the resolved `base_url` option).
    pub endpoint: &'static str,
    pub key_env: Option<&'static str>,
    pub key_url: Option<&'static str>,
    pub options: &'static [OptionSpec],
    pub default_model: Option<&'static str>,
    pub models: ModelsSource,
    /// The operator-facing note of the provider row.
    pub notes: &'static str,
}

/// The Amazon region pattern: `us-east-1`, `us-gov-west-1`, `eu-central-1`.
pub const REGION_PATTERN: &str = r"^[a-z]{2}(-gov)?-[a-z]+-\d$";
/// The Azure resource name pattern.
pub const AZURE_RESOURCE_PATTERN: &str = r"^[a-z0-9-]{2,64}$";
/// The longest `base_url` a local provider accepts.
pub const MAX_BASE_URL_LENGTH: usize = 2_048;

const OPENAI_COMPAT_NOTE: &str = "API-key route. Requires allow_remote=true at request time. Dawn CAD sends the prompt only to the documented endpoint and never stores the reply in a log.";
const ANTHROPIC_NOTE: &str = "API-key route using the Anthropic Messages protocol. Requires allow_remote=true at request time.";
const GEMINI_NOTE: &str = "API-key route using the Gemini generateContent protocol. Requires allow_remote=true at request time.";
const BEDROCK_NOTE: &str = "Bedrock API-key route (bearer token, no SigV4). The region is validated and defaults to us-east-1. Requires allow_remote=true at request time.";
const AZURE_NOTE: &str = "Azure OpenAI route. The `resource` option names the Azure resource; the model is the deployment name. Requires allow_remote=true at request time.";
const OPENCODE_NOTE: &str = "OpenCode API-key route. Sends the documented client User-Agent and a per-conversation x-opencode-session header. Requires allow_remote=true at request time.";

/// The fixed Bedrock model suggestions. Bedrock publishes no useful regional
/// list endpoint without SigV4, so these are stable suggestions.
const BEDROCK_MODELS: &[(&str, &str)] = &[
    (
        "anthropic.claude-sonnet-4-5-20250929-v1:0",
        "Claude Sonnet 4.5 (Bedrock)",
    ),
    (
        "anthropic.claude-haiku-4-5-20251001-v1:0",
        "Claude Haiku 4.5 (Bedrock)",
    ),
    ("amazon.nova-pro-v1:0", "Amazon Nova Pro"),
    ("meta.llama3-3-70b-instruct-v1:0", "Llama 3.3 70B Instruct"),
];

/// The fixed Z.ai suggestions; the provider publishes no model list endpoint.
const ZHIPU_MODELS: &[(&str, &str)] = &[
    ("glm-4.6", "GLM-4.6"),
    ("glm-4.5", "GLM-4.5"),
    ("glm-4.5-air", "GLM-4.5 Air"),
];

/// The fixed MiniMax suggestions.
const MINIMAX_MODELS: &[(&str, &str)] = &[
    ("MiniMax-M2", "MiniMax M2"),
    ("MiniMax-Text-01", "MiniMax Text 01"),
];

const BEDROCK_OPTIONS: &[OptionSpec] = &[OptionSpec {
    name: "region",
    label: "AWS region",
    required: false,
    placeholder: Some("us-east-1"),
    default: Some("us-east-1"),
    env: Some("AWS_REGION"),
    max_length: 32,
    pattern: Some(REGION_PATTERN),
}];

const AZURE_OPTIONS: &[OptionSpec] = &[OptionSpec {
    name: "resource",
    label: "Azure resource name",
    required: true,
    placeholder: Some("my-resource"),
    default: None,
    env: Some("AZURE_OPENAI_RESOURCE"),
    max_length: 64,
    pattern: Some(AZURE_RESOURCE_PATTERN),
}];

const OLLAMA_OPTIONS: &[OptionSpec] = &[OptionSpec {
    name: "base_url",
    label: "Base URL",
    required: false,
    placeholder: Some("http://127.0.0.1:11434"),
    default: Some("http://127.0.0.1:11434"),
    env: None,
    max_length: MAX_BASE_URL_LENGTH,
    pattern: None,
}];

const LMSTUDIO_OPTIONS: &[OptionSpec] = &[OptionSpec {
    name: "base_url",
    label: "Base URL",
    required: false,
    placeholder: Some("http://127.0.0.1:1234"),
    default: Some("http://127.0.0.1:1234"),
    env: None,
    max_length: MAX_BASE_URL_LENGTH,
    pattern: None,
}];

const LOCAL_HELPER_MODELS: &[(&str, &str)] = &[(
    crate::providers::local::DEFAULT_LOCAL_MODEL,
    "Local Deterministic Helper",
)];

/// The registry, in the published order.
pub static PROVIDERS: &[ProviderSpec] = &[
    ProviderSpec {
        id: "local",
        name: "Local Deterministic Helper",
        kind: ProviderKind::Builtin,
        protocol: Protocol::Builtin,
        endpoint: "",
        key_env: None,
        key_url: None,
        options: &[],
        default_model: Some(crate::providers::local::DEFAULT_LOCAL_MODEL),
        models: ModelsSource::Static(LOCAL_HELPER_MODELS),
        notes: "Offline deterministic mechanical-engineering helper. Extracts dimensions and returns nominal analytic volume/surface-area estimates, and documents the built-in OpenCascade (OCP) STEP/STL estimate, neutral CAD/CAE handoff, and standalone build workflow. Opens no network connection and runs no solver.",
    },
    ProviderSpec {
        id: "opencode_go",
        name: "OpenCode Go",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://opencode.ai/inference/go/openai/v1/chat/completions",
        key_env: Some("OPENCODE_API_KEY"),
        key_url: Some("https://opencode.ai/console"),
        options: &[],
        default_model: Some("deepseek-v4.1-flash"),
        models: ModelsSource::Url("https://opencode.ai/inference/go/v1/models"),
        notes: OPENCODE_NOTE,
    },
    ProviderSpec {
        id: "opencode_zen",
        name: "OpenCode Zen",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://opencode.ai/inference/openai/v1/chat/completions",
        key_env: Some("OPENCODE_API_KEY"),
        key_url: Some("https://opencode.ai/console"),
        options: &[],
        default_model: Some("claude-sonnet-4-5"),
        models: ModelsSource::Url("https://opencode.ai/inference/v1/models"),
        notes: OPENCODE_NOTE,
    },
    ProviderSpec {
        id: "anthropic",
        name: "Anthropic",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::AnthropicMessages,
        endpoint: "https://api.anthropic.com/v1/messages",
        key_env: Some("ANTHROPIC_API_KEY"),
        key_url: Some("https://console.anthropic.com/settings/keys"),
        options: &[],
        default_model: Some("claude-sonnet-4-5"),
        models: ModelsSource::Url("https://api.anthropic.com/v1/models"),
        notes: ANTHROPIC_NOTE,
    },
    ProviderSpec {
        id: "openai",
        name: "OpenAI",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://api.openai.com/v1/chat/completions",
        key_env: Some("OPENAI_API_KEY"),
        key_url: Some("https://platform.openai.com/api-keys"),
        options: &[],
        default_model: Some("gpt-5-mini"),
        models: ModelsSource::Url("https://api.openai.com/v1/models"),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "google",
        name: "Google Gemini",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::Gemini,
        endpoint: "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
        key_env: Some("GEMINI_API_KEY"),
        key_url: Some("https://aistudio.google.com/apikey"),
        options: &[],
        default_model: Some("gemini-2.5-flash"),
        models: ModelsSource::Url("https://generativelanguage.googleapis.com/v1beta/models"),
        notes: GEMINI_NOTE,
    },
    ProviderSpec {
        id: "bedrock",
        name: "Amazon Bedrock",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::BedrockConverse,
        endpoint: "https://bedrock-runtime.{region}.amazonaws.com/model/{model}/converse",
        key_env: Some("AWS_BEARER_TOKEN_BEDROCK"),
        key_url: Some("https://console.aws.amazon.com/bedrock/"),
        options: BEDROCK_OPTIONS,
        default_model: Some("anthropic.claude-sonnet-4-5-20250929-v1:0"),
        models: ModelsSource::Static(BEDROCK_MODELS),
        notes: BEDROCK_NOTE,
    },
    ProviderSpec {
        id: "vercel",
        name: "Vercel AI Gateway",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://ai-gateway.vercel.sh/v1/chat/completions",
        key_env: Some("AI_GATEWAY_API_KEY"),
        key_url: Some("https://vercel.com/docs/ai-gateway"),
        options: &[],
        default_model: Some("openai/gpt-5-mini"),
        models: ModelsSource::Url("https://ai-gateway.vercel.sh/v1/models"),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "openrouter",
        name: "OpenRouter",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://openrouter.ai/api/v1/chat/completions",
        key_env: Some("OPENROUTER_API_KEY"),
        key_url: Some("https://openrouter.ai/keys"),
        options: &[],
        default_model: Some("openai/gpt-5-mini"),
        models: ModelsSource::Url("https://openrouter.ai/api/v1/models"),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "deepseek",
        name: "DeepSeek",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://api.deepseek.com/chat/completions",
        key_env: Some("DEEPSEEK_API_KEY"),
        key_url: Some("https://platform.deepseek.com/api_keys"),
        options: &[],
        default_model: Some("deepseek-chat"),
        models: ModelsSource::Url("https://api.deepseek.com/models"),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "xai",
        name: "xAI",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://api.x.ai/v1/chat/completions",
        key_env: Some("XAI_API_KEY"),
        key_url: Some("https://console.x.ai/"),
        options: &[],
        default_model: Some("grok-4"),
        models: ModelsSource::Url("https://api.x.ai/v1/models"),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "mistral",
        name: "Mistral",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://api.mistral.ai/v1/chat/completions",
        key_env: Some("MISTRAL_API_KEY"),
        key_url: Some("https://console.mistral.ai/api-keys/"),
        options: &[],
        default_model: Some("mistral-large-latest"),
        models: ModelsSource::Url("https://api.mistral.ai/v1/models"),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "groq",
        name: "Groq",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://api.groq.com/openai/v1/chat/completions",
        key_env: Some("GROQ_API_KEY"),
        key_url: Some("https://console.groq.com/keys"),
        options: &[],
        default_model: Some("llama-3.3-70b-versatile"),
        models: ModelsSource::Url("https://api.groq.com/openai/v1/models"),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "azure_openai",
        name: "Azure OpenAI",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://{resource}.openai.azure.com/openai/v1/chat/completions",
        key_env: Some("AZURE_OPENAI_API_KEY"),
        key_url: Some("https://portal.azure.com/"),
        options: AZURE_OPTIONS,
        default_model: Some("gpt-5-mini"),
        models: ModelsSource::Url("https://{resource}.openai.azure.com/openai/v1/models"),
        notes: AZURE_NOTE,
    },
    ProviderSpec {
        id: "together",
        name: "Together AI",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://api.together.xyz/v1/chat/completions",
        key_env: Some("TOGETHER_API_KEY"),
        key_url: Some("https://api.together.ai/settings/api-keys"),
        options: &[],
        default_model: Some("meta-llama/Llama-3.3-70B-Instruct-Turbo"),
        models: ModelsSource::Url("https://api.together.xyz/v1/models"),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "fireworks",
        name: "Fireworks AI",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://api.fireworks.ai/inference/v1/chat/completions",
        key_env: Some("FIREWORKS_API_KEY"),
        key_url: Some("https://fireworks.ai/account/api-keys"),
        options: &[],
        default_model: Some("accounts/fireworks/models/llama-v3p3-70b-instruct"),
        models: ModelsSource::Url("https://api.fireworks.ai/inference/v1/models"),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "cerebras",
        name: "Cerebras",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://api.cerebras.ai/v1/chat/completions",
        key_env: Some("CEREBRAS_API_KEY"),
        key_url: Some("https://cloud.cerebras.ai/"),
        options: &[],
        default_model: Some("llama-3.3-70b"),
        models: ModelsSource::Url("https://api.cerebras.ai/v1/models"),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "moonshot",
        name: "Moonshot (Kimi)",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://api.moonshot.ai/v1/chat/completions",
        key_env: Some("MOONSHOT_API_KEY"),
        key_url: Some("https://platform.moonshot.ai/console/api-keys"),
        options: &[],
        default_model: Some("kimi-k2-turbo-preview"),
        models: ModelsSource::Url("https://api.moonshot.ai/v1/models"),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "zhipu",
        name: "Z.ai (GLM)",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://api.z.ai/api/paas/v4/chat/completions",
        key_env: Some("ZHIPU_API_KEY"),
        key_url: Some("https://z.ai/manage-apikey/apikey-list"),
        options: &[],
        default_model: Some("glm-4.6"),
        models: ModelsSource::Static(ZHIPU_MODELS),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "qwen",
        name: "Alibaba Qwen",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions",
        key_env: Some("DASHSCOPE_API_KEY"),
        key_url: Some("https://bailian.console.alibabacloud.com/"),
        options: &[],
        default_model: Some("qwen3-max"),
        models: ModelsSource::Url("https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models"),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "minimax",
        name: "MiniMax",
        kind: ProviderKind::ApiKey,
        protocol: Protocol::OpenAiChat,
        endpoint: "https://api.minimax.io/v1/chat/completions",
        key_env: Some("MINIMAX_API_KEY"),
        key_url: Some("https://platform.minimax.io/user-center/basic-information/interface-key"),
        options: &[],
        default_model: Some("MiniMax-M2"),
        models: ModelsSource::Static(MINIMAX_MODELS),
        notes: OPENAI_COMPAT_NOTE,
    },
    ProviderSpec {
        id: "ollama",
        name: "Ollama (local)",
        kind: ProviderKind::Local,
        protocol: Protocol::OpenAiChat,
        endpoint: "{base}/v1/chat/completions",
        key_env: None,
        key_url: None,
        options: OLLAMA_OPTIONS,
        default_model: Some("llama3.2"),
        models: ModelsSource::Url("{base}/v1/models"),
        notes: "Local Ollama server. The endpoint must be a loopback address; no API key is sent and no request leaves this machine.",
    },
    ProviderSpec {
        id: "lmstudio",
        name: "LM Studio (local)",
        kind: ProviderKind::Local,
        protocol: Protocol::OpenAiChat,
        endpoint: "{base}/v1/chat/completions",
        key_env: None,
        key_url: None,
        options: LMSTUDIO_OPTIONS,
        default_model: Some("local-model"),
        models: ModelsSource::Url("{base}/v1/models"),
        notes: "Local LM Studio server. The endpoint must be a loopback address; no API key is sent and no request leaves this machine.",
    },
];

/// Every published provider id, in registry order.
pub static PROVIDER_IDS: LazyLock<Vec<&'static str>> =
    LazyLock::new(|| PROVIDERS.iter().map(|spec| spec.id).collect());

/// Every provider that takes an API key, in registry order.
pub static SUPPORTED_CREDENTIAL_PROVIDERS: LazyLock<Vec<&'static str>> = LazyLock::new(|| {
    PROVIDERS
        .iter()
        .filter(|spec| spec.kind == ProviderKind::ApiKey)
        .map(|spec| spec.id)
        .collect()
});

/// Every API-key provider's `(provider id, environment variable)` pair.
pub static PROVIDER_ENV_VARS: LazyLock<Vec<(&'static str, &'static str)>> = LazyLock::new(|| {
    PROVIDERS
        .iter()
        .filter_map(|spec| Some((spec.id, spec.key_env?)))
        .collect()
});

/// The registry row for one id.
#[must_use]
pub fn spec(id: &str) -> Option<&'static ProviderSpec> {
    PROVIDERS.iter().find(|spec| spec.id == id)
}

/// One named option of one provider.
#[must_use]
pub fn option_spec(spec: &'static ProviderSpec, name: &str) -> Option<&'static OptionSpec> {
    spec.options.iter().find(|option| option.name == name)
}

/// The OpenCode providers need the documented client headers.
#[must_use]
pub fn is_opencode(spec: &ProviderSpec) -> bool {
    spec.id == "opencode_go" || spec.id == "opencode_zen"
}

/// The `User-Agent` every OpenCode request sends.
///
/// OpenCode Go refuses a generic library user agent; the product name and its
/// crate version are the documented client identity.
#[must_use]
pub fn opencode_user_agent() -> String {
    format!("dawn-cad-agent/{}", env!("CARGO_PKG_VERSION"))
}

/// Percent-encode one URL path segment (RFC 3986 unreserved characters stay).
#[must_use]
pub fn encode_path_segment(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                encoded.push(char::from(byte));
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

/// Whether `value` fully matches `pattern`.
#[must_use]
pub fn matches_pattern(value: &str, pattern: &str) -> bool {
    Regex::new(pattern).is_ok_and(|regex| {
        regex
            .find(value)
            .is_some_and(|found| found.start() == 0 && found.end() == value.len())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_registry_is_the_single_source_of_ids_and_env_vars() {
        assert_eq!(PROVIDER_IDS.len(), 23);
        assert_eq!(PROVIDER_IDS[0], "local");
        assert_eq!(PROVIDER_IDS.last().copied(), Some("lmstudio"));
        assert_eq!(
            SUPPORTED_CREDENTIAL_PROVIDERS.as_slice(),
            &PROVIDER_IDS[1..PROVIDER_IDS.len() - 2]
        );
        assert_eq!(
            PROVIDER_ENV_VARS
                .iter()
                .find(|(provider, _)| *provider == "opencode_go"),
            Some(&("opencode_go", "OPENCODE_API_KEY"))
        );
        assert!(
            PROVIDER_ENV_VARS.iter().all(
                |(provider, env)| spec(provider).is_some_and(|spec| Some(*env) == spec.key_env)
            )
        );
    }

    #[test]
    fn every_provider_has_a_usable_shape() {
        for spec in PROVIDERS {
            assert!(!spec.id.is_empty());
            assert!(spec.models_url_or_static_is_present());
            match spec.kind {
                ProviderKind::Builtin => {
                    assert_eq!(spec.protocol, Protocol::Builtin);
                    assert!(spec.key_env.is_none());
                    assert!(spec.options.is_empty());
                }
                ProviderKind::ApiKey => {
                    assert_ne!(spec.protocol, Protocol::Builtin);
                    assert!(spec.key_env.is_some());
                    assert!(spec.endpoint.starts_with("https://"));
                }
                ProviderKind::Local => {
                    assert_ne!(spec.protocol, Protocol::Builtin);
                    assert!(spec.key_env.is_none());
                    assert!(spec.endpoint.starts_with("{base}"));
                }
            }
        }
    }

    impl ProviderSpec {
        fn models_url_or_static_is_present(&self) -> bool {
            match self.models {
                ModelsSource::Url(url) => !url.is_empty(),
                ModelsSource::Static(rows) => !rows.is_empty(),
            }
        }
    }

    #[test]
    fn url_segments_are_percent_encoded() {
        assert_eq!(
            encode_path_segment("anthropic.claude-sonnet-4-5-20250929-v1:0"),
            "anthropic.claude-sonnet-4-5-20250929-v1%3A0"
        );
        assert_eq!(encode_path_segment("a/b c"), "a%2Fb%20c");
    }

    #[test]
    fn option_patterns_are_anchored() {
        assert!(matches_pattern("us-east-1", REGION_PATTERN));
        assert!(matches_pattern("us-gov-west-1", REGION_PATTERN));
        assert!(!matches_pattern("useast1", REGION_PATTERN));
        assert!(!matches_pattern("us-east-1 extra", REGION_PATTERN));
        assert!(matches_pattern("my-resource-01", AZURE_RESOURCE_PATTERN));
        assert!(!matches_pattern("My-Resource", AZURE_RESOURCE_PATTERN));
    }
}
