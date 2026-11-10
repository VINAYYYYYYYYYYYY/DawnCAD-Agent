//! The DeepSeek Harness (`dsh`) headless chat provider.
//!
//! `dsh` is the operator's own command-line harness. Dawn CAD never holds a
//! credential: the headless profile reads its own provider configuration,
//! and Dawn CAD only runs the CLI.
//!
//! # The exact argv
//!
//! ```text
//! dsh --profile headless --json --model <model> -
//! ```
//!
//! * `--profile headless` selects the one-shot surface: it answers a single
//!   task and exits, with no Host, HTTP or browser layer.
//! * `--json` prints the run as newline-delimited events instead of the final
//!   message. The terminal `final` event carries the answer; `text` and
//!   `thinking` events carry the assistant's committed content.
//! * `--model` names the model the turn uses. Dawn CAD's default is
//!   [`DEFAULT_MODEL`]; a request may override it.
//! * `-` tells the headless profile to read the task from standard input.
//!   The prompt is therefore never placed on the argv.
//!
//! The child runs in a private temporary directory with a sanitized
//! environment; see [`super::cli_runtime`] for the shared contract.

use std::collections::BTreeMap;
use std::time::Duration;

use serde_json::Value;

use super::cli_runtime::{
    CliInvocation, CliSpec, consent_message, failure_excerpt, failure_text, program_or_reason, run,
    timeout_seconds,
};
use super::{ChatOutcome, ChatUsage, ProviderFailure};

/// The provider id of the DSH CLI route.
pub const PROVIDER_ID: &str = "dsh_cli";

/// The model the headless profile uses when the request names none.
pub const DEFAULT_MODEL: &str = "opencode-go/deepseek-v4.1-flash";

/// The identity and the fixed probe commands of the DSH CLI.
pub const SPEC: CliSpec = CliSpec {
    id: PROVIDER_ID,
    name: "DSH CLI",
    binary: "dsh",
    path_override_env: "DAWN_CAD_STUDIO_DSH_CLI_PATH",
    version_args: &["--version"],
    // `dsh` has no separate sign-in status command: a successful version
    // probe is the only cheap, non-interactive proof that the CLI runs.
    auth_args: &["--version"],
    auth_check: super::cli_runtime::AuthCheck::ExitStatus,
    env_passthrough: &["DSH_HOME"],
};

/// The exact argv of one DSH headless turn.
///
/// The model falls back to [`DEFAULT_MODEL`] when the request names none, so
/// the turn is always explicit about the model it uses. The trailing `-`
/// makes the CLI read the prompt from standard input.
#[must_use]
pub fn build_argv(model: Option<&str>) -> Vec<String> {
    vec![
        "--profile".to_owned(),
        "headless".to_owned(),
        "--json".to_owned(),
        "--model".to_owned(),
        resolved_model(model).to_owned(),
        "-".to_owned(),
    ]
}

/// The model id one turn uses.
fn resolved_model(model: Option<&str>) -> &str {
    model
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_MODEL)
}

/// Run one DSH headless turn.
///
/// # Errors
///
/// Returns the typed provider failure the Studio route maps onto a sanitized
/// status. The CLI's own text is bounded and never carries a credential.
pub async fn chat(
    model: Option<&str>,
    prompt: &str,
    environ: &BTreeMap<String, String>,
) -> Result<ChatOutcome, ProviderFailure> {
    let program = program_or_reason(&SPEC, environ)?;
    let workdir = tempfile::tempdir().map_err(|_| {
        ProviderFailure::Internal("a private working directory could not be created".to_owned())
    })?;
    let argv = build_argv(model);
    let timeout = Duration::from_secs(timeout_seconds(environ));
    let run = run(CliInvocation {
        spec: &SPEC,
        program: &program,
        argv: &argv,
        stdin: prompt.as_bytes(),
        timeout,
        environ,
        workdir: workdir.path(),
        extra_env: &[],
    })
    .await?;
    if !run.succeeded() {
        return Err(ProviderFailure::Subprocess(failure_message(&run)));
    }
    let parsed = parse_events(&run.stdout)?;
    if let Some(failure) = parsed.failure {
        return Err(ProviderFailure::Subprocess(failure));
    }
    let Some(text) = parsed.text else {
        return Err(ProviderFailure::Protocol(
            "the DSH CLI produced no assistant message".to_owned(),
        ));
    };
    if text.trim().is_empty() {
        return Err(ProviderFailure::Protocol(
            "the DSH CLI produced no assistant message".to_owned(),
        ));
    }
    Ok(
        ChatOutcome::new(text, resolved_model(model).to_owned(), false)
            .with_reasoning(parsed.reasoning, parsed.thinking_signature)
            .with_usage(parsed.usage),
    )
}

