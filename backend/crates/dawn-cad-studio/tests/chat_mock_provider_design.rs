//! Model-authored designs through a mock OpenRouter-compatible provider and
//! the real native CAD providers.
//!
//! Every provider reply is scripted, so no credential and no network are
//! used. The design itself is compiled by the real OpenCascade adapter and,
//! on a host with `FreeCADCmd`, by the real FreeCAD subprocess. The test
//! proves the plate-with-holes prompt that used to come back as prose now
//! produces a ConstructionScript and a measured part.

#![cfg(unix)]

mod common;

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use dawn_cad_studio::geometry_backend::GeometryBackend;
use dawn_cad_studio::native_geometry::NativeGeometryBackend;
use dawn_cad_studio::providers::registry;
use dawn_cad_studio::providers::remote::{
    HttpTransport, RemoteRequest, RemoteResponse, TransportError,
};

use common::{RequestSpec, TOKEN, TestServer};

const PLATE_PROMPT: &str =
    "aluminium mounting plate 80 x 40 x 8 mm with four 6 mm through holes 8 mm from the edges";
const PLATE_VOLUME_MM3: f64 = 24_695.221_316_345;
const PLATE_AREA_MM2: f64 = 8_696.991_118;

fn plate_script() -> &'static str {
    r#"{"script":{"summary":"80 x 40 x 8 mm plate with four 6 mm through holes","components":[{"name":"plate","steps":[{"op":"sketch","plane":"XY","profile":"rectangle","width":80,"height":40},{"op":"extrude","length":8},{"op":"sketch","plane":"XY","profile":"circle","diameter":6,"x":8,"y":8},{"op":"pocket"},{"op":"sketch","plane":"XY","profile":"circle","diameter":6,"x":72,"y":8},{"op":"pocket"},{"op":"sketch","plane":"XY","profile":"circle","diameter":6,"x":72,"y":32},{"op":"pocket"},{"op":"sketch","plane":"XY","profile":"circle","diameter":6,"x":8,"y":32},{"op":"pocket"}]}]}}"#
}

fn provider_body(content: &str) -> Vec<u8> {
    serde_json::json!({
        "model": "mock-served-model",
        "choices": [{"message": {"content": content}}],
    })
    .to_string()
    .into_bytes()
}

#[derive(Default)]
struct ScriptedTransport {
    requests: Mutex<Vec<RemoteRequest>>,
    replies: Mutex<VecDeque<ScriptedReply>>,
    /// Replies chosen by a marker in the prompt, for calls that run
    /// concurrently and so arrive in no fixed order.
    keyed: Mutex<Vec<(String, VecDeque<String>)>>,
}

enum ScriptedReply {
    Text(String),
    Timeout,
}

impl ScriptedTransport {
    fn push(&self, reply: impl Into<String>) {
        self.replies
            .lock()
            .unwrap()
            .push_back(ScriptedReply::Text(reply.into()));
    }

    fn push_timeout(&self) {
        self.replies
            .lock()
            .unwrap()
            .push_back(ScriptedReply::Timeout);
    }

    fn requests(&self) -> Vec<RemoteRequest> {
        self.requests.lock().unwrap().clone()
    }

    fn push_keyed(&self, marker: &str, reply: impl Into<String>) {
        let mut keyed = self.keyed.lock().unwrap();
        if let Some((_, queue)) = keyed.iter_mut().find(|(key, _)| key == marker) {
            queue.push_back(reply.into());
        } else {
            keyed.push((marker.to_owned(), VecDeque::from([reply.into()])));
        }
    }

    fn keyed_reply(&self, request: &RemoteRequest) -> Option<String> {
        let content = serde_json::from_slice::<serde_json::Value>(&request.body)
            .ok()?
            .pointer("/messages/0/content")?
            .as_str()?
            .to_owned();
        let mut keyed = self.keyed.lock().unwrap();
        keyed
            .iter_mut()
            .find(|(key, _)| content.contains(key.as_str()))
            .and_then(|(_, queue)| {
                // The last reply repeats: hedged part calls ask twice.
                if queue.len() == 1 {
                    queue.front().cloned()
                } else {
                    queue.pop_front()
                }
            })
    }
}

impl HttpTransport for ScriptedTransport {
    fn post<'a>(
        &'a self,
        request: RemoteRequest,
    ) -> Pin<Box<dyn Future<Output = Result<RemoteResponse, TransportError>> + Send + 'a>> {
        let keyed = self.keyed_reply(&request);
        self.requests.lock().unwrap().push(request);
        // A keyed `KEYED_TIMEOUT` stands for a call the provider never answers.
        let reply = keyed
            .map(|text| {
                if text == KEYED_TIMEOUT {
                    ScriptedReply::Timeout
                } else {
                    ScriptedReply::Text(text)
                }
            })
            .unwrap_or_else(|| {
                self.replies
                    .lock()
                    .unwrap()
                    .pop_front()
                    .unwrap_or_else(|| ScriptedReply::Text("no scripted reply".to_owned()))
            });
        Box::pin(async move {
            let ScriptedReply::Text(reply) = reply else {
                return Err(TransportError::Timeout);
            };
            let body = provider_body(&reply);
            Ok(RemoteResponse {
                status: 200,
                reason: Some("OK".to_owned()),
                content_length: Some(body.len() as u64),
                body,
            })
        })
    }
}

/// A keyed reply that makes the scripted provider time out.
const KEYED_TIMEOUT: &str = "__scripted_timeout__";

fn provider_environment() -> HashMap<String, String> {
    let mut environ = HashMap::new();
    environ.insert(
        "OPENROUTER_API_KEY".to_owned(),
        "sk-or-corpus-synthetic-not-a-live-credential-0003".to_owned(),
    );
    environ
}

fn native_backend(work: &Path) -> Arc<dyn GeometryBackend> {
    let home = work.join("home");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(work.join("geometry-work")).unwrap();
    let mut environ = BTreeMap::new();
    environ.insert(
        "PATH".to_owned(),
        std::env::var("PATH").unwrap_or_else(|_| "/usr/local/bin:/usr/bin:/bin".to_owned()),
    );
    environ.insert("HOME".to_owned(), home.display().to_string());
    NativeGeometryBackend::new(
        work.join("geometry-data"),
        environ,
        64 * 1024 * 1024,
        dawn_cad_studio::geometry::default_step_exporter(),
        work.join("geometry-work"),
    )
    .expect("the native geometry backend opens in a temp directory")
}

async fn freecad_available(backend: &Arc<dyn GeometryBackend>) -> bool {
    let Ok(response) = backend.providers_cad().await else {
        return false;
    };
    let Some(document) = response.json() else {
        return false;
    };
    document["providers"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|row| row["id"] == "freecad" && row["available"] == true)
}

