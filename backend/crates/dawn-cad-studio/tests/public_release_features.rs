//! Integration tests for public-release Studio features:
//! * SQLite conversation & preference persistence across server restarts on different ephemeral ports;
//! * Bearer protection on client-state & storage endpoints;
//! * Storage inspection & safe binary-artifact pruning;
//! * Live SSE streaming on `POST /api/studio/chat` (`Accept: text/event-stream`);
//! * OS Keychain credential storage & automatic plaintext-file migration.

use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use dawn_cad_studio::keychain::{
    ActiveCredentialBackend, CredentialStoreMode, CredentialVault, VaultError,
};
use dawn_cad_studio::providers::remote::{
    HttpTransport, RemoteRequest, RemoteResponse, TransportError,
};
use dawn_cad_studio::settings::{
    KeyUpdate, STUDIO_SETTINGS_FILE_NAME, read_stored_settings_with_vault, write_provider_settings,
    write_provider_settings_with_vault,
};
use dawn_cad_studio::{StudioConfig, StudioService};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

const TEST_TOKEN: &str = "release-test-token-0123456789abcdef";

async fn spawn_service(
    data_dir: std::path::PathBuf,
    transport: Option<Arc<dyn HttpTransport>>,
) -> (u16, oneshot::Sender<()>, tokio::task::JoinHandle<()>) {
    let mut environ = HashMap::new();
    environ.insert("OPENAI_API_KEY".to_owned(), "sk-test-sse-key".to_owned());
    let service = StudioService::new(StudioConfig {
        data_dir: Some(data_dir),
        api_token: Some(TEST_TOKEN.to_owned()),
        environ: Some(environ),
        transport,
        ..StudioConfig::default()
    })
    .expect("service init");
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let (tx, rx) = oneshot::channel();
    let handle = tokio::spawn(async move {
        let _ = service
            .serve(listener, async {
                let _ = rx.await;
            })
            .await;
    });
    (port, tx, handle)
}

async fn http_raw(
    port: u16,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &[u8],
) -> (u16, String, String) {
    let mut stream = TcpStream::connect(("127.0.0.1", port))
        .await
        .expect("connect");
    let mut req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Length: {}\r\n",
        body.len()
    );
    for (name, value) in headers {
        req.push_str(&format!("{name}: {value}\r\n"));
    }
    req.push_str("\r\n");
    stream.write_all(req.as_bytes()).await.expect("write head");
    if !body.is_empty() {
        stream.write_all(body).await.expect("write body");
    }
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).await.expect("read");
    let text = String::from_utf8_lossy(&raw).into_owned();
    let (head, body_part) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .unwrap_or(0);
    // Decode chunked transfer encoding if present (SSE stream).
    let decoded_body = if head
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        decode_chunked(body_part)
    } else {
        body_part.to_owned()
    };
    (status, head.to_owned(), decoded_body)
}

fn decode_chunked(raw: &str) -> String {
    let mut out = String::new();
    let mut rest = raw;
    while let Some((len_line, after_len)) = rest.split_once("\r\n") {
        let size = usize::from_str_radix(len_line.trim(), 16).unwrap_or(0);
        if size == 0 {
            break;
        }
        if after_len.len() < size {
            out.push_str(after_len);
            break;
        }
        out.push_str(&after_len[..size]);
        rest = after_len[size..].strip_prefix("\r\n").unwrap_or("");
    }
    out
}