/// The bounded failure text of a CLI run that did not exit with status zero.
fn failure_message(run: &super::cli_runtime::CliRun) -> String {
    let stderr = failure_excerpt(&run.stderr);
    if !stderr.is_empty() {
        return stderr;
    }
    let stdout = failure_excerpt(&run.stdout);
    if !stdout.is_empty() {
        return stdout;
    }
    format!(
        "the DSH CLI exited with status {}",
        run.status.unwrap_or(-1)
    )
}

/// The parsed content of one `--json` run.
#[derive(Debug)]
struct ParsedEvents {
    /// The assistant's final answer.
    text: Option<String>,
    /// The error the run reported, when it reported one.
    failure: Option<String>,
    /// The reasoning blocks the run committed, concatenated in order.
    reasoning: Option<String>,
    /// The last reasoning block's opaque signature, when it carried one.
    thinking_signature: Option<String>,
    /// The token counts of every completed step, summed.
    usage: ChatUsage,
}

/// Read the newline-delimited JSON events the headless profile prints.
///
/// * `text` events are the assistant's committed text and `thinking` events
///   are its committed reasoning. The terminal `final` event is the
///   authoritative answer; the streamed `text` events are the fallback when a
///   run did not send one.
/// * `status` events with `phase: "step_end"` carry the step's usage. Their
///   counts are summed across the turn.
/// * `error` events, and a `turn_end` reason whose kind is `error`, are the
///   failure the operator sees.
///
/// A reasoning block's signature is emitted under `signature`,
/// `thinking_signature` or `thinkingSignature`; all three spellings are read
/// because the CLI's own durable log and its projection use different names.
fn parse_events(stdout: &[u8]) -> Result<ParsedEvents, ProviderFailure> {
    let text = String::from_utf8_lossy(stdout);
    let mut streamed = String::new();
    let mut final_text: Option<String> = None;
    let mut failure: Option<String> = None;
    let mut reasoning = String::new();
    let mut thinking_signature: Option<String> = None;
    let mut usage = ChatUsage::NONE;
    let mut parsed_any = false;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(Value::Object(event)) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        parsed_any = true;
        let kind = event.get("type").and_then(Value::as_str).unwrap_or("");
        let candidate = match kind {
            "text" => {
                if let Some(chunk) = event_text(&event) {
                    streamed.push_str(chunk);
                }
                None
            }
            "thinking" => {
                if let Some(chunk) = event_text(&event) {
                    reasoning.push_str(chunk);
                }
                if let Some(signature) = event_signature(&event) {
                    thinking_signature = Some(signature);
                }
                None
            }
            "final" => {
                if let Some(answer) = event.get("text").and_then(Value::as_str) {
                    final_text = Some(answer.to_owned());
                } else if let Some(answer) = event.get("message").and_then(Value::as_str) {
                    final_text = Some(answer.to_owned());
                }
                None
            }
            "error" => event_message(event.get("error")).or_else(|| {
                event
                    .get("message")
                    .and_then(Value::as_str)
                    .map(failure_text)
                    .filter(|message| !message.is_empty())
            }),
            "status" => {
                if event.get("phase").and_then(Value::as_str) == Some("step_end") {
                    if let Some(step) = step_usage(&event) {
                        usage = usage.merge(step);
                    }
                }
                turn_end_failure(&event)
            }
            _ => None,
        };
        if let Some(text) = candidate {
            if failure.is_none() {
                failure = Some(text);
            }
        }
    }
    if !parsed_any {
        return Err(ProviderFailure::Protocol(
            "the DSH CLI output carried no JSON event".to_owned(),
        ));
    }
    let text = final_text
        .filter(|answer| !answer.is_empty())
        .or_else(|| (!streamed.is_empty()).then_some(streamed));
    let reasoning = (!reasoning.is_empty()).then_some(reasoning);
    Ok(ParsedEvents {
        text,
        failure,
        reasoning,
        thinking_signature,
        usage,
    })
}

