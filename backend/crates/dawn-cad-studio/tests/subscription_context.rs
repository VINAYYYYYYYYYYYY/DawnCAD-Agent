//! Conversation history through a subscription CLI provider.
//!
//! The route runs a fake `claude` script written into a temporary directory;
//! no real CLI and no network are used. The test proves that the same bounded
//! JSON history reaches the CLI's standard input behind the latest prompt,
//! that the consent gate still refuses before the CLI starts, and that a
//! credential-shaped history value is redacted by the existing egress layer.

#![cfg(unix)]

mod common;

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use dawn_cad_studio::providers::remote::{
    HttpTransport, RemoteRequest, RemoteResponse, TransportError,
};

use common::{RequestSpec, TOKEN, TestServer};

#[derive(Default)]
struct MockTransport {
    responses: Mutex<VecDeque<Result<RemoteResponse, TransportError>>>,
}

impl MockTransport {
    fn push_text(&self, content: &str) {
        let body = serde_json::json!({
            "model": "mock-served-model",
            "choices": [{"message": {"content": content}}],
        })
        .to_string()
        .into_bytes();
        self.responses.lock().unwrap().push_back(Ok(RemoteResponse {
            status: 200,
            reason: Some("OK".to_owned()),
            content_length: Some(body.len() as u64),
            body,
        }));
    }
}

impl HttpTransport for MockTransport {
    fn post<'a>(
        &'a self,
        _request: RemoteRequest,
    ) -> Pin<Box<dyn Future<Output = Result<RemoteResponse, TransportError>> + Send + 'a>> {
        let response = self
            .responses
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| Err(TransportError::Network("no mock response".to_owned())));
        Box::pin(async move { response })
    }
}

const CLAUDE_RESULT: &str = concat!(
    r#"{"type":"result","subtype":"success","is_error":false,"duration_ms":12,"#,
    r#""num_turns":1,"result":"the fake claude answered","session_id":"s","#,
    r#""total_cost_usd":0.01,"modelUsage":{"claude-sonnet-4-5":{"inputTokens":1}}}"#
);

struct FakeClaude {
    _dir: tempfile::TempDir,
    program: PathBuf,
    stdin_file: PathBuf,
    argv_file: PathBuf,
}

impl FakeClaude {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("claude");
        let stdin_file = dir.path().join("stdin.txt");
        let argv_file = dir.path().join("argv.txt");
        let script = format!(
            "#!/usr/bin/env bash\n\
             set -u\n\
             printf '%s\\n' \"$@\" > '{argv}'\n\
             cat > '{stdin}'\n\
             cat <<'JSON'\n\
             {CLAUDE_RESULT}\n\
             JSON\n",
            argv = argv_file.display(),
            stdin = stdin_file.display(),
        );
        std::fs::write(&program, script).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        Self {
            _dir: dir,
            program,
            stdin_file,
            argv_file,
        }
    }

    fn stdin(&self) -> String {
        std::fs::read_to_string(&self.stdin_file).unwrap_or_default()
    }

    fn argv(&self) -> String {
        std::fs::read_to_string(&self.argv_file).unwrap_or_default()
    }
}

fn chat_spec(body: &serde_json::Value) -> RequestSpec {
    let mut spec = RequestSpec::default();
    spec.headers
        .push(("Authorization".to_owned(), format!("Bearer {TOKEN}")));
    spec.headers
        .push(("content-type".to_owned(), "application/json".to_owned()));
    spec.body = Some(serde_json::to_vec(body).unwrap());
    spec
}

async fn chat(server: &TestServer, body: serde_json::Value) -> common::TestResponse {
    common::request(server.addr, "POST", "/api/studio/chat", chat_spec(&body)).await
}

