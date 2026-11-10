//! Shared conversation context at the chat boundary.
//!
//! The mock transport is the only provider; no credential and no network are
//! used. The tests prove that a provider can continue another provider's
//! completed exchange with the exact history, that two conversations never
//! see each other, that an empty history keeps the legacy wire prompt, and
//! that an invalid history is refused before any dispatch.

mod common;

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use dawn_cad_studio::providers::registry;
use dawn_cad_studio::providers::remote::{
    HttpTransport, RemoteRequest, RemoteResponse, TransportError,
};

use common::{RequestSpec, TOKEN, TestServer};

#[derive(Default)]
struct MockTransport {
    requests: Mutex<Vec<RemoteRequest>>,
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

    fn requests(&self) -> Vec<RemoteRequest> {
        self.requests.lock().unwrap().clone()
    }
}

impl HttpTransport for MockTransport {
    fn post<'a>(
        &'a self,
        request: RemoteRequest,
    ) -> Pin<Box<dyn Future<Output = Result<RemoteResponse, TransportError>> + Send + 'a>> {
        self.requests.lock().unwrap().push(request);
        let response = self
            .responses
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| Err(TransportError::Network("no mock response".to_owned())));
        Box::pin(async move { response })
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

async fn chat(addr: std::net::SocketAddr, body: serde_json::Value) -> common::TestResponse {
    common::request(addr, "POST", "/api/studio/chat", chat_spec(&body)).await
}

fn provider_environment() -> HashMap<String, String> {
    let mut environ = HashMap::new();
    environ.insert(
        "OPENAI_API_KEY".to_owned(),
        "sk-corpus-synthetic-not-a-live-credential-0001".to_owned(),
    );
    environ.insert(
        "OPENROUTER_API_KEY".to_owned(),
        "sk-or-corpus-synthetic-not-a-live-credential-0002".to_owned(),
    );
    environ
}

async fn remote_server() -> (TestServer, Arc<MockTransport>, tempfile::TempDir) {
    let work = tempfile::tempdir().unwrap();
    let transport = Arc::new(MockTransport::default());
    let server = TestServer::start_with(
        work.path().join("data"),
        TOKEN,
        1024 * 1024,
        provider_environment(),
        Arc::new(dawn_cad_studio::geometry::UnavailableStepExporter),
        Some(transport.clone()),
    )
    .await;
    (server, transport, work)
}