/// The assistant text or reasoning text of one event.
fn event_text(event: &serde_json::Map<String, Value>) -> Option<&str> {
    for key in ["text", "thinking", "reasoning"] {
        if let Some(value) = event.get(key).and_then(Value::as_str) {
            return Some(value);
        }
    }
    for container in ["block", "part", "thinking"] {
        let Some(object) = event.get(container).and_then(Value::as_object) else {
            continue;
        };
        if let Some(value) = object.get("text").and_then(Value::as_str) {
            return Some(value);
        }
    }
    None
}

/// The opaque signature of one reasoning event, under any documented spelling.
fn event_signature(event: &serde_json::Map<String, Value>) -> Option<String> {
    for key in ["signature", "thinking_signature", "thinkingSignature"] {
        if let Some(value) = event.get(key).and_then(Value::as_str) {
            if !value.is_empty() {
                return Some(value.to_owned());
            }
        }
    }
    for container in ["block", "part", "thinking"] {
        let Some(object) = event.get(container).and_then(Value::as_object) else {
            continue;
        };
        for key in ["signature", "thinking_signature", "thinkingSignature"] {
            if let Some(value) = object.get(key).and_then(Value::as_str) {
                if !value.is_empty() {
                    return Some(value.to_owned());
                }
            }
        }
    }
    None
}

/// The `inputTokens` / `outputTokens` counts of one completed step.
fn step_usage(event: &serde_json::Map<String, Value>) -> Option<ChatUsage> {
    let usage = event.get("usage").and_then(Value::as_object)?;
    let input = super::usage::count(
        usage
            .get("inputTokens")
            .or_else(|| usage.get("input_tokens")),
    );
    let output = super::usage::count(
        usage
            .get("outputTokens")
            .or_else(|| usage.get("output_tokens")),
    );
    let usage = ChatUsage {
        input_tokens: input,
        output_tokens: output,
    };
    usage.is_reported().then_some(usage)
}

/// The failure of a `turn_end` status whose reason is an error.
fn turn_end_failure(event: &serde_json::Map<String, Value>) -> Option<String> {
    if event.get("phase").and_then(Value::as_str) != Some("turn_end") {
        return None;
    }
    let reason = event.get("reason")?;
    let is_error = reason
        .get("kind")
        .and_then(Value::as_str)
        .is_some_and(|kind| kind == "error")
        || reason.as_str().is_some_and(|kind| kind == "error");
    if !is_error {
        return None;
    }
    let message = event_message(reason.get("error"))
        .or_else(|| event_message(Some(reason)))
        .unwrap_or_default();
    Some(if message.is_empty() {
        "the DSH CLI reported an error".to_owned()
    } else {
        message
    })
}

/// The bounded text of a failure event.
fn event_message(value: Option<&Value>) -> Option<String> {
    let message = match value? {
        Value::String(text) => failure_text(text),
        Value::Object(object) => object
            .get("message")
            .and_then(Value::as_str)
            .map(failure_text)
            .unwrap_or_default(),
        _ => String::new(),
    };
    (!message.is_empty()).then_some(message)
}

