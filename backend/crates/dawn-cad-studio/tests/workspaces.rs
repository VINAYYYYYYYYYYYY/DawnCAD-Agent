//! Workspace acceptance tests over HTTP with the real OpenCascade backend.
#![cfg(feature = "native-geometry")]
mod common;

use common::{RequestSpec, TOKEN, TestServer, empty_environ};
use dawn_cad_studio::native_geometry::NativeGeometryBackend;
use serde_json::{Value, json};
use std::sync::Arc;

async fn start(path: &std::path::Path) -> TestServer {
    let backend = NativeGeometryBackend::new(
        path.to_owned(),
        Default::default(),
        64 * 1024 * 1024,
        dawn_cad_studio::geometry::default_step_exporter(),
        path.join("geometry-work"),
    )
    .unwrap();
    TestServer::start_with_backend(
        path.to_owned(),
        TOKEN,
        262_144,
        empty_environ(),
        dawn_cad_studio::geometry::default_step_exporter(),
        None,
        backend as Arc<dyn dawn_cad_studio::GeometryBackend>,
    )
    .await
}

async fn post(server: &TestServer, value: Value) -> common::TestResponse {
    common::request(
        server.addr,
        "POST",
        "/api/studio/workspaces/part",
        RequestSpec {
            headers: vec![
                ("Authorization".into(), format!("Bearer {TOKEN}")),
                ("content-type".into(), "application/json".into()),
            ],
            body: Some(serde_json::to_vec(&value).unwrap()),
            chunked: None,
        },
    )
    .await
}

async fn snapshot(server: &TestServer) -> Value {
    let response = common::request(
        server.addr,
        "GET",
        "/api/studio/workspaces/part",
        RequestSpec {
            headers: vec![("Authorization".into(), format!("Bearer {TOKEN}"))],
            ..Default::default()
        },
    )
    .await;
    assert_eq!(response.status, 200);
    serde_json::from_slice(&response.body).unwrap()
}

fn proposal(revision: u64, width: f64) -> Value {
    json!({"action":"propose","expected_revision":revision,"cad_provider":"opencascade",
        "intent":{"template":{"template":"l_bracket","width":width,"depth":45,"height":40,"wall":6}}})
}

fn body(response: &common::TestResponse) -> Value {
    serde_json::from_slice(&response.body).unwrap()
}

