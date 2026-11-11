# Dawn CAD providers

> Scope: which language-model providers the chat-first studio agent exposes,
> how each is configured, and the consent and isolation rules.
>
> This document is about **language-model** providers. The **CAD** providers,
> the engines that actually build the model, are documented in
> [cad-providers.md](cad-providers.md).
>
> **Current state (2026-11-10).** Dawn CAD talks to models **only over HTTP
> with API keys**. Local model servers (Ollama, LM Studio) need no key. The
> CLI routes (Claude Code CLI, Codex CLI, OpenCode CLI and the DeepSeek
> Harness `dsh`) were removed. The single source of truth is the registry in
> `backend/crates/dawn-cad-studio/src/providers/registry.rs`.

## The registry

| id | Provider | Protocol | Key env var | Options |
|---|---|---|---|---|
| `local` | Local Deterministic Helper (offline) | built in | — | — |
| `opencode_go` | OpenCode Go (subscription) | OpenAI chat | `OPENCODE_API_KEY` | — |
| `opencode_zen` | OpenCode Zen (pay-as-you-go) | OpenAI chat | `OPENCODE_API_KEY` | — |
| `anthropic` | Anthropic | Anthropic Messages | `ANTHROPIC_API_KEY` | — |
| `openai` | OpenAI | OpenAI chat | `OPENAI_API_KEY` | — |
| `google` | Google Gemini | Gemini `generateContent` | `GEMINI_API_KEY` | — |
| `bedrock` | Amazon Bedrock | Bedrock `Converse` | `AWS_BEARER_TOKEN_BEDROCK` | `region` (default `us-east-1`, env `AWS_REGION`) |
| `vercel` | Vercel AI Gateway | OpenAI chat | `AI_GATEWAY_API_KEY` | — |
| `openrouter` | OpenRouter | OpenAI chat | `OPENROUTER_API_KEY` | — |
| `deepseek` | DeepSeek | OpenAI chat | `DEEPSEEK_API_KEY` | — |
| `xai` | xAI | OpenAI chat | `XAI_API_KEY` | — |
| `mistral` | Mistral | OpenAI chat | `MISTRAL_API_KEY` | — |
| `groq` | Groq | OpenAI chat | `GROQ_API_KEY` | — |
| `azure_openai` | Azure OpenAI | OpenAI chat, `api-key` header | `AZURE_OPENAI_API_KEY` | `resource` (required, env `AZURE_OPENAI_RESOURCE`); model = deployment name |
| `together` | Together AI | OpenAI chat | `TOGETHER_API_KEY` | — |
| `fireworks` | Fireworks AI | OpenAI chat | `FIREWORKS_API_KEY` | — |
| `cerebras` | Cerebras | OpenAI chat | `CEREBRAS_API_KEY` | — |
| `moonshot` | Moonshot (Kimi) | OpenAI chat | `MOONSHOT_API_KEY` | — |
| `zhipu` | Z.ai (GLM) | OpenAI chat | `ZHIPU_API_KEY` | — |
| `qwen` | Alibaba Qwen (DashScope intl.) | OpenAI chat | `DASHSCOPE_API_KEY` | — |
| `minimax` | MiniMax | OpenAI chat | `MINIMAX_API_KEY` | — |
| `ollama` | Ollama (this machine) | OpenAI chat | — | `base_url`, loopback only (default `http://127.0.0.1:11434`) |
| `lmstudio` | LM Studio (this machine) | OpenAI chat | — | `base_url`, loopback only (default `http://127.0.0.1:1234`) |

Each row also publishes a "get a key" URL and a default model suggestion.
Model catalogs come from the provider's own list endpoint where one exists,
and from a short static list of suggestions otherwise (Bedrock, Z.ai,
MiniMax).

## OpenCode Go and Zen

These follow OpenCode's own documentation (opencode.ai/docs/zen and
/docs/go):

- **Go:** `https://opencode.ai/inference/go/openai/v1/chat/completions`, with
  models from `https://opencode.ai/inference/go/v1/models`.