/// The refusal the route shows when the operator did not consent.
#[must_use]
pub fn consent_refusal() -> String {
    consent_message(PROVIDER_ID)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_argv_names_the_headless_profile_the_json_stream_and_stdin() {
        assert_eq!(
            build_argv(Some("opencode-go/another-model")),
            vec![
                "--profile",
                "headless",
                "--json",
                "--model",
                "opencode-go/another-model",
                "-",
            ]
        );
    }

    #[test]
    fn the_argv_falls_back_to_the_documented_default_model() {
        assert_eq!(
            build_argv(None),
            vec![
                "--profile",
                "headless",
                "--json",
                "--model",
                DEFAULT_MODEL,
                "-",
            ]
        );
        assert_eq!(build_argv(Some("")), build_argv(None));
    }

    #[test]
    fn the_final_event_is_the_answer_and_thinking_is_reasoning() {
        let stdout = concat!(
            r#"{"type":"session","sessionId":"session-1","cwd":"/tmp"}"#,
            "\n",
            r#"{"type":"thinking","text":"weigh the options","thinkingSignature":"sig-1"}"#,
            "\n",
            r#"{"type":"text","text":"an intermediate answer"}"#,
            "\n",
            r#"{"type":"final","text":"the final answer"}"#,
            "\n",
        );
        let parsed = parse_events(stdout.as_bytes()).unwrap();
        assert_eq!(parsed.text.as_deref(), Some("the final answer"));
        assert_eq!(parsed.failure, None);
        assert_eq!(parsed.reasoning.as_deref(), Some("weigh the options"));
        assert_eq!(parsed.thinking_signature.as_deref(), Some("sig-1"));
    }

    #[test]
    fn streamed_text_is_the_fallback_when_no_final_event_arrives() {
        let stdout = concat!(
            r#"{"type":"text","text":"first "}"#,
            "\n",
            r#"{"type":"text","text":"second"}"#,
        );
        let parsed = parse_events(stdout.as_bytes()).unwrap();
        assert_eq!(parsed.text.as_deref(), Some("first second"));
    }

    #[test]
    fn thinking_blocks_are_concatenated_and_the_last_signature_is_kept() {
        let stdout = concat!(
            r#"{"type":"thinking","text":"one ","signature":"a"}"#,
            "\n",
            r#"{"type":"thinking","text":"two","signature":"b"}"#,
            "\n",
            r#"{"type":"final","text":"answer"}"#,
        );
        let parsed = parse_events(stdout.as_bytes()).unwrap();
        assert_eq!(parsed.reasoning.as_deref(), Some("one two"));
        assert_eq!(parsed.thinking_signature.as_deref(), Some("b"));
    }

    #[test]
    fn completed_steps_report_and_sum_their_usage() {
        let stdout = concat!(
            r#"{"type":"status","phase":"step_end","usage":{"inputTokens":11,"outputTokens":7}}"#,
            "\n",
            r#"{"type":"status","phase":"step_end","usage":{"inputTokens":5,"outputTokens":3}}"#,
            "\n",
            r#"{"type":"final","text":"answer"}"#,
        );
        let parsed = parse_events(stdout.as_bytes()).unwrap();
        assert_eq!(parsed.usage.input_tokens, Some(16));
        assert_eq!(parsed.usage.output_tokens, Some(10));
    }

    #[test]
    fn a_step_without_usage_never_invents_a_count() {
        let stdout = concat!(
            r#"{"type":"status","phase":"step_end"}"#,
            "\n",
            r#"{"type":"final","text":"answer"}"#,
        );
        let parsed = parse_events(stdout.as_bytes()).unwrap();
        assert!(!parsed.usage.is_reported());
    }

    #[test]
    fn an_error_event_is_the_failure_the_operator_sees() {
        let stdout = concat!(
            r#"{"type":"error","message":"the provider is unavailable"}"#,
            "\n",
        );
        let parsed = parse_events(stdout.as_bytes()).unwrap();
        assert_eq!(
            parsed.failure.as_deref(),
            Some("the provider is unavailable")
        );
    }

    #[test]
    fn a_failed_turn_end_keeps_its_reason_text() {
        let stdout = concat!(
            r#"{"type":"status","phase":"turn_end","reason":{"kind":"error","error":{"message":"turn failed"}}}"#,
            "\n",
        );
        let parsed = parse_events(stdout.as_bytes()).unwrap();
        assert_eq!(parsed.failure.as_deref(), Some("turn failed"));
    }

    #[test]
    fn output_without_a_json_event_is_a_protocol_failure() {
        let failure = parse_events(b"not json\n").unwrap_err();
        assert!(matches!(failure, ProviderFailure::Protocol(_)));
    }

    #[test]
    fn the_consent_refusal_names_the_provider_and_the_gate() {
        let refusal = consent_refusal();
        assert!(refusal.contains(PROVIDER_ID), "{refusal}");
        assert!(refusal.contains("allow_remote=true"), "{refusal}");
    }
}