#[tokio::test]
async fn conversations_and_preferences_survive_restart_on_different_ephemeral_ports() {
    let dir = tempfile::tempdir().expect("tempdir");
    let auth = format!("Bearer {TEST_TOKEN}");

    // Launch #1 on ephemeral port A.
    let (port_a, stop_a, handle_a) = spawn_service(dir.path().to_path_buf(), None).await;

    // Unauthenticated reads must be refused.
    let (status, _, _) = http_raw(port_a, "GET", "/api/studio/conversations", &[], b"").await;
    assert_eq!(status, 401);
    let (status, _, _) = http_raw(port_a, "GET", "/api/studio/preferences", &[], b"").await;
    assert_eq!(status, 401);
    let (status, _, _) = http_raw(port_a, "GET", "/api/studio/storage", &[], b"").await;
    assert_eq!(status, 401);

    // Save a conversation and preferences on port A.
    let conv_body = json!({
        "id": "thread-01",
        "title": "Pillow block",
        "updatedAt": "2026-12-16T12:00:00Z",
        "messages": [{"id": "m1", "role": "user", "text": "Design a pillow block"}]
    })
    .to_string();
    let (status, _, body) = http_raw(
        port_a,
        "PUT",
        "/api/studio/conversations/thread-01",
        &[
            ("Authorization", &auth),
            ("Content-Type", "application/json"),
        ],
        conv_body.as_bytes(),
    )
    .await;
    assert_eq!(status, 200, "unexpected non-200 JSON chat response: {body}");

    let pref_body = json!({
        "theme": "dark",
        "cadProviderId": "freecad",
        "safetyDisclaimerAcceptedAt": "2026-12-16T12:00:00Z",
        "safetyDisclaimerVersion": "1.0"
    })
    .to_string();
    let (status, _, body) = http_raw(
        port_a,
        "PUT",
        "/api/studio/preferences",
        &[
            ("Authorization", &auth),
            ("Content-Type", "application/json"),
        ],
        pref_body.as_bytes(),
    )
    .await;
    assert_eq!(status, 200, "unexpected non-200 JSON chat response: {body}");

    let _ = stop_a.send(());
    let _ = handle_a.await;

    // Launch #2 on a fresh ephemeral port B, same data_dir.
    let (port_b, stop_b, handle_b) = spawn_service(dir.path().to_path_buf(), None).await;
    assert_ne!(port_a, port_b);

    let (status, _, body) = http_raw(
        port_b,
        "GET",
        "/api/studio/conversations",
        &[("Authorization", &auth)],
        b"",
    )
    .await;
    assert_eq!(status, 200, "unexpected non-200 JSON chat response: {body}");
    let listed: Value = serde_json::from_str(&body).expect("json");
    assert_eq!(listed["conversations"].as_array().unwrap().len(), 1);
    assert_eq!(listed["conversations"][0]["title"], json!("Pillow block"));

    let (status, _, body) = http_raw(
        port_b,
        "GET",
        "/api/studio/preferences",
        &[("Authorization", &auth)],
        b"",
    )
    .await;
    assert_eq!(status, 200, "unexpected non-200 JSON chat response: {body}");
    let prefs: Value = serde_json::from_str(&body).expect("json");
    assert_eq!(prefs["preferences"]["theme"], json!("dark"));
    assert_eq!(prefs["preferences"]["cadProviderId"], json!("freecad"));
    assert_eq!(
        prefs["preferences"]["safetyDisclaimerVersion"],
        json!("1.0")
    );

    // Storage inspection & dry-run prune work over HTTP.
    let (status, _, body) = http_raw(
        port_b,
        "GET",
        "/api/studio/storage",
        &[("Authorization", &auth)],
        b"",
    )
    .await;
    assert_eq!(status, 200, "unexpected non-200 JSON chat response: {body}");
    let storage: Value = serde_json::from_str(&body).expect("json");
    assert!(
        storage["categories"]["client_state_bytes"]
            .as_u64()
            .unwrap()
            > 0
    );
    assert_eq!(storage["credential_store"]["active_backend"], json!("file"));

    let (status, _, body) = http_raw(
        port_b,
        "POST",
        "/api/studio/storage/prune",
        &[
            ("Authorization", &auth),
            ("Content-Type", "application/json"),
        ],
        br#"{"keep_latest":10,"dry_run":true}"#,
    )
    .await;
    assert_eq!(status, 200, "unexpected non-200 JSON chat response: {body}");
    let prune: Value = serde_json::from_str(&body).expect("json");
    assert_eq!(prune["dry_run"], json!(true));
    assert_eq!(prune["journal_chain_preserved"], json!(true));

    let _ = stop_b.send(());
    let _ = handle_b.await;
}

struct FakeStreamingTransport;

impl HttpTransport for FakeStreamingTransport {
    fn post<'a>(
        &'a self,
        _request: RemoteRequest,
    ) -> Pin<Box<dyn Future<Output = Result<RemoteResponse, TransportError>> + Send + 'a>> {
        Box::pin(async move {
            dawn_cad_studio::providers::remote::emit_live_chat_event(
                dawn_cad_studio::providers::remote::LiveChatEvent::Delta("Hello ".to_owned()),
            );
            dawn_cad_studio::providers::remote::emit_live_chat_event(
                dawn_cad_studio::providers::remote::LiveChatEvent::Delta("engineer!".to_owned()),
            );
            let body = json!({
                "id": "chatcmpl-test",
                "object": "chat.completion",
                "model": "gpt-4o-mini",
                "choices": [{
                    "index": 0,
                    "finish_reason": "stop",
                    "message": {
                        "role": "assistant",
                        "content": "Hello engineer!"
                    }
                }]
            });
            Ok(RemoteResponse {
                status: 200,
                reason: Some("OK".to_owned()),
                content_length: None,
                body: serde_json::to_vec(&body).unwrap(),
            })
        })
    }
}