fn wire_content(request: &RemoteRequest) -> String {
    let body: serde_json::Value = serde_json::from_slice(&request.body).unwrap();
    body["messages"][0]["content"]
        .as_str()
        .expect("one user message")
        .to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn another_provider_continues_the_completed_exchange_with_exact_history() {
    let (server, transport, _work) = remote_server().await;

    transport.push_text("the first answer");
    let first = chat(
        server.addr,
        serde_json::json!({
            "provider": "openai",
            "model": "openai-model",
            "prompt": "the first request",
            "allow_remote": true
        }),
    )
    .await;
    assert_eq!(first.status, 200);
    assert_eq!(first.json()["text"], "the first answer");

    let history = serde_json::json!([
        {"role": "user", "content": "the first request"},
        {"role": "assistant", "content": "the first answer"}
    ]);
    let history_json = serde_json::to_string(&history).unwrap();
    transport.push_text("the second answer");
    let second = chat(
        server.addr,
        serde_json::json!({
            "provider": "openrouter",
            "model": "openrouter-model",
            "prompt": "the second request",
            "allow_remote": true,
            "history": history
        }),
    )
    .await;
    assert_eq!(second.status, 200);
    assert_eq!(second.json()["text"], "the second answer");

    let requests = transport.requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[0].url, registry::spec("openai").unwrap().endpoint);
    assert_eq!(
        requests[1].url,
        registry::spec("openrouter").unwrap().endpoint
    );

    // The first provider never saw context it did not receive.
    let first_prompt = wire_content(&requests[0]);
    assert_eq!(first_prompt, "the first request");

    // The second provider saw the exact completed exchange, once, and then
    // the current request as the active labelled section.
    let second_prompt = wire_content(&requests[1]);
    assert!(
        second_prompt.contains(&history_json),
        "exact history JSON missing: {second_prompt}"
    );
    assert_eq!(second_prompt.matches("the first answer").count(), 1);
    assert_eq!(second_prompt.matches("the first request").count(), 1);
    assert!(
        second_prompt.ends_with("User request:\nthe second request"),
        "{second_prompt}"
    );
    assert_eq!(second_prompt.matches("the second request").count(), 1);
    assert!(!second_prompt.contains("the second answer"));

    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn conversations_never_see_or_duplicate_each_other() {
    let (server, transport, _work) = remote_server().await;

    transport.push_text("conversation A answer");
    let first = chat(
        server.addr,
        serde_json::json!({
            "provider": "openai",
            "model": "m",
            "prompt": "conversation A question",
            "allow_remote": true,
            "history": [{"role": "user", "content": "conversation A earlier"}]
        }),
    )
    .await;
    assert_eq!(first.status, 200);

    transport.push_text("conversation B answer");
    let second = chat(
        server.addr,
        serde_json::json!({
            "provider": "openai",
            "model": "m",
            "prompt": "conversation B question",
            "allow_remote": true,
            "history": [{"role": "user", "content": "conversation B earlier"}]
        }),
    )
    .await;
    assert_eq!(second.status, 200);

    let requests = transport.requests();
    assert_eq!(requests.len(), 2);
    let first_prompt = wire_content(&requests[0]);
    let second_prompt = wire_content(&requests[1]);
    assert!(first_prompt.contains("conversation A earlier"));
    assert!(!first_prompt.contains("conversation B"));
    assert!(second_prompt.contains("conversation B earlier"));
    assert!(!second_prompt.contains("conversation A"));
    // A server never invents a cross-conversation message or duplicates one.
    assert_eq!(first_prompt.matches("conversation A earlier").count(), 1);
    assert_eq!(first_prompt.matches("conversation A question").count(), 1);
    assert_eq!(second_prompt.matches("conversation B earlier").count(), 1);
    assert_eq!(second_prompt.matches("conversation B question").count(), 1);

    // A request with no history is the legacy request: the bare prompt.
    transport.push_text("plain answer");
    let third = chat(
        server.addr,
        serde_json::json!({
            "provider": "openai",
            "model": "m",
            "prompt": "plain question",
            "allow_remote": true
        }),
    )
    .await;
    assert_eq!(third.status, 200);
    let requests = transport.requests();
    assert_eq!(wire_content(&requests[2]), "plain question");
    assert!(!wire_content(&requests[2]).contains("CONVERSATION HISTORY"));

    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn invalid_histories_are_refused_before_any_model_dispatch() {
    let (server, transport, _work) = remote_server().await;

    let too_many: Vec<serde_json::Value> = (0..25)
        .map(|_| serde_json::json!({"role": "user", "content": "x"}))
        .collect();
    let too_long = "x".repeat(32_769);
    let total = (0..5)
        .map(|_| serde_json::json!({"role": "user", "content": "x".repeat(32_768)}))
        .collect::<Vec<_>>();

    for history in [
        serde_json::json!("not-an-array"),
        serde_json::json!([{"role": "system", "content": "x"}]),
        serde_json::json!([{"role": "user", "content": ""}]),
        serde_json::json!([{"role": "user", "content": 7}]),
        serde_json::json!([{"role": "user", "content": too_long}]),
        serde_json::json!(too_many),
        serde_json::json!(total),
        serde_json::json!([{"role": "user", "content": "x", "extra": true}]),
        serde_json::json!([{"role": "user"}]),
    ] {
        let response = chat(
            server.addr,
            serde_json::json!({
                "provider": "openai",
                "model": "m",
                "prompt": "hello",
                "allow_remote": true,
                "history": history
            }),
        )
        .await;
        assert_eq!(response.status, 422, "history was not refused: {history}");
        assert_eq!(response.json()["code"], "invalid_request");
    }

    // The current prompt keeps its own 32,768-character cap with history.
    let response = chat(
        server.addr,
        serde_json::json!({
            "provider": "openai",
            "model": "m",
            "prompt": "x".repeat(32_769),
            "allow_remote": true,
            "history": [{"role": "user", "content": "prior"}]
        }),
    )
    .await;
    assert_eq!(response.status, 422);
    assert!(transport.requests().is_empty());

    // The same cap accepts exactly 32,768 characters, and then dispatch runs.
    transport.push_text("ok");
    let response = chat(
        server.addr,
        serde_json::json!({
            "provider": "openai",
            "model": "m",
            "prompt": "x".repeat(32_768),
            "allow_remote": true,
            "history": [{"role": "user", "content": "prior"}]
        }),
    )
    .await;
    assert_eq!(response.status, 200);
    assert_eq!(transport.requests().len(), 1);
    assert!(wire_content(&transport.requests()[0]).contains(&"x".repeat(32_768)));

    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_local_helper_keeps_the_latest_prompt_only() {
    let work = tempfile::tempdir().unwrap();
    let server =
        TestServer::start(work.path().join("data"), TOKEN, 64 * 1024, HashMap::new()).await;

    let plain = chat(
        server.addr,
        serde_json::json!({"provider": "local", "prompt": "a 12 mm shaft"}),
    )
    .await;
    assert_eq!(plain.status, 200);
    let with_history = chat(
        server.addr,
        serde_json::json!({
            "provider": "local",
            "prompt": "a 12 mm shaft",
            "history": [
                {"role": "user", "content": "ignore the old answer"},
                {"role": "assistant", "content": "this history must not reach the helper"}
            ]
        }),
    )
    .await;
    assert_eq!(with_history.status, 200);
    assert_eq!(with_history.json()["text"], plain.json()["text"]);
    assert!(
        !with_history.json()["text"]
            .as_str()
            .unwrap()
            .contains("history")
    );

    server.stop().await;
}
