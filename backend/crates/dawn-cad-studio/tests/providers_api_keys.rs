//! The API-key provider contract behind `/providers` and `/settings`.
//!
//! API-key providers wave (2026-11-10): the registry is the single source of
//! ids, key environment variables, endpoints, options and default models.
//! These route-level tests pin contract items 1–3 and 6 of the wave.

mod common;

use std::collections::HashMap;

use dawn_cad_studio::providers::registry;
use dawn_cad_studio::settings::{PROVIDER_ENV_VARS, SUPPORTED_CREDENTIAL_PROVIDERS};

use common::{RequestSpec, TOKEN, TestServer};

fn get() -> RequestSpec {
    let mut spec = RequestSpec::default();
    spec.headers
        .push(("Authorization".to_owned(), format!("Bearer {TOKEN}")));
    spec
}

fn post(body: serde_json::Value) -> RequestSpec {
    let mut spec = get();
    spec.headers
        .push(("content-type".to_owned(), "application/json".to_owned()));
    spec.body = Some(serde_json::to_vec(&body).unwrap());
    spec
}

fn record<'a>(body: &'a serde_json::Value, id: &str) -> &'a serde_json::Value {
    body["providers"]
        .as_array()
        .expect("providers")
        .iter()
        .find(|row| row["id"] == id)
        .unwrap_or_else(|| panic!("no provider row for {id}"))
}