async fn start(
    work: &Path,
    backend: Arc<dyn GeometryBackend>,
    transport: Arc<ScriptedTransport>,
) -> TestServer {
    TestServer::start_with_backend(
        work.join("studio-data"),
        TOKEN,
        64 * 1024,
        provider_environment(),
        dawn_cad_studio::geometry::default_step_exporter(),
        Some(transport),
        backend,
    )
    .await
}

fn chat_spec(body: serde_json::Value) -> RequestSpec {
    let mut spec = RequestSpec::default();
    spec.headers
        .push(("Authorization".to_owned(), format!("Bearer {TOKEN}")));
    spec.headers
        .push(("content-type".to_owned(), "application/json".to_owned()));
    spec.body = Some(serde_json::to_vec(&body).unwrap());
    spec
}

async fn chat(server: &TestServer, cad_provider: &str) -> common::TestResponse {
    chat_with_prompt(server, cad_provider, PLATE_PROMPT).await
}

async fn chat_with_prompt(
    server: &TestServer,
    cad_provider: &str,
    prompt: &str,
) -> common::TestResponse {
    common::request(
        server.addr,
        "POST",
        "/api/studio/chat",
        chat_spec(serde_json::json!({
            "provider": "openrouter",
            "model": "minimax/minimax-m3.1-flash:free",
            "prompt": prompt,
            "allow_remote": true,
            "cad_provider": cad_provider,
        })),
    )
    .await
}

async fn chat_with_history(
    server: &TestServer,
    cad_provider: &str,
    prompt: &str,
    history: serde_json::Value,
) -> common::TestResponse {
    common::request(
        server.addr,
        "POST",
        "/api/studio/chat",
        chat_spec(serde_json::json!({
            "provider": "openrouter",
            "model": "minimax/minimax-m3.1-flash:free",
            "prompt": prompt,
            "allow_remote": true,
            "cad_provider": cad_provider,
            "history": history,
        })),
    )
    .await
}

fn wire_content(request: &dawn_cad_studio::providers::remote::RemoteRequest) -> String {
    let body: serde_json::Value = serde_json::from_slice(&request.body).unwrap();
    body["messages"][0]["content"].as_str().unwrap().to_owned()
}

fn stepped_post_script() -> &'static str {
    r#"{"script":{"summary":"stepped 30/20 mm round post, 40 and 25 mm long","components":[{"name":"post","steps":[{"op":"sketch","plane":"XY","profile":"rectangle","width":15,"height":40},{"op":"revolve","angle":360},{"op":"sketch","plane":"XY","profile":"rectangle","width":10,"height":25,"y":40},{"op":"revolve","angle":360}]}]}}"#
}

/// The instruction's second worked example: an upright stepped post with a
/// cross hole, the shapes added on 2026-11-11.
fn instruction_example(index: usize) -> String {
    let instruction = dawn_cad_studio::chat_design::DESIGN_INTENT_INSTRUCTION;
    let mut rest = instruction;
    let mut found = Vec::new();
    while let Some(opening) = rest.find("```json\n") {
        let body = &rest[opening + "```json\n".len()..];
        let closing = body.find("\n```").expect("a closed example fence");
        found.push(body[..closing].to_owned());
        rest = &body[closing + 4..];
    }
    found.remove(index)
}

fn placed_assembly_script() -> &'static str {
    r#"{"script":{"summary":"40 x 30 x 5 mm base with a 12 mm boss placed on top","components":[{"name":"base","steps":[{"op":"sketch","plane":"XY","profile":"rectangle","width":40,"height":30},{"op":"extrude","length":5}]},{"name":"boss","steps":[{"op":"sketch","plane":"XY","profile":"circle","diameter":12},{"op":"extrude","length":10}]}],"assembly":[{"op":"place","component":"base"},{"op":"place","component":"boss","x":20,"y":15,"z":5}]}}"#
}