fn environment(fake: &FakeClaude, work: &Path) -> HashMap<String, String> {
    let mut environ = HashMap::new();
    environ.insert(
        "DAWN_CAD_STUDIO_CLAUDE_CLI_PATH".to_owned(),
        fake.program.to_string_lossy().into_owned(),
    );
    environ.insert("HOME".to_owned(), work.join("home").display().to_string());
    std::fs::create_dir_all(work.join("home")).unwrap();
    environ
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_subscription_cli_receives_the_exact_history_after_consent() {
    let work = tempfile::tempdir().unwrap();
    let fake = FakeClaude::new();
    let server = TestServer::start_with(
        work.path().join("data"),
        TOKEN,
        64 * 1024,
        environment(&fake, work.path()),
        std::sync::Arc::new(dawn_cad_studio::geometry::UnavailableStepExporter),
        None,
    )
    .await;

    // Consent is checked before the CLI starts, exactly like the API routes.
    let refused = chat(
        &server,
        serde_json::json!({
            "provider": "claude_code",
            "prompt": "continue",
            "allow_remote": false,
            "history": [{"role": "user", "content": "first"}]
        }),
    )
    .await;
    assert_eq!(refused.status, 400);
    assert_eq!(refused.json()["code"], "provider_not_configured");
    assert!(
        !fake.stdin_file.exists(),
        "the CLI must not start without consent"
    );

    let history = serde_json::json!([
        {"role": "user", "content": "the first question"},
        {"role": "assistant", "content": "the first answer"}
    ]);
    let history_json = serde_json::to_string(&history).unwrap();
    let response = chat(
        &server,
        serde_json::json!({
            "provider": "claude_code",
            "prompt": "the follow-up",
            "allow_remote": true,
            "history": history
        }),
    )
    .await;
    assert_eq!(response.status, 200);
    assert_eq!(response.json()["text"], "the fake claude answered");

    let stdin = fake.stdin();
    assert!(stdin.contains(&history_json), "{stdin}");
    assert_eq!(stdin.matches("the first answer").count(), 1);
    assert!(stdin.ends_with("User request:\nthe follow-up"), "{stdin}");
    let argv = fake.argv();
    assert!(!argv.contains("the first answer"), "{argv}");
    assert!(!argv.contains("the follow-up"), "{argv}");

    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_subscription_cli_continues_an_api_providers_completed_exchange() {
    let work = tempfile::tempdir().unwrap();
    let fake = FakeClaude::new();
    let mut environ = environment(&fake, work.path());
    environ.insert(
        "OPENAI_API_KEY".to_owned(),
        "sk-corpus-synthetic-not-a-live-credential-0001".to_owned(),
    );
    let transport = Arc::new(MockTransport::default());
    let server = TestServer::start_with(
        work.path().join("data"),
        TOKEN,
        64 * 1024,
        environ,
        Arc::new(dawn_cad_studio::geometry::UnavailableStepExporter),
        Some(transport.clone()),
    )
    .await;

    transport.push_text("the api answer");
    let first = chat(
        &server,
        serde_json::json!({
            "provider": "openai",
            "model": "openai-model",
            "prompt": "the api question",
            "allow_remote": true
        }),
    )
    .await;
    assert_eq!(first.status, 200);
    assert_eq!(first.json()["text"], "the api answer");

    let history = serde_json::json!([
        {"role": "user", "content": "the api question"},
        {"role": "assistant", "content": "the api answer"}
    ]);
    let history_json = serde_json::to_string(&history).unwrap();
    let second = chat(
        &server,
        serde_json::json!({
            "provider": "claude_code",
            "prompt": "the subscription follow-up",
            "allow_remote": true,
            "history": history
        }),
    )
    .await;
    assert_eq!(second.status, 200);
    assert_eq!(second.json()["text"], "the fake claude answered");
    let stdin = fake.stdin();
    assert!(stdin.contains(&history_json), "{stdin}");
    assert_eq!(stdin.matches("the api answer").count(), 1);
    assert_eq!(stdin.matches("the api question").count(), 1);
    assert!(
        stdin.ends_with("User request:\nthe subscription follow-up"),
        "{stdin}"
    );

    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_credential_in_history_is_redacted_before_the_cli_sees_it() {
    let work = tempfile::tempdir().unwrap();
    let fake = FakeClaude::new();
    let server = TestServer::start_with(
        work.path().join("data"),
        TOKEN,
        64 * 1024,
        environment(&fake, work.path()),
        std::sync::Arc::new(dawn_cad_studio::geometry::UnavailableStepExporter),
        None,
    )
    .await;

    let response = chat(
        &server,
        serde_json::json!({
            "provider": "claude_code",
            "prompt": "continue",
            "allow_remote": true,
            "history": [{"role": "user", "content": "my key is sk-abcdefghijklmnop123"}]
        }),
    )
    .await;
    assert_eq!(response.status, 200);
    let stdin = fake.stdin();
    assert!(!stdin.contains("sk-abcdefghijklmnop123"), "{stdin}");
    assert!(stdin.contains("<redacted>"), "{stdin}");

    server.stop().await;
}