#[tokio::test]
async fn chat_streams_sse_events_when_requested_and_keeps_json_default() {
    let dir = tempfile::tempdir().expect("tempdir");
    let auth = format!("Bearer {TEST_TOKEN}");
    let (port, stop, handle) = spawn_service(
        dir.path().to_path_buf(),
        Some(Arc::new(FakeStreamingTransport)),
    )
    .await;

    let payload = json!({
        "provider": "openai",
        "model": "gpt-4o-mini",
        "prompt": "Say hello",
        "allow_remote": true
    })
    .to_string();

    // 1. Default JSON path remains unchanged.
    let (status, head, body) = http_raw(
        port,
        "POST",
        "/api/studio/chat",
        &[
            ("Authorization", &auth),
            ("Content-Type", "application/json"),
        ],
        payload.as_bytes(),
    )
    .await;
    assert_eq!(status, 200, "unexpected non-200 JSON chat response: {body}");
    assert!(
        head.to_ascii_lowercase()
            .contains("content-type: application/json")
    );
    let reply: Value = serde_json::from_str(&body).expect("json");
    assert_eq!(reply["text"], json!("Hello engineer!"));

    // 2. SSE streaming path emits live delta events followed by terminal done event.
    let (status, head, body) = http_raw(
        port,
        "POST",
        "/api/studio/chat",
        &[
            ("Authorization", &auth),
            ("Content-Type", "application/json"),
            ("Accept", "text/event-stream"),
        ],
        payload.as_bytes(),
    )
    .await;
    assert_eq!(status, 200, "unexpected non-200 SSE chat response: {body}");
    assert!(
        head.to_ascii_lowercase()
            .contains("content-type: text/event-stream")
    );
    assert!(
        body.contains("event: delta\ndata: {\"text\":\"Hello \"}"),
        "{body}"
    );
    assert!(
        body.contains("event: delta\ndata: {\"text\":\"engineer!\"}"),
        "{body}"
    );
    assert!(body.contains("event: done\ndata: "), "{body}");
    assert!(body.contains("\"text\":\"Hello engineer!\""), "{body}");

    let _ = stop.send(());
    let _ = handle.await;
}

struct TestVault {
    entries: Mutex<BTreeMap<(String, String), String>>,
}

impl TestVault {
    fn new() -> Self {
        Self {
            entries: Mutex::new(BTreeMap::new()),
        }
    }
}

impl CredentialVault for TestVault {
    fn backend(&self) -> ActiveCredentialBackend {
        ActiveCredentialBackend::SecretService
    }
    fn is_available(&self) -> bool {
        true
    }
    fn get(&self, scope: &str, provider: &str) -> Result<Option<String>, VaultError> {
        Ok(self
            .entries
            .lock()
            .unwrap()
            .get(&(scope.to_owned(), provider.to_owned()))
            .cloned())
    }
    fn set(&self, scope: &str, provider: &str, secret: &str) -> Result<(), VaultError> {
        self.entries
            .lock()
            .unwrap()
            .insert((scope.to_owned(), provider.to_owned()), secret.to_owned());
        Ok(())
    }
    fn delete(&self, scope: &str, provider: &str) -> Result<(), VaultError> {
        self.entries
            .lock()
            .unwrap()
            .remove(&(scope.to_owned(), provider.to_owned()));
        Ok(())
    }
}

#[test]
fn keychain_auto_mode_migrates_legacy_plaintext_keys_and_scrubs_file() {
    let dir = tempfile::tempdir().expect("tempdir");
    // Seed a legacy plaintext studio-settings.json with both a key and a provider option.
    let mut opts = BTreeMap::new();
    opts.insert("region".to_owned(), Some("us-east-1".to_owned()));
    write_provider_settings(
        dir.path(),
        "bedrock",
        KeyUpdate::Set("legacy-key-123"),
        Some(&opts),
    )
    .expect("legacy write");
    let raw_before = std::fs::read_to_string(dir.path().join(STUDIO_SETTINGS_FILE_NAME)).unwrap();
    assert!(raw_before.contains("legacy-key-123"));

    // Reading in Auto mode migrates the key into the OS vault and scrubs plaintext from disk.
    let vault = TestVault::new();
    let (settings, backend) =
        read_stored_settings_with_vault(Some(dir.path()), CredentialStoreMode::Auto, Some(&vault))
            .expect("migrated read");
    assert_eq!(backend, ActiveCredentialBackend::SecretService);
    assert_eq!(
        settings
            .keys
            .get("bedrock")
            .and_then(|v| v.to_utf8().ok())
            .as_deref(),
        Some("legacy-key-123")
    );
    assert_eq!(
        settings
            .options
            .get("bedrock")
            .and_then(|m| m.get("region"))
            .map(String::as_str),
        Some("us-east-1")
    );

    let raw_after = std::fs::read_to_string(dir.path().join(STUDIO_SETTINGS_FILE_NAME)).unwrap();
    assert!(
        !raw_after.contains("legacy-key-123"),
        "plaintext key must be scrubbed"
    );
    assert!(
        raw_after.contains("us-east-1"),
        "non-secret options must remain"
    );

    // Writing a new key in Auto mode never touches disk with plaintext.
    write_provider_settings_with_vault(
        dir.path(),
        "openai",
        KeyUpdate::Set("sk-keychain-only-999"),
        None,
        CredentialStoreMode::Auto,
        Some(&vault),
    )
    .expect("vault write");
    let raw_final = std::fs::read_to_string(dir.path().join(STUDIO_SETTINGS_FILE_NAME)).unwrap();
    assert!(!raw_final.contains("sk-keychain-only-999"));
}