fn assert_plate_measurement(design: &serde_json::Value, provider: &str) {
    assert_eq!(design["provider"], provider);
    assert_eq!(design["verified"], true);
    assert_eq!(design["measured"]["solid_count"], 1);
    let volume = design["measured"]["volume_mm3"]
        .as_f64()
        .unwrap_or_default();
    assert!(
        (volume - PLATE_VOLUME_MM3).abs() < 1e-3,
        "{provider} volume {volume} does not match the 80 x 40 x 8 plate with four 6 mm holes"
    );
    let area = design["measured"]["surface_area_mm2"]
        .as_f64()
        .unwrap_or_default();
    assert!(
        (area - PLATE_AREA_MM2).abs() < 1e-2,
        "{provider} surface area {area} does not match the plate"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_model_authored_plate_builds_on_opencascade_and_freecad() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let freecad = freecad_available(&backend).await;
    let transport = Arc::new(ScriptedTransport::default());
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    transport.push(plate_script());
    let response = chat(&server, "opencascade").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    assert_plate_measurement(&document["design"], "opencascade");
    let text = document["text"].as_str().unwrap_or_default();
    assert!(text.contains("Measured volume 24695.221"), "{text}");
    assert!(text.contains("B-Rep verified"), "{text}");
    assert!(!text.contains("No part was built"), "{text}");

    if freecad {
        transport.push(plate_script());
        let response = chat(&server, "freecad").await;
        assert_eq!(response.status, 200);
        let document = response.json();
        assert_plate_measurement(&document["design"], "freecad");
        assert_eq!(document["design"]["measured_by"], "FreeCAD");
        let text = document["text"].as_str().unwrap_or_default();
        assert!(text.contains("Measured volume 24695.221"), "{text}");
        assert!(text.contains("measured by FreeCAD"), "{text}");
    } else {
        eprintln!(
            "FreeCADCmd is not available on this host: the real FreeCAD half of the \
             model-authored plate test is skipped loudly"
        );
    }

    let requests = transport.requests();
    assert_eq!(requests.len(), if freecad { 2 } else { 1 });
    for request in &requests {
        assert_eq!(request.url, registry::spec("openrouter").unwrap().endpoint);
        let body = String::from_utf8(request.body.clone()).unwrap();
        assert!(
            body.contains("When no template matches, author a ConstructionScript"),
            "{body}"
        );
        assert!(
            body.contains("a rectangle's x/y is its lower-left corner"),
            "{body}"
        );
        assert!(
            body.contains("Every pocket must cut into material that its own component already has"),
            "{body}"
        );
        assert!(
            body.contains("A design may use up to 500 steps in total across up to 64 components"),
            "{body}"
        );
        assert!(body.contains("DesignIntent JSON Schema"), "{body}");
        assert!(body.contains("80 x 40 x 8 mm"), "{body}");
    }
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_invalid_reply_is_repaired_with_the_failing_field_schema() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(
        r#"{"template":{"template":"l_bracket","width":-3,"depth":45,"height":40,"wall":8}}"#,
    );
    transport.push(plate_script());
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat(&server, "opencascade").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    assert_plate_measurement(&document["design"], "opencascade");

    let requests = transport.requests();
    assert_eq!(requests.len(), 2, "exactly one repair round-trip");
    let repair = String::from_utf8(requests[1].body.clone()).unwrap();
    assert!(repair.contains("could not be validated"), "{repair}");
    assert!(repair.contains("template.l_bracket.width"), "{repair}");
    assert!(
        repair.contains("Schema for template.l_bracket.width"),
        "{repair}"
    );
    assert!(repair.contains("exclusiveMinimum"), "{repair}");
    assert!(
        repair.contains("Keep every value the user stated"),
        "{repair}"
    );
    // Every model call is stateless: the repair call must see the same
    // instruction, the same full schema and its OWN previous JSON, or it
    // re-authors the design blind.
    assert!(
        repair.contains("When no template matches, author a ConstructionScript"),
        "{repair}"
    );
    assert!(repair.contains("Worked examples"), "{repair}");
    assert!(repair.contains("DesignIntent JSON Schema:"), "{repair}");
    assert!(
        repair.contains("The JSON block you sent:"),
        "the repair prompt carries the JSON the model itself sent: {repair}"
    );
    assert!(
        repair.contains(r#"{\"template\":{\"template\":\"l_bracket\",\"width\":-3"#),
        "the repair prompt carries the model's own previous JSON: {repair}"
    );
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn design_and_validation_repair_calls_carry_the_same_history() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(
        r#"{"template":{"template":"l_bracket","width":-3,"depth":45,"height":40,"wall":8}}"#,
    );
    transport.push(plate_script());
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let history = serde_json::json!([
        {"role": "user", "content": "an earlier plate request"},
        {"role": "assistant", "content": "an earlier accepted plate answer"}
    ]);
    let history_json = serde_json::to_string(&history).unwrap();
    let response = chat_with_history(&server, "opencascade", PLATE_PROMPT, history).await;
    assert_eq!(response.status, 200);
    let document = response.json();
    assert_plate_measurement(&document["design"], "opencascade");

    let requests = transport.requests();
    assert_eq!(
        requests.len(),
        2,
        "the first call and one validation repair"
    );
    for (index, request) in requests.iter().enumerate() {
        let prompt = wire_content(request);
        assert_eq!(
            prompt.matches("an earlier accepted plate answer").count(),
            1,
            "call {index} duplicates or loses the history: {prompt}"
        );
        assert!(
            prompt.contains(&history_json),
            "call {index} does not carry the exact history JSON: {prompt}"
        );
        assert!(
            prompt.ends_with(&format!("User request:\n{PLATE_PROMPT}")),
            "call {index} does not keep the latest prompt active: {prompt}"
        );
        assert_eq!(
            prompt.matches(PLATE_PROMPT).count(),
            1,
            "call {index} duplicating the current prompt: {prompt}"
        );
    }
    let repair = wire_content(&requests[1]);
    assert!(repair.contains("could not be validated"), "{repair}");
    assert!(repair.contains("The JSON block you sent:"), "{repair}");
    assert!(
        repair.contains("When no template matches, author a ConstructionScript"),
        "{repair}"
    );

    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn invalid_twice_says_no_part_was_built() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(r#"{"template": 3}"#);
    transport.push(r#"{"script": {"components": []}}"#);
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat(&server, "opencascade").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    assert!(
        document["design"].is_null(),
        "an invalid output must not produce a design: {document}"
    );
    let text = document["text"].as_str().unwrap_or_default();
    assert!(text.contains("No part was built"), "{text}");
    assert!(text.contains("after one repair attempt"), "{text}");
    // BOTH errors are named: the user sees what went wrong the first time
    // too, not only what went wrong the second time.
    assert!(
        text.contains(
            "the first reply was not a valid design (template: Input should be a valid \
             dictionary or object to extract fields from)"
        ),
        "{text}"
    );
    assert!(
        text.contains(
            "and the reply after one repair attempt was not a valid design either \
             (script.summary: Field required;"
        ),
        "{text}"
    );
    assert!(!text.contains("Measured volume"), "{text}");
    assert_eq!(transport.requests().len(), 2);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_repair_that_asks_for_values_is_not_an_error() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(r#"{"template": 3}"#);
    transport.push("What is the wall thickness?");
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat(&server, "opencascade").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    assert!(document["design"].is_null(), "{document}");
    let text = document["text"].as_str().unwrap_or_default();
    // A question back to the user is the conversation continuing: plain
    // prose, with no build-failure wording.
    assert!(text.contains("What is the wall thickness?"), "{text}");
    assert!(!text.contains("No part was built"), "{text}");
    assert!(!text.contains("not a valid design"), "{text}");
    assert_eq!(transport.requests().len(), 2);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_instruction_revolve_and_assembly_examples_build() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(stepped_post_script());
    transport.push(placed_assembly_script());
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat_with_prompt(&server, "opencascade", "a stepped round post").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    let design = &document["design"];
    assert_eq!(design["provider"], "opencascade");
    assert_eq!(design["verified"], true);
    assert_eq!(design["measured"]["solid_count"], 1);
    let volume = design["measured"]["volume_mm3"]
        .as_f64()
        .unwrap_or_default();
    let expected = 11_500.0 * std::f64::consts::PI;
    assert!(
        (volume - expected).abs() < 1e-3,
        "the 30/20 stepped post volume {volume} is not {expected}"
    );

    let response = chat_with_prompt(&server, "opencascade", "a base with a boss on top").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    let design = &document["design"];
    assert_eq!(design["provider"], "opencascade");
    assert_eq!(design["verified"], true);
    assert_eq!(
        design["measured"]["solid_count"], 2,
        "the placed assembly has two occurrences"
    );
    let volume = design["measured"]["volume_mm3"]
        .as_f64()
        .unwrap_or_default();
    let expected = 6_000.0 + 360.0 * std::f64::consts::PI;
    assert!(
        (volume - expected).abs() < 1e-3,
        "the placed base and boss volume {volume} is not {expected}"
    );

    // The instruction's own upright post: an XZ revolve standing along Z,
    // with a 6 mm cross hole through its 20 mm top step.
    transport.push(instruction_example(1));
    let response = chat_with_prompt(&server, "opencascade", "an upright stepped post").await;
    assert_eq!(response.status, 200);
    let design = &response.json()["design"];
    assert_eq!(design["verified"], true);
    let size: Vec<f64> = design["measured"]["size_mm"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| (value.as_f64().unwrap() * 1_000.0).round() / 1_000.0)
        .collect();
    assert_eq!(size, vec![30.0, 30.0, 65.0], "the post stands up along Z");
    let volume = design["measured"]["volume_mm3"]
        .as_f64()
        .unwrap_or_default();
    let expected = 11_500.0 * std::f64::consts::PI;
    let hole_bound = std::f64::consts::PI * 9.0 * 20.0;
    assert!(
        volume < expected - 1.0 && volume > expected - hole_bound,
        "the cross-holed upright post volume {volume} is not just under {expected}"
    );

    server.stop().await;
}

async fn plain_chat(server: &TestServer, prompt: &str) -> common::TestResponse {
    common::request(
        server.addr,
        "POST",
        "/api/studio/chat",
        chat_spec(serde_json::json!({
            "provider": "openrouter",
            "model": "minimax/minimax-m3.1-flash:free",
            "prompt": prompt,
            "allow_remote": true,
        })),
    )
    .await
}

fn journal_spec() -> RequestSpec {
    let mut spec = RequestSpec::default();
    spec.headers
        .push(("Authorization".to_owned(), format!("Bearer {TOKEN}")));
    spec
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn design_turns_and_their_repair_carry_the_180_second_budget() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(r#"{"template": 3}"#);
    transport.push(plate_script());
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat(&server, "opencascade").await;
    assert_eq!(response.status, 200);
    assert_plate_measurement(&response.json()["design"], "opencascade");

    let requests = transport.requests();
    assert_eq!(requests.len(), 2, "the first call and the repair call");
    for request in &requests {
        assert_eq!(
            request.timeout,
            std::time::Duration::from_secs(180),
            "every remote design call must carry the 180 s design budget"
        );
    }

    // A plain chat keeps the 120 s budget exactly.
    transport.push("plain reply");
    let response = plain_chat(&server, "What is a STEP file?").await;
    assert_eq!(response.status, 200);
    let requests = transport.requests();
    assert_eq!(requests.len(), 3);
    assert_eq!(
        requests[2].timeout,
        std::time::Duration::from_secs(120),
        "a plain chat must keep the 120 s budget"
    );
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_timed_out_design_turn_is_journalled_once_with_its_code() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push_timeout();
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat(&server, "opencascade").await;
    assert_eq!(response.status, 504);
    assert_eq!(
        response.body_text(),
        "{\"code\":\"provider_timeout\",\"details\":[\"the provider request exceeded its \
         bounded timeout\"],\"message\":\"the chat provider exceeded its bounded timeout\"}"
    );

    let page = common::request(
        server.addr,
        "GET",
        "/api/studio/journal?after=0&limit=50",
        journal_spec(),
    )
    .await;
    assert_eq!(page.status, 200);
    let document = page.json();
    let events = document["events"].as_array().expect("journal events");
    let turns: Vec<&serde_json::Value> = events
        .iter()
        .filter(|event| event["event_type"] == "chat.turn")
        .collect();
    assert_eq!(
        turns.len(),
        1,
        "a failed design turn is journalled exactly once: {events:?}"
    );
    let payload = &turns[0]["payload"];
    assert_eq!(payload["provider"], "openrouter");
    assert_eq!(payload["offline"], false);
    assert_eq!(payload["design_requested"], true);
    assert_eq!(payload["design_id"], serde_json::Value::Null);
    assert_eq!(payload["cad_provider"], "opencascade");
    assert_eq!(payload["missing"], serde_json::json!([]));
    assert_eq!(payload["failure"], "provider_timeout");
    assert_eq!(
        payload["prompt_chars"],
        serde_json::json!(PLATE_PROMPT.chars().count())
    );
    assert_eq!(
        payload["prompt_sha256"].as_str().map(str::len),
        Some(64),
        "the payload carries the prompt digest, never the prompt"
    );
    assert!(
        payload.get("prompt").is_none(),
        "the prompt is never journalled"
    );
    assert_eq!(
        transport.requests().len(),
        1,
        "the turn stopped at the first timing-out call"
    );
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_missing_dimension_question_is_not_repaired() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push("What is the plate thickness and the hole diameter?");
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat(&server, "opencascade").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    assert!(document["design"].is_null(), "{document}");
    let text = document["text"].as_str().unwrap_or_default();
    assert!(text.contains("What is the plate thickness"), "{text}");
    assert!(!text.contains("No part was built"), "{text}");
    assert!(!text.contains("after one repair attempt"), "{text}");
    assert_eq!(
        transport.requests().len(),
        1,
        "a question for missing values must not spend a repair turn"
    );
    server.stop().await;
}

/// A plate with one hole sketched entirely outside the plate: the build
/// succeeds, but the cut removed no material, so the design is not verified.
fn ineffective_cut_script() -> &'static str {
    r#"{"script":{"summary":"80 x 40 x 8 mm plate with one 6 mm hole outside the plate","components":[{"name":"plate","steps":[{"op":"sketch","plane":"XY","profile":"rectangle","width":80,"height":40},{"op":"extrude","length":8},{"op":"sketch","plane":"XY","profile":"circle","diameter":6,"x":200,"y":200},{"op":"pocket"}]}]}}"#
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_unverified_build_is_repaired_with_the_build_feedback() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(ineffective_cut_script());
    transport.push(plate_script());
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let history = serde_json::json!([
        {"role": "user", "content": "the earlier plate dimensions were 80 x 40 x 8"},
        {"role": "assistant", "content": "the earlier plate was accepted"}
    ]);
    let history_json = serde_json::to_string(&history).unwrap();
    let response = chat_with_history(&server, "opencascade", PLATE_PROMPT, history).await;
    assert_eq!(response.status, 200);
    let document = response.json();
    // The second attempt is the turn's design, and it verifies.
    assert_plate_measurement(&document["design"], "opencascade");

    let text = document["text"].as_str().unwrap_or_default();
    assert!(
        text.contains("The first attempt was rejected"),
        "the text says the first attempt was rejected: {text}"
    );
    assert!(text.contains("cuts_effective"), "{text}");
    assert!(text.contains("removed no material"), "{text}");
    assert!(text.contains("B-Rep verified"), "{text}");

    let requests = transport.requests();
    assert_eq!(requests.len(), 2, "the first call and the one build repair");
    for (index, request) in requests.iter().enumerate() {
        let prompt = wire_content(request);
        assert!(
            prompt.contains(&history_json),
            "call {index} carries the exact history JSON: {prompt}"
        );
        assert!(
            prompt.ends_with(&format!("User request:\n{PLATE_PROMPT}")),
            "call {index} keeps the latest prompt active: {prompt}"
        );
        assert_eq!(prompt.matches("the earlier plate was accepted").count(), 1);
    }
    let repair = wire_content(&requests[1]);
    assert!(repair.contains("the build was rejected"), "{repair}");
    assert!(repair.contains("cuts_effective"), "{repair}");
    assert!(
        repair.contains("component 'plate': pocket at step index 3 on XY removed no material"),
        "{repair}"
    );
    assert!(repair.contains(PLATE_PROMPT), "{repair}");
    // Every model call is stateless: the repair call must still see the
    // supported subset, the plane rule and the worked examples.
    assert!(
        repair.contains("When no template matches, author a ConstructionScript"),
        "{repair}"
    );
    assert!(
        repair.contains("Never use a dimension the user did not state or accept"),
        "{repair}"
    );
    assert!(repair.contains("Worked examples"), "{repair}");
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_validation_repair_still_leaves_the_build_repair() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    // The first reply is not a valid DesignIntent, so the validation repair
    // is spent. The repair builds, but unverified, and the separate build
    // repair still gets its one call.
    transport.push(r#"{"template": 3}"#);
    transport.push(ineffective_cut_script());
    transport.push(plate_script());
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat(&server, "opencascade").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    assert_eq!(document["design"]["verified"], true, "{document}");
    let text = document["text"].as_str().unwrap_or_default();
    assert!(text.contains("The first attempt was rejected"), "{text}");
    assert_eq!(
        transport.requests().len(),
        3,
        "one design call, one validation repair and one build repair"
    );
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_unavailable_cad_provider_buys_no_build_repair() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(ineffective_cut_script());
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    // Solid Edge cannot build on Linux: the refusal is not the model's fault,
    // so the turn never spends a repair call on it.
    let response = chat(&server, "solidedge").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    assert!(document["design"].is_null(), "{document}");
    let text = document["text"].as_str().unwrap_or_default();
    assert!(text.contains("not available"), "{text}");
    assert_eq!(
        transport.requests().len(),
        1,
        "a provider that cannot build here never buys a repair call"
    );
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_repair_that_is_still_unverified_never_claims_verified() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(ineffective_cut_script());
    transport.push(ineffective_cut_script());
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat(&server, "opencascade").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    assert_eq!(
        document["design"]["verified"], false,
        "the returned design says it is not verified: {document}"
    );
    let text = document["text"].as_str().unwrap_or_default();
    assert!(text.contains("The first attempt was rejected"), "{text}");
    assert!(text.contains("B-Rep NOT verified"), "{text}");
    assert!(
        !text.contains("B-Rep verified"),
        "the text never claims a verification the design does not carry: {text}"
    );
    assert_eq!(transport.requests().len(), 2);
    server.stop().await;
}

/// A script the builder refuses: an XZ rectangle spanning x < 0 crosses the
/// Z revolution axis, so it is a contract-valid DesignIntent step that the
/// Studio OCCT compiler refuses at build time.
fn refused_script() -> &'static str {
    r#"{"script":{"summary":"a wheel crossing the revolution axis","components":[{"name":"wheel","steps":[{"op":"sketch","plane":"XZ","profile":"rectangle","width":4,"height":5,"x":-2},{"op":"revolve"}]}]}}"#
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_failed_repair_call_keeps_the_first_build() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    // The first reply builds unverified, so the turn spends its one repair
    // call on the build. The repair call itself times out.
    transport.push(ineffective_cut_script());
    transport.push_timeout();
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat(&server, "opencascade").await;
    assert_eq!(
        response.status,
        200,
        "a failed repair call is not a turn failure: {}",
        response.body_text()
    );
    let document = response.json();
    let design = &document["design"];
    assert!(
        !design.is_null(),
        "the first build was already made and must not be thrown away: {document}"
    );
    assert_eq!(
        design["verified"], false,
        "the first design says it is not verified: {document}"
    );
    let design_id = design["design_id"].as_str().unwrap_or_default().to_owned();

    let text = document["text"].as_str().unwrap_or_default();
    assert!(text.contains("The first attempt was rejected"), "{text}");
    assert!(text.contains("cuts_effective"), "{text}");
    assert!(text.contains("removed no material"), "{text}");
    assert!(
        text.contains("the repair attempt failed: provider_timeout"),
        "the turn says why the repair did not happen: {text}"
    );
    assert!(text.contains("B-Rep NOT verified"), "{text}");
    assert!(
        !text.contains("B-Rep verified"),
        "the text never claims a verification the design does not carry: {text}"
    );

    // The turn is journalled exactly once, and it points at the first design.
    let page = common::request(
        server.addr,
        "GET",
        "/api/studio/journal?after=0&limit=50",
        journal_spec(),
    )
    .await;
    assert_eq!(page.status, 200);
    let events = page.json();
    let turns: Vec<&serde_json::Value> = events["events"]
        .as_array()
        .expect("journal events")
        .iter()
        .filter(|event| event["event_type"] == "chat.turn")
        .collect();
    assert_eq!(
        turns.len(),
        1,
        "the turn is journalled exactly once: {events:?}"
    );
    assert_eq!(
        turns[0]["payload"]["design_id"],
        serde_json::json!(design_id)
    );
    assert_eq!(
        transport.requests().len(),
        2,
        "the turn stopped at the timing-out repair call"
    );
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_failed_repair_call_after_a_refusal_says_no_part_was_built() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    // The first script is refused by the builder, so the turn spends its one
    // repair call on the build. The repair call itself times out.
    transport.push(refused_script());
    transport.push_timeout();
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat(&server, "opencascade").await;
    assert_eq!(
        response.status,
        200,
        "a failed repair call is not a turn failure: {}",
        response.body_text()
    );
    let document = response.json();
    assert!(
        document["design"].is_null(),
        "a refused script never built a part: {document}"
    );
    let text = document["text"].as_str().unwrap_or_default();
    assert!(text.contains("The first attempt was rejected"), "{text}");
    assert!(text.contains("the builder refused the script"), "{text}");
    assert!(
        text.contains("the repair attempt failed: provider_timeout"),
        "the turn says why the repair did not happen: {text}"
    );
    assert!(text.contains("No part was built"), "{text}");
    assert_eq!(transport.requests().len(), 2);
    server.stop().await;
}

/// The 200 x 200 x 5 mm plate with a 10 x 10 grid of Ø3 through holes.
///
/// The design JSON is longer than the 4 096-character display bound, which is
/// exactly the reply the old provider truncation cut mid-object.
fn hundred_hole_plate_script() -> String {
    let mut steps = String::from(
        r#"{"op":"sketch","plane":"XY","profile":"rectangle","width":200,"height":200},{"op":"extrude","length":5}"#,
    );
    for row in 0..10 {
        for column in 0..10 {
            let x = 20 + 16 * column;
            let y = 20 + 16 * row;
            steps.push_str(&format!(
                r#",{{"op":"sketch","plane":"XY","profile":"circle","diameter":3,"x":{x},"y":{y}}},{{"op":"pocket"}}"#
            ));
        }
    }
    format!(
        r#"{{"script":{{"summary":"200 x 200 x 5 mm plate with a 10 x 10 grid of 3 mm through holes","components":[{{"name":"plate","steps":[{steps}]}}]}}}}"#
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_design_longer_than_the_display_bound_still_builds() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let design = hundred_hole_plate_script();
    assert!(design.len() > 6_000, "{}", design.len());
    transport.push(format!(
        "Here is the plate. It has a 10 x 10 grid of through holes.\n\n```json\n{design}\n```"
    ));

    let response = chat(&server, "opencascade").await;
    assert_eq!(response.status, 200, "{}", response.body_text());
    let document = response.json();
    let design_row = &document["design"];
    assert_eq!(design_row["verified"], true, "{design_row}");
    let volume = design_row["measured"]["volume_mm3"]
        .as_f64()
        .unwrap_or_default();
    let expected = 200.0 * 200.0 * 5.0 - 100.0 * std::f64::consts::PI * 1.5 * 1.5 * 5.0;
    assert!(
        (volume - expected).abs() < 1e-3,
        "the 100-hole plate volume is {volume}, expected {expected}"
    );
    let text = document["text"].as_str().unwrap_or_default();
    assert!(
        text.chars().count() <= 4_096,
        "the displayed text is {} characters",
        text.chars().count()
    );
    assert!(text.contains("Here is the plate"), "{text}");
    assert!(!text.contains("```json"), "{text}");
    assert_eq!(transport.requests().len(), 1, "the reply needs no repair");
    server.stop().await;
}

fn assembly_plan_reply() -> String {
    let plan = serde_json::json!({"assembly_plan": {
        "summary": "lifting post: base, tapered column and a cross-drilled screw",
        "parts": [
            {"name": "base", "spec": "120 mm round base, 10 mm thick, 20 mm centre bore",
             "features": ["hole"], "place": {"at": [0, 0, 0]}},
            {"name": "column", "spec": "tapered column 60 mm at the foot to 40 mm at the top, 80 mm tall, 24 mm bore",
             "features": ["taper"], "place": {"on": "base", "face": "top"}},
            {"name": "screw", "spec": "20 mm screw, 150 mm long, 8 mm cross hole 10 mm below its top",
             "features": ["cross_hole"], "place": {"on": "column", "face": "top", "inset": 100}}
        ]
    }});
    format!("Here is the plan; each part is built on its own.\n```json\n{plan}\n```")
}

fn part_reply(component: serde_json::Value) -> String {
    format!(
        "```json\n{}\n```",
        serde_json::json!({"component": component})
    )
}

#[tokio::test]
async fn an_assembly_plan_is_built_part_by_part_and_placed_from_its_connections() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(assembly_plan_reply());
    transport.push_keyed(
        "BUILD THIS PART NOW: base",
        part_reply(serde_json::json!({"name": "base", "steps": [
            {"op": "sketch", "profile": "circle", "diameter": 120},
            {"op": "extrude", "length": 10},
            {"op": "sketch", "profile": "circle", "diameter": 20},
            {"op": "pocket"}
        ]})),
    );
    transport.push_keyed(
        "BUILD THIS PART NOW: column",
        part_reply(serde_json::json!({"name": "column", "steps": [
            {"op": "sketch", "plane": "XZ", "profile": "polygon",
             "points": [[12, 0], [30, 0], [20, 80], [12, 80]]},
            {"op": "revolve"}
        ]})),
    );
    // The screw's first answer forgets the cross hole; the feature check
    // refuses it and the repair call adds it.
    let plain_screw = serde_json::json!({"name": "screw", "steps": [
        {"op": "sketch", "profile": "circle", "diameter": 20},
        {"op": "extrude", "length": 150}
    ]});
    // Both hedged first attempts get the plain screw, so the part goes to
    // the repair round.
    transport.push_keyed(
        "BUILD THIS PART NOW: screw",
        part_reply(plain_screw.clone()),
    );
    transport.push_keyed("BUILD THIS PART NOW: screw", part_reply(plain_screw));
    transport.push_keyed(
        "BUILD THIS PART NOW: screw",
        part_reply(serde_json::json!({"name": "screw", "steps": [
            {"op": "sketch", "profile": "circle", "diameter": 20},
            {"op": "extrude", "length": 150},
            {"op": "sketch", "plane": "YZ", "profile": "circle", "diameter": 8, "y": 140},
            {"op": "pocket"}
        ]})),
    );
    transport.push_keyed(REVIEW_MARKER, review_reply(r#"{"review":{"ok":true}}"#));
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat_with_prompt(&server, "opencascade", "build the lifting post").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    let text = document["text"].as_str().unwrap_or_default().to_owned();
    assert!(
        text.contains("Self-check: every part matches the plan."),
        "{text}"
    );
    let design = &document["design"];
    assert_eq!(design["verified"], true, "{text}");
    assert_eq!(design["measured"]["solid_count"], 3, "{text}");
    // base 0..10, column on its top 10..90, screw sunk 100 mm: -10..140.
    let bounds = &design["measured"]["bounds"];
    assert_eq!(
        bounds["min"][2].as_f64().map(f64::round),
        Some(-10.0),
        "{bounds}"
    );
    assert_eq!(
        bounds["max"][2].as_f64().map(f64::round),
        Some(140.0),
        "{bounds}"
    );
    let pi = std::f64::consts::PI;
    let full = pi * (35_000.0 + 80.0 / 3.0 * 1_900.0 - 11_520.0 + 15_000.0);
    let volume = design["measured"]["volume_mm3"]
        .as_f64()
        .unwrap_or_default();
    assert!(
        volume < full - 1.0 && volume > full - pi * 16.0 * 20.0,
        "the assembly volume {volume} is not just under {full}"
    );
    assert!(text.contains("Built as an assembly of 3 parts"), "{text}");
    assert!(
        text.contains("'screw' passes through a hole in 'base' with no clearance"),
        "{text}"
    );

    let requests = transport.requests();
    assert_eq!(
        requests.len(),
        7,
        // A hedge whose first attempt validates at once drops the second
        // before it is sent (base, column); the screw's two attempts both fail.
        "one plan, base, column, two screw attempts, one part repair and one self-check"
    );
    let repair = requests
        .iter()
        .map(wire_content)
        .find(|content| content.contains("YOUR PREVIOUS ANSWER FOR THIS PART WAS REFUSED"))
        .expect("the screw is repaired");
    assert!(repair.contains("cross hole"), "{repair}");
    assert!(repair.contains("BUILD THIS PART NOW: screw"));
    server.stop().await;
}

#[tokio::test]
async fn an_assembly_part_that_cannot_be_authored_is_missing_from_the_build() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(assembly_plan_reply());
    // The base bore clears the screw, so the self-check after the retry has
    // no measured collision to send back.
    transport.push_keyed(
        "BUILD THIS PART NOW: base",
        part_reply(serde_json::json!({"name": "base", "steps": [
            {"op": "sketch", "profile": "circle", "diameter": 30},
            {"op": "extrude", "length": 10},
            {"op": "sketch", "profile": "circle", "diameter": 22},
            {"op": "pocket"}
        ]})),
    );
    transport.push_keyed(
        "BUILD THIS PART NOW: column",
        part_reply(serde_json::json!({"name": "column", "steps": [
            {"op": "sketch", "plane": "XZ", "profile": "polygon",
             "points": [[12, 0], [30, 0], [20, 80], [12, 80]]},
            {"op": "revolve"}
        ]})),
    );
    transport.push_keyed(
        "BUILD THIS PART NOW: screw",
        "I need the screw's thread pitch.",
    );
    transport.push_keyed(
        "BUILD THIS PART NOW: screw",
        "I still need the thread pitch.",
    );
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat_with_prompt(&server, "opencascade", "build the lifting post").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    assert!(document["design"].is_object());
    let text = document["text"].as_str().unwrap_or_default();
    assert!(
        text.contains("Built 2 of 3 parts; missing: screw"),
        "{text}"
    );
    assert_eq!(document["missing_parts"][0]["name"], "screw");

    // The plan is stored with the partial design, so the missing part can be
    // retried alone: only the screw is asked for, and the full design returns.
    let partial = document["design"]["design_id"].as_str().unwrap().to_owned();
    let plan_file = work
        .path()
        .join("studio-data/plans")
        .join(format!("{partial}.json"));
    assert!(plan_file.exists(), "the plan is stored with the design");
    transport.push_keyed(
        "BUILD THIS PART NOW: screw",
        part_reply(serde_json::json!({"name": "screw", "steps": [
            {"op": "sketch", "profile": "circle", "diameter": 20},
            {"op": "extrude", "length": 150},
            {"op": "sketch", "plane": "YZ", "profile": "circle", "diameter": 8, "y": 140},
            {"op": "pocket"}
        ]})),
    );
    transport.push_keyed(REVIEW_MARKER, review_reply(r#"{"review":{"ok":true}}"#));
    let before = transport.requests().len();
    let retry = |names: serde_json::Value| {
        let body = serde_json::json!({
            "provider": "openrouter",
            "model": "minimax/minimax-m3.1-flash:free",
            "prompt": "Retry the missing parts",
            "allow_remote": true,
            "cad_provider": "opencascade",
            "base_design_id": partial,
            "retry_parts": names,
        });
        common::request(server.addr, "POST", "/api/studio/chat", chat_spec(body))
    };
    let response = retry(serde_json::json!(["screw"])).await;
    assert_eq!(response.status, 200, "{}", response.body_text());
    let document = response.json();
    let text = document["text"].as_str().unwrap_or_default().to_owned();
    assert!(document["design"].is_object(), "{text}");
    assert!(document.get("missing_parts").is_none(), "{text}");
    assert!(text.contains("Built as an assembly of 3 parts"), "{text}");
    let asked: Vec<String> = transport.requests()[before..]
        .iter()
        .map(|request| String::from_utf8_lossy(&request.body).into_owned())
        .collect();
    assert!(
        asked
            .iter()
            .all(|body| !body.contains("BUILD THIS PART NOW: base")
                && !body.contains("BUILD THIS PART NOW: column")),
        "only the missing part is authored again"
    );
    assert!(
        asked
            .iter()
            .any(|body| body.contains("BUILD THIS PART NOW: screw"))
    );

    let unknown = retry(serde_json::json!(["wheel"])).await;
    assert_eq!(unknown.status, 400, "{}", unknown.body_text());
    assert!(unknown.body_text().contains("wheel"));
    std::fs::remove_file(&plan_file).unwrap();
    let no_plan = retry(serde_json::json!(["screw"])).await;
    assert_eq!(no_plan.status, 400, "{}", no_plan.body_text());
    assert!(no_plan.body_text().contains("retry_needs_plan"));
    server.stop().await;
}

#[tokio::test]
async fn a_provider_timeout_on_a_part_is_retried_without_spending_an_attempt() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(assembly_plan_reply());
    transport.push_keyed(
        "BUILD THIS PART NOW: base",
        part_reply(serde_json::json!({"name": "base", "steps": [
            {"op": "sketch", "profile": "circle", "diameter": 120},
            {"op": "extrude", "length": 10},
            {"op": "sketch", "profile": "circle", "diameter": 20},
            {"op": "pocket"}
        ]})),
    );
    transport.push_keyed(
        "BUILD THIS PART NOW: column",
        part_reply(serde_json::json!({"name": "column", "steps": [
            {"op": "sketch", "plane": "XZ", "profile": "polygon",
             "points": [[12, 0], [30, 0], [20, 80], [12, 80]]},
            {"op": "revolve"}
        ]})),
    );
    // Both hedged first calls for the screw time out at the provider; each is
    // retried after the back-off and the retry answers.
    transport.push_keyed("BUILD THIS PART NOW: screw", KEYED_TIMEOUT);
    transport.push_keyed("BUILD THIS PART NOW: screw", KEYED_TIMEOUT);
    transport.push_keyed(
        "BUILD THIS PART NOW: screw",
        part_reply(serde_json::json!({"name": "screw", "steps": [
            {"op": "sketch", "profile": "circle", "diameter": 20},
            {"op": "extrude", "length": 150},
            {"op": "sketch", "plane": "YZ", "profile": "circle", "diameter": 8, "y": 140},
            {"op": "pocket"}
        ]})),
    );
    transport.push_keyed(REVIEW_MARKER, review_reply(r#"{"review":{"ok":true}}"#));
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat_with_prompt(&server, "opencascade", "build the lifting post").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    let text = document["text"].as_str().unwrap_or_default().to_owned();
    assert!(document["design"].is_object(), "{text}");
    assert!(document.get("missing_parts").is_none(), "{text}");
    let bodies: Vec<String> = transport
        .requests()
        .iter()
        .map(|request| String::from_utf8_lossy(&request.body).into_owned())
        .collect();
    assert!(
        bodies.iter().all(|body| !body.contains("WAS REFUSED")),
        "a provider timeout is retried, never repaired as a refused answer"
    );
    assert!(
        bodies
            .iter()
            .filter(|body| body.contains("BUILD THIS PART NOW: screw"))
            .count()
            >= 3,
        "the timed-out screw calls were sent again"
    );
    server.stop().await;
}

const REVIEW_MARKER: &str = "You are Dawn CAD, checking an assembly";

fn review_reply(review: &str) -> String {
    format!("```json\n{review}\n```")
}

fn lifting_post_parts(transport: &ScriptedTransport, base_bore: f64) {
    transport.push_keyed(
        "BUILD THIS PART NOW: base",
        part_reply(serde_json::json!({"name": "base", "steps": [
            {"op": "sketch", "profile": "circle", "diameter": 120},
            {"op": "extrude", "length": 10},
            {"op": "sketch", "profile": "circle", "diameter": base_bore},
            {"op": "pocket"}
        ]})),
    );
    transport.push_keyed(
        "BUILD THIS PART NOW: column",
        part_reply(serde_json::json!({"name": "column", "steps": [
            {"op": "sketch", "plane": "XZ", "profile": "polygon",
             "points": [[12, 0], [30, 0], [20, 80], [12, 80]]},
            {"op": "revolve"}
        ]})),
    );
    transport.push_keyed(
        "BUILD THIS PART NOW: screw",
        part_reply(serde_json::json!({"name": "screw", "steps": [
            {"op": "sketch", "profile": "circle", "diameter": 20},
            {"op": "extrude", "length": 150},
            {"op": "sketch", "plane": "YZ", "profile": "circle", "diameter": 8, "y": 140},
            {"op": "pocket"}
        ]})),
    );
}

#[tokio::test]
async fn a_three_part_script_is_sent_back_for_a_plan_and_built_part_by_part() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    // The model writes one script for three parts; the turn asks for a plan.
    transport.push(
        r#"```json
{"script":{"summary":"three discs","components":[
 {"name":"a","steps":[{"op":"sketch","profile":"circle","diameter":10},{"op":"extrude","length":2}]},
 {"name":"b","steps":[{"op":"sketch","profile":"circle","diameter":10},{"op":"extrude","length":2}]},
 {"name":"c","steps":[{"op":"sketch","profile":"circle","diameter":10},{"op":"extrude","length":2}]}]}}
```"#,
    );
    transport.push(assembly_plan_reply());
    lifting_post_parts(&transport, 22.0);
    transport.push_keyed(REVIEW_MARKER, review_reply(r#"{"review":{"ok":true}}"#));
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat_with_prompt(&server, "opencascade", "build the lifting post").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    let text = document["text"].as_str().unwrap_or_default().to_owned();
    assert_eq!(document["design"]["measured"]["solid_count"], 3, "{text}");
    assert!(text.contains("Built as an assembly of 3 parts"), "{text}");
    let replan = transport
        .requests()
        .iter()
        .map(wire_content)
        .find(|content| content.contains("YOUR PREVIOUS ANSWER WROTE ONE SCRIPT FOR 3 PARTS"))
        .expect("the script is sent back for a plan");
    assert!(replan.contains("three discs"));
    server.stop().await;
}

#[tokio::test]
async fn the_self_check_rebuilds_the_part_it_names() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(assembly_plan_reply());
    // The base bore is 20 mm, the same as the screw: the self-check sends the
    // base back, and the second base has a 22 mm bore.
    lifting_post_parts(&transport, 20.0);
    transport.push_keyed(
        REVIEW_MARKER,
        review_reply(r#"{"review":{"fix":[{"part":"base","problem":"the 20 mm bore has no clearance for the 20 mm screw; make it 22 mm"}]}}"#),
    );
    transport.push_keyed(
        "BUILD THIS PART NOW: base",
        part_reply(serde_json::json!({"name": "base", "steps": [
            {"op": "sketch", "profile": "circle", "diameter": 120},
            {"op": "extrude", "length": 10},
            {"op": "sketch", "profile": "circle", "diameter": 22},
            {"op": "pocket"}
        ]})),
    );
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat_with_prompt(&server, "opencascade", "build the lifting post").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    let text = document["text"].as_str().unwrap_or_default().to_owned();
    assert_eq!(document["design"]["verified"], true, "{text}");
    assert!(
        text.contains("Self-check found: base: the 20 mm bore"),
        "{text}"
    );
    assert!(
        text.contains("Rebuilt base and built the assembly again."),
        "{text}"
    );
    assert!(
        !text.contains("with no clearance"),
        "the second build fits: {text}"
    );
    // The second base has 2 mm more bore: pi * (11^2 - 10^2) * 10 less.
    let pi = std::f64::consts::PI;
    let full = pi * (35_000.0 + 80.0 / 3.0 * 1_900.0 - 11_520.0 + 15_000.0) - pi * 210.0;
    let volume = document["design"]["measured"]["volume_mm3"]
        .as_f64()
        .unwrap_or_default();
    assert!(
        volume < full - 1.0 && volume > full - pi * 16.0 * 20.0,
        "the rebuilt assembly volume {volume} is not just under {full}"
    );
    server.stop().await;
}

#[tokio::test]
async fn a_measured_collision_is_repaired_even_when_the_review_passes() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push(assembly_plan_reply());
    // A 10 mm base bore under a 20 mm screw: the parts collide. The review
    // misses it, but the fit check measured it, so the base goes back with
    // where the screw really is.
    lifting_post_parts(&transport, 10.0);
    transport.push_keyed(REVIEW_MARKER, review_reply(r#"{"review":{"ok":true}}"#));
    transport.push_keyed(
        "BUILD THIS PART NOW: base",
        part_reply(serde_json::json!({"name": "base", "steps": [
            {"op": "sketch", "profile": "circle", "diameter": 120},
            {"op": "extrude", "length": 10},
            {"op": "sketch", "profile": "circle", "diameter": 22},
            {"op": "pocket"}
        ]})),
    );
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;

    let response = chat_with_prompt(&server, "opencascade", "build the lifting post").await;
    assert_eq!(response.status, 200);
    let document = response.json();
    let text = document["text"].as_str().unwrap_or_default().to_owned();
    assert_eq!(document["design"]["verified"], true, "{text}");
    assert!(
        text.contains("Self-check found: screw: 'base' and 'screw' overlap"),
        "{text}"
    );
    assert!(text.contains("Rebuilt"), "{text}");
    assert!(!text.contains("Self-check: every part matches"), "{text}");
    let repair = transport
        .requests()
        .iter()
        .map(wire_content)
        .find(|content| {
            content.contains("BUILD THIS PART NOW: base")
                && content.contains("In the own coordinates of 'base'")
        })
        .expect("the base is sent back with the screw's real place");
    assert!(
        repair.contains("'screw' occupies x -10.0..10.0, y -10.0..10.0, z -10.0..140.0 mm"),
        "{repair}"
    );
    server.stop().await;
}

#[tokio::test]
async fn a_screw_jack_conversation_carries_the_standard_parts() {
    let work = tempfile::tempdir().unwrap();
    let backend = native_backend(work.path());
    let transport = Arc::new(ScriptedTransport::default());
    transport.push("Which screw diameter do you want?");
    let server = start(work.path(), Arc::clone(&backend), Arc::clone(&transport)).await;
    let response = chat_with_prompt(&server, "opencascade", "I want to design a screw jack").await;
    assert_eq!(response.status, 200);
    let first = wire_content(&transport.requests()[0]);
    assert!(first.contains("STANDARD PARTS REFERENCE"));
    assert!(first.contains("7 tommy bar"));
    server.stop().await;
}