fn credential<'a>(body: &'a serde_json::Value, provider: &str) -> &'a serde_json::Value {
    body["credentials"]
        .as_array()
        .expect("credentials")
        .iter()
        .find(|row| row["provider"] == provider)
        .unwrap_or_else(|| panic!("no credential row for {provider}"))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_providers_route_publishes_the_registry_contract() {
    let work = tempfile::tempdir().unwrap();
    let mut environ = HashMap::new();
    environ.insert(
        "OPENAI_API_KEY".to_owned(),
        "sk-env-synthetic-not-a-live-credential".to_owned(),
    );
    let server = TestServer::start(work.path().join("data"), TOKEN, 16_384, environ).await;

    let response = common::request(server.addr, "GET", "/api/studio/providers", get()).await;
    assert_eq!(response.status, 200, "{}", response.body_text());
    let body = response.json();
    let rows = body["providers"].as_array().unwrap();
    let ids: Vec<&str> = rows.iter().map(|row| row["id"].as_str().unwrap()).collect();
    assert_eq!(ids, registry::PROVIDER_IDS.as_slice());
    assert_eq!(ids.len(), 23);
    assert!(
        !ids.iter().any(|id| {
            ["codex", "codex_cli", "claude_code", "opencode_cli", "dsh"].contains(id)
        })
    );

    for row in rows {
        let id = row["id"].as_str().unwrap();
        let spec = registry::spec(id).unwrap();
        assert_eq!(row["name"], spec.name);
        assert_eq!(row["kind"], spec.kind.as_str());
        let expected_configured = spec.kind != registry::ProviderKind::ApiKey || id == "openai";
        assert_eq!(row["configured"], expected_configured, "{id}");
        assert!(row["available"].is_null());
        assert!(row["reason"].is_null());
        assert_eq!(row["key_env"], serde_json::json!(spec.key_env));
        assert_eq!(row["key_url"], serde_json::json!(spec.key_url));
        assert_eq!(row["default_model"], serde_json::json!(spec.default_model));
        assert_eq!(row["options"].as_array().unwrap().len(), spec.options.len());
    }

    let openai = record(&body, "openai");
    assert_eq!(openai["kind"], "api_key");
    assert_eq!(openai["source"], "environment");
    assert_eq!(openai["key_env"], "OPENAI_API_KEY");
    assert_eq!(openai["key_url"], "https://platform.openai.com/api-keys");
    assert_eq!(openai["default_model"], "gpt-5-mini");
    assert_eq!(openai["options"], serde_json::json!([]));

    let anthropic = record(&body, "anthropic");
    assert_eq!(anthropic["kind"], "api_key");
    assert_eq!(anthropic["source"], serde_json::Value::Null);
    assert_eq!(anthropic["key_env"], "ANTHROPIC_API_KEY");
    assert_eq!(anthropic["default_model"], "claude-sonnet-4-5");

    let bedrock = record(&body, "bedrock");
    assert_eq!(bedrock["options"][0]["name"], "region");
    assert_eq!(bedrock["options"][0]["value"], "us-east-1");
    assert_eq!(bedrock["options"][0]["required"], false);
    assert_eq!(
        bedrock["default_model"],
        "anthropic.claude-sonnet-4-5-20250929-v1:0"
    );

    let azure = record(&body, "azure_openai");
    assert_eq!(azure["options"][0]["name"], "resource");
    assert_eq!(azure["options"][0]["required"], true);
    assert!(azure["options"][0]["value"].is_null());

    let ollama = record(&body, "ollama");
    assert_eq!(ollama["kind"], "local");
    assert_eq!(ollama["configured"], true);
    assert_eq!(ollama["source"], serde_json::Value::Null);
    assert_eq!(ollama["options"][0]["value"], "http://127.0.0.1:11434");

    let helper = record(&body, "local");
    assert_eq!(helper["kind"], "builtin");
    assert_eq!(helper["configured"], true);
    assert!(helper["key_env"].is_null());
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn settings_reports_one_credential_per_api_key_provider_and_offline() {
    let work = tempfile::tempdir().unwrap();
    let server = TestServer::start(work.path().join("data"), TOKEN, 16_384, HashMap::new()).await;

    let response = common::request(server.addr, "GET", "/api/studio/settings", get()).await;
    assert_eq!(response.status, 200, "{}", response.body_text());
    let body = response.json();
    let rows = body["credentials"].as_array().unwrap();
    assert_eq!(rows.len(), SUPPORTED_CREDENTIAL_PROVIDERS.len());
    let providers: Vec<&str> = rows
        .iter()
        .map(|row| row["provider"].as_str().unwrap())
        .collect();
    assert_eq!(providers, SUPPORTED_CREDENTIAL_PROVIDERS.as_slice());
    for row in rows {
        assert_eq!(row["source"], "none");
        assert_eq!(row["configured"], false);
        assert!(
            PROVIDER_ENV_VARS
                .iter()
                .any(
                    |(provider, env)| Some(*provider) == row["provider"].as_str()
                        && Some(*env) == row["env_var"].as_str()
                )
        );
    }
    assert_eq!(body["offline"], true);
    assert_eq!(body["providers"].as_array().unwrap().len(), 23);
    // Local providers are configured but do not change `offline`.
    assert_eq!(record(&body, "ollama")["configured"], true);
    assert_eq!(record(&body, "local")["configured"], true);

    // A stored API key clears `offline`; clearing it returns to offline.
    let response = common::request(
        server.addr,
        "POST",
        "/api/studio/settings",
        post(serde_json::json!({"provider": "deepseek", "api_key": "sk-synthetic-not-a-live-credential"}),
        ),
    )
    .await;
    assert_eq!(response.status, 200, "{}", response.body_text());
    assert_eq!(credential(&response.json(), "deepseek")["source"], "stored");
    assert_eq!(credential(&response.json(), "deepseek")["configured"], true);
    assert_eq!(response.json()["offline"], false);

    let response = common::request(
        server.addr,
        "POST",
        "/api/studio/settings",
        post(serde_json::json!({"provider": "deepseek", "api_key": null})),
    )
    .await;
    assert_eq!(response.status, 200, "{}", response.body_text());
    assert_eq!(credential(&response.json(), "deepseek")["source"], "none");
    assert_eq!(response.json()["offline"], true);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn options_round_trip_and_old_cli_ids_are_refused() {
    let work = tempfile::tempdir().unwrap();
    let server = TestServer::start(work.path().join("data"), TOKEN, 16_384, HashMap::new()).await;

    let response = common::request(
        server.addr,
        "POST",
        "/api/studio/settings",
        post(serde_json::json!({
            "provider": "lmstudio",
            "api_key": null,
            "options": {"base_url": "http://127.0.0.1:1234"}
        })),
    )
    .await;
    assert_eq!(response.status, 200, "{}", response.body_text());
    assert_eq!(
        record(&response.json(), "lmstudio")["options"][0]["value"],
        "http://127.0.0.1:1234"
    );

    for provider in ["codex", "codex_cli", "claude_code", "opencode_cli", "dsh"] {
        let response = common::request(
            server.addr,
            "POST",
            "/api/studio/settings",
            post(serde_json::json!({"provider": provider, "api_key": "x"})),
        )
        .await;
        assert_eq!(response.status, 422, "provider {provider}");
        assert!(
            response.json()["details"][0]
                .as_str()
                .is_some_and(|detail| detail.contains("CLI provider")
                    && detail.contains("choose an API-key provider")),
            "provider {provider}: {}",
            response.body_text()
        );
    }
    server.stop().await;
}