- **Zen:** `https://opencode.ai/inference/openai/v1/chat/completions`, with
  models from `https://opencode.ai/inference/v1/models`.
- **Auth:** `Authorization: Bearer <key>`. Keys come from
  `https://opencode.ai/console`.
- **Client headers:** every request sends `User-Agent:
  dawn-cad-agent/<version>` (Go requires a client-specific agent) and
  `x-opencode-session: <conversation id>`, so OpenCode can route the
  conversation and cache its prompt. A turn without a conversation id uses
  a random id for the life of the Studio process.
- **No free models:** model ids ending in `-free` are filtered out.
  OpenCode documents that free chat models only work inside the OpenCode
  app.

## Keys and options

- Keys are read from the stored settings (`studio-settings.json` under
  `keys`, file mode `0600`) or else from the env var in the table. A
  stored key wins.
- Options (region, resource, base URL) are stored under `provider_options`
  and validated:
  - a region must match `^[a-z]{2}(-gov)?-[a-z]+-\d$`;
  - an Azure resource must match `^[a-z0-9-]{2,64}$`;
  - a local base URL must be `http(s)` on a loopback host, with no
    credentials, query or fragment.
- `POST /api/studio/settings {provider, api_key?, options?}`. Leaving out
  `api_key` keeps the stored key, `null` clears it, and a string stores it.
  An unknown provider or option is a 422.
- Saved settings from before 2026-11-10 still load. Old CLI entries are
  ignored.

## Safety bounds (every remote route)

- **Fixed endpoints:** the final URL must be https on the provider's
  documented host and port. For Bedrock and Azure, that is the host built
  from a validated region or resource. Local providers must be on a
  loopback address. Redirects are refused.
- **Streaming and time:** OpenAI-compatible providers (OpenCode, OpenRouter,
  Vercel, DeepSeek, Ollama and the rest of the OpenAI-chat rows) are called
  with `"stream": true`, and the reply is reassembled before it is read.
  The limit is on *silence*: 120 s for a plain chat and 180 s for a design
  call, both before the headers and between two chunks. A reasoning model
  that keeps sending tokens is not cut off; one call's wall cap is 900 s.
  The raw stream is capped at 64 MB and the assembled text at 1 MB.
  Anthropic, Gemini and Bedrock are not streamed: their whole call has the
  120 s / 180 s limit and a 1 MB body cap.
- **Redaction:** the prompt passes through the gateway redactor before it
  leaves the machine.
- **Consent:** a remote call needs `allow_remote=true`. Local providers
  never leave the machine.
- **No secrets in errors:** keys and URLs never appear in error text or
  logs.
- **Provider HTTP errors** map to their own codes, always as 502:

  | Provider answer | Code |
  |---|---|
  | 401 / 403 | `provider_auth_failed` |
  | 404 | `provider_model_not_found` |
  | 429, or a body that mentions a usage/free/rate limit | `provider_rate_limited` |
  | any other error | `provider_protocol_error` |

  They are never sent as 401/403, because the client reads those as an
  invalid Studio token.
- **Removed CLI ids:** `codex`, `codex_cli`, `claude_code`, `opencode_cli`
  and `dsh` are refused with a 422 that says to choose an API-key
  provider. The UI migrates a saved CLI choice once, with a notice.

### Reasoning on design calls

Design turns request the provider default for the initial design, assembly
planning and plan or build repairs. Validation repairs, part authoring and
repairs, and self-checks request low reasoning. OpenAI-chat requests express
low as `reasoning_effort: low`; the other protocols retain their existing
request bodies. The provider adapter also supports disabling thinking on
DeepSeek-family models, OpenCode Go, and DeepSeek; other OpenAI-chat models
fall back to low. No design call currently requests off.

## Reasoning effort

Settings → Generation and the composer reasoning chip choose how much reasoning to request. Auto leaves the first design and assembly plan at the provider default and requests low effort for parts, repairs, and the self-check. Off requests disabled thinking where supported; other OpenAI-chat providers fall back to low. Low, Medium, and High request the same level on every call. Provider support is reported in the provider list; the control is unavailable for other protocols. Providers and individual models may interpret or reject these options differently.