#[tokio::test]
async fn preview_approval_edit_history_rejection_and_restart() {
    let dir = tempfile::tempdir().unwrap();
    let server = start(dir.path()).await;
    let empty = snapshot(&server).await;
    assert!(empty["model"]["design_id"].is_null());

    let response = post(&server, proposal(0, 60.0)).await;
    assert_eq!(
        response.status,
        200,
        "{}",
        String::from_utf8_lossy(&response.body)
    );
    let preview = body(&response);
    let pid = preview["workspace"]["proposal"]["id"].clone();
    let first = preview["preview"]["design_id"].clone();
    assert!(preview["workspace"]["model"]["design_id"].is_null());
    assert_eq!(preview["workspace"]["revision"], 0);
    assert!(
        !preview["workspace"]["proposal"]["model"]["features"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    let approved = post(
        &server,
        json!({"action":"approve","expected_revision":0,"proposal_id":pid}),
    )
    .await;
    assert_eq!(approved.status, 200);
    assert_eq!(body(&approved)["model"]["design_id"], first);
    assert_eq!(body(&approved)["revision"], 1);
    assert_eq!(
        post(
            &server,
            json!({"action":"approve","expected_revision":1,"proposal_id":pid})
        )
        .await
        .status,
        409
    );
    assert_eq!(post(&server, proposal(0, 70.0)).await.status, 409);

    // Negative dimensions are refused by the actual intent/CAD validator.
    let refused = post(&server, proposal(1, -60.0)).await;
    assert!(refused.status >= 400);
    assert_eq!(snapshot(&server).await["model"]["design_id"], first);

    let edited = post(
        &server,
        json!({"action":"edit_feature","expected_revision":1,
        "cad_provider":"opencascade","component_index":0,"step_index":0,"parameters":{"width":70}}),
    )
    .await;
    assert_eq!(
        edited.status,
        200,
        "{}",
        String::from_utf8_lossy(&edited.body)
    );
    let edit = body(&edited);
    assert_eq!(edit["workspace"]["model"]["design_id"], first);
    let second = edit["preview"]["design_id"].clone();
    assert_ne!(second, first);
    assert_eq!(post(&server,json!({"action":"approve","expected_revision":1,"proposal_id":edit["workspace"]["proposal"]["id"]})).await.status,200);

    let preview = body(&post(&server, proposal(2, 80.0)).await);
    let stale_pid = preview["workspace"]["proposal"]["id"].clone();
    let undo = post(&server, json!({"action":"undo","expected_revision":2})).await;
    assert_eq!(undo.status, 200);
    assert_eq!(body(&undo)["model"]["design_id"], first);
    assert_eq!(body(&undo)["proposal"]["status"], "stale");
    assert_eq!(
        post(
            &server,
            json!({"action":"approve","expected_revision":3,"proposal_id":stale_pid})
        )
        .await
        .status,
        409
    );
    let redo = post(&server, json!({"action":"redo","expected_revision":3})).await;
    assert_eq!(redo.status, 200);
    assert_eq!(body(&redo)["model"]["design_id"], second);

    let preview = body(&post(&server, proposal(4, 90.0)).await);
    let rejected = post(&server,json!({"action":"reject","expected_revision":4,"proposal_id":preview["workspace"]["proposal"]["id"]})).await;
    assert_eq!(rejected.status, 200);
    assert_eq!(body(&rejected)["model"]["design_id"], second);
    assert_eq!(body(&rejected)["revision"], 4);
    drop(server);
    let restarted = start(dir.path()).await;
    let saved = snapshot(&restarted).await;
    assert_eq!(saved["model"]["design_id"], second);
    assert_eq!(saved["revision"], 4);
    assert_eq!(saved["history"].as_array().unwrap().len(), 4);
    assert_eq!(saved["proposal"]["status"], "rejected");
    let restored = common::request(
        restarted.addr,
        "GET",
        &format!("/api/studio/design/{}", second.as_str().unwrap()),
        RequestSpec {
            headers: vec![("Authorization".into(), format!("Bearer {TOKEN}"))],
            ..Default::default()
        },
    )
    .await;
    assert_eq!(restored.status, 200);
    assert_eq!(body(&restored)["design_id"], second);
    assert!(
        body(&restored)["view"]["positions"]
            .as_array()
            .unwrap()
            .len()
            > 0
    );
}

#[tokio::test]
async fn authentication_and_concurrent_approval() {
    let dir = tempfile::tempdir().unwrap();
    let server = start(dir.path()).await;
    let denied = common::request(
        server.addr,
        "GET",
        "/api/studio/workspaces/part",
        RequestSpec::default(),
    )
    .await;
    assert_eq!(denied.status, 401);
    let preview = body(&post(&server, proposal(0, 60.0)).await);
    let request = json!({"action":"approve","expected_revision":0,"proposal_id":preview["workspace"]["proposal"]["id"]});
    let (a, b) = tokio::join!(post(&server, request.clone()), post(&server, request));
    let mut statuses = [a.status, b.status];
    statuses.sort();
    assert_eq!(statuses, [200, 409]);
    assert_eq!(
        snapshot(&server).await["history"].as_array().unwrap().len(),
        1
    );
}

#[tokio::test]
async fn agent_builds_a_proposal_and_clarification_preserves_it() {
    let dir = tempfile::tempdir().unwrap();
    let server = start(dir.path()).await;
    let result = post(
        &server,
        json!({"action":"chat","expected_revision":0,"request":{
        "provider":"local","cad_provider":"opencascade",
        "prompt":"make me an L-bracket 60 x 45 x 40 mm with a 6 mm wall"}}),
    )
    .await;
    assert_eq!(
        result.status,
        200,
        "{}",
        String::from_utf8_lossy(&result.body)
    );
    let built = body(&result);
    assert!(built["workspace"]["model"]["design_id"].is_null());
    assert!(built["preview"]["verified"].as_bool().unwrap());
    assert!(built["chat"]["design"].is_null());
    let clarified = post(
        &server,
        json!({"action":"chat","expected_revision":0,"request":{
        "provider":"local","cad_provider":"opencascade","prompt":"make me a bracket"}}),
    )
    .await;
    assert_eq!(clarified.status, 200);
    assert!(body(&clarified)["preview"].is_null());
    assert_eq!(
        body(&clarified)["workspace"]["proposal"]["id"],
        built["workspace"]["proposal"]["id"]
    );
}
