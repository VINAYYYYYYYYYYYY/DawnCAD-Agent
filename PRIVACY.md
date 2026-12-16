# Privacy Policy

**Effective date:** 2026-12-16
**Applies to:** Dawn CAD Agent and Dawn CAD Studio (desktop application, HTTP service, CLI, and adapters)

## 1. Local-First, Zero Telemetry

Dawn CAD is built local-first:

- **No analytics or telemetry.** Dawn CAD collects no usage metrics, crash reports, device identifiers, or diagnostics. Nothing is sent to Dawn CAD maintainers automatically.
- **Loopback-only local server.** The Studio HTTP service binds strictly to loopback (`127.0.0.1`) with per-launch bearer authentication and denies cross-origin requests.
- **No background update polling.** Update checks are strictly manual and opt-in; no request is sent to GitHub unless you explicitly trigger one.

## 2. Data Stored Locally on Your Machine

All local application state stays inside your configured Studio data directory (for example `~/.local/share/dawn-cad-agent/studio` on Linux, `%LOCALAPPDATA%\dawn-cad-agent\studio` on Windows, or `~/Library/Application Support/dawn-cad-agent/studio` on macOS):

| Data | Location | Notes |
|---|---|---|
| Conversations, messages, drafts & UI preferences | `studio-state.sqlite3` | Local SQLite database; can be disabled or cleared from Settings -> Data & privacy. |
| API keys for model providers | OS Keychain (`secret-tool` / macOS Keychain / Windows DPAPI) or `studio-settings.json` (`0600` fallback) | Never logged, never stored in browser storage, never included in exported transcripts or diagnostics. |
| Designs, STEP/STL/FCStd artifacts & audit journal | `studio-journal.sqlite3`, `artifacts/`, `workspaces/` | Append-only hash-chained session journal; old binary build artifacts can be pruned safely from Settings -> Data & privacy. |
| Per-launch session bearer token | Electron main process & renderer memory only | Never written to disk or logs. |

## 3. Remote AI Provider Egress (Opt-In Only)

Dawn CAD does **not** send your prompts, conversation history, or design scripts over the network unless you explicitly:

1. Select a remote AI model provider (such as Anthropic, OpenAI, Google Gemini, OpenRouter, DeepSeek, Amazon Bedrock, Azure OpenAI, Mistral, Groq, OpenCode Go/Zen, etc.), **and**
2. Grant explicit remote egress consent (`allow_remote`) in the UI or API request.

When remote egress is enabled:

- Your prompt, bounded recent exchanges from the active chat, and relevant design digests/scripts are transmitted directly from your machine to the selected provider's API using your own API key.
- Data transmitted to a third-party AI provider is governed solely by that provider's privacy policy, retention settings, and terms of service — not by Dawn CAD.
- Local-only providers (`local` offline helper, local `ollama`, or local `lmstudio` on loopback) keep prompt processing on your machine.

## 4. Confidential, Proprietary, and Export-Controlled CAD Data (ITAR / EAR)

> **Warning:** Do **not** transmit confidential, proprietary, trade-secret, customer-NDA, or export-controlled (such as **ITAR**, **EAR**, or defense/dual-use) mechanical designs, dimensions, or specifications to third-party cloud LLM providers unless you have confirmed that your organization's compliance policy and your provider agreement (for example, a zero-data-retention enterprise or sovereign-cloud deployment) explicitly permit it.

For sensitive or export-controlled engineering work, use strictly local models (`ollama` / `lmstudio` on loopback) or the offline template helper with remote egress disabled.

## 5. Policy Updates

Revisions to this policy are tracked openly in git history in [`PRIVACY.md`](PRIVACY.md) and summarized in [`CHANGELOG.md`](CHANGELOG.md).
