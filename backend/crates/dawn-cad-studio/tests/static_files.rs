//! Guarded static UI serving over a real socket (SPEC §10.4 option A).
//!
//! The tests drive the front door exactly like a browser and a hostile client
//! would: the SPA and its assets, the extensionless fallback, a missing asset,
//! `/api` precedence, the Host and Origin guards, traversal and symlink
//! escapes, HEAD, a launch without a root, and the launch-nonce echo.

mod common;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use common::{RequestSpec, TOKEN, TestResponse, TestServer};
use dawn_cad_studio::server::API_CSP;
use dawn_cad_studio::static_files::{STATIC_HTML_CSP, STATIC_IMMUTABLE_CACHE, STATIC_NO_CACHE};

const INDEX: &str = "<!doctype html><html><body><div id=\"root\">spa</div></body></html>";
const APP_JS: &str = "console.log('dawncad');\n";
const APP_CSS: &str = "#root{display:block}\n";
const APP_MAP: &str = "{\"version\":3}\n";
const STYLES_CSS: &str = "body{margin:0}\n";
const FONT_BYTES: &[u8] = b"wOF2fakefont";
const WASM_BYTES: &[u8] = b"\x00asm\x01\x00\x00\x00";
const ICON_SVG: &str = "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>";
const DATA_JSON: &str = "{\"ok\":true}\n";
const FAVICON_BYTES: &[u8] = b"\x00\x00\x01\x00";
const SECRET: &str = "TOP-SECRET-OUTSIDE-THE-ROOT";

struct Fixture {
    server: TestServer,
    work: tempfile::TempDir,
    root: PathBuf,
}

impl Fixture {
    fn addr(&self) -> std::net::SocketAddr {
        self.server.addr
    }
}

fn write_dist(work: &Path) -> PathBuf {
    let root = work.join("ui").join("dist");
    for directory in ["assets", "fonts", "wasm"] {
        fs::create_dir_all(root.join(directory)).unwrap();
    }
    fs::write(root.join("index.html"), INDEX).unwrap();
    fs::write(root.join("assets/app-1a2b3c4d.js"), APP_JS).unwrap();
    fs::write(root.join("assets/app-1a2b3c4d.css"), APP_CSS).unwrap();
    fs::write(root.join("assets/app-1a2b3c4d.js.map"), APP_MAP).unwrap();
    fs::write(root.join("styles.css"), STYLES_CSS).unwrap();
    fs::write(root.join("fonts/inter-latin-wght-normal.woff2"), FONT_BYTES).unwrap();
    fs::write(root.join("wasm/core-2c3d4e5f.wasm"), WASM_BYTES).unwrap();
    fs::write(root.join("icon.svg"), ICON_SVG).unwrap();
    fs::write(root.join("data.json"), DATA_JSON).unwrap();
    fs::write(root.join("favicon.ico"), FAVICON_BYTES).unwrap();
    root
}

async fn fixture_with(environ: HashMap<String, String>) -> Fixture {
    let work = tempfile::tempdir().unwrap();
    let root = write_dist(work.path());
    let server = TestServer::start_with_static(
        work.path().join("data"),
        TOKEN,
        16_384,
        Some(root.clone()),
        environ,
    )
    .await;
    Fixture { server, work, root }
}

async fn fixture() -> Fixture {
    fixture_with(HashMap::new()).await
}

async fn get(addr: std::net::SocketAddr, path: &str) -> TestResponse {
    common::request(addr, "GET", path, RequestSpec::default()).await
}

fn assert_html_headers(response: &TestResponse) {
    assert_eq!(
        response.header("content-type"),
        Some("text/html; charset=utf-8")
    );
    assert_eq!(response.header("cache-control"), Some(STATIC_NO_CACHE));
    assert_eq!(
        response.header("content-security-policy"),
        Some(STATIC_HTML_CSP)
    );
    assert_eq!(response.header("x-content-type-options"), Some("nosniff"));
    assert_eq!(response.header("x-frame-options"), Some("DENY"));
    assert_eq!(response.header("referrer-policy"), Some("no-referrer"));
    assert_eq!(
        response.header("cross-origin-opener-policy"),
        Some("same-origin")
    );
    assert_eq!(
        response.header("cross-origin-resource-policy"),
        Some("same-origin")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn serves_the_spa_and_every_asset_type() {
    let fixture = fixture().await;
    let addr = fixture.addr();

    let index = get(addr, "/").await;
    assert_eq!(index.status, 200, "{}", index.body_text());
    assert_html_headers(&index);
    assert_eq!(index.body_text(), INDEX);
    assert_eq!(
        index.header("content-length"),
        Some(INDEX.len().to_string().as_str())
    );
    // The HTML CSP is the API CSP plus a worker source; scripts stay
    // same-origin only.
    assert!(STATIC_HTML_CSP.contains("script-src 'self';"));
    assert!(STATIC_HTML_CSP.contains("worker-src 'self' blob:;"));
    assert!(!STATIC_HTML_CSP.contains("script-src 'self' 'unsafe-inline'"));
    assert!(STATIC_HTML_CSP.contains("img-src 'self' data: blob:;"));

    for (path, media, body, cache) in [
        (
            "/assets/app-1a2b3c4d.js",
            "text/javascript; charset=utf-8",
            APP_JS.as_bytes(),
            STATIC_IMMUTABLE_CACHE,
        ),
        (
            "/assets/app-1a2b3c4d.css",
            "text/css; charset=utf-8",
            APP_CSS.as_bytes(),
            STATIC_IMMUTABLE_CACHE,
        ),
        (
            "/assets/app-1a2b3c4d.js.map",
            "application/json",
            APP_MAP.as_bytes(),
            STATIC_IMMUTABLE_CACHE,
        ),
        (
            "/fonts/inter-latin-wght-normal.woff2",
            "font/woff2",
            FONT_BYTES,
            STATIC_NO_CACHE,
        ),
        (
            "/wasm/core-2c3d4e5f.wasm",
            "application/wasm",
            WASM_BYTES,
            STATIC_IMMUTABLE_CACHE,
        ),
        (
            "/icon.svg",
            "image/svg+xml",
            ICON_SVG.as_bytes(),
            STATIC_NO_CACHE,
        ),
        (
            "/data.json",
            "application/json",
            DATA_JSON.as_bytes(),
            STATIC_NO_CACHE,
        ),
        (
            "/favicon.ico",
            "image/x-icon",
            FAVICON_BYTES,
            STATIC_NO_CACHE,
        ),
        (
            "/styles.css",
            "text/css; charset=utf-8",
            STYLES_CSS.as_bytes(),
            STATIC_NO_CACHE,
        ),
    ] {
        let response = get(addr, path).await;
        assert_eq!(response.status, 200, "{path}: {}", response.body_text());
        assert_eq!(response.header("content-type"), Some(media), "{path}");
        assert_eq!(response.header("cache-control"), Some(cache), "{path}");
        assert_eq!(response.header("x-content-type-options"), Some("nosniff"));
        assert_eq!(response.body.as_slice(), body, "{path}");
        assert_eq!(
            response.header("content-length"),
            Some(body.len().to_string().as_str()),
            "{path}"
        );
        // A non-HTML asset keeps the API CSP unchanged.
        assert_eq!(
            response.header("content-security-policy"),
            Some(API_CSP),
            "{path}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_spa_fallback_is_extensionless_only() {
    let fixture = fixture().await;
    let addr = fixture.addr();

    for path in ["/conversations/abc", "/design/abc", "/builds", "/assets/"] {
        let response = get(addr, path).await;
        assert_eq!(response.status, 200, "{path}");
        assert_equals_index(&response, path);
    }

    for path in [
        "/assets/missing-1a2b3c4d.js",
        "/missing.css",
        "/nope.js.map",
    ] {
        let response = get(addr, path).await;
        assert_eq!(response.status, 404, "{path}: {}", response.body_text());
        assert_eq!(
            response.header("content-type"),
            Some("application/json"),
            "{path}"
        );
        assert_eq!(response.json()["code"], "not_found", "{path}");
        assert!(!response.body_text().contains("<html>"), "{path}");
    }

    // A directory is never listed: the index is returned, without the names
    // of the files it contains.
    let directory = get(addr, "/assets/").await;
    assert_equals_index(&directory, "/assets/");
    assert!(!directory.body_text().contains("app-1a2b3c4d.js"));
}

fn assert_equals_index(response: &TestResponse, label: &str) {
    assert_eq!(response.status, 200, "{label}: {}", response.body_text());
    assert_html_headers(response);
    assert_eq!(response.body_text(), INDEX, "{label}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn api_paths_keep_precedence_and_the_mutating_bearer_gate() {
    let fixture = fixture().await;
    let addr = fixture.addr();

    // A static root never shadows `/api`.
    let health = get(addr, "/api/studio/health").await;
    assert_eq!(health.status, 200);
    assert_eq!(health.json()["service"], "dawn-cad-studio");
    assert_eq!(health.header("cache-control"), Some("no-store"));

    let missing = get(addr, "/api/studio/nope").await;
    assert_eq!(missing.status, 404);
    assert_eq!(missing.json()["code"], "not_found");
    assert!(!missing.body_text().contains("spa"));

    // Static GETs need no bearer token: a page load cannot carry one.
    assert_eq!(get(addr, "/").await.status, 200);
    assert_eq!(get(addr, "/assets/app-1a2b3c4d.js").await.status, 200);

    // A mutating method is still refused before the router or the static
    // handler sees it.
    let anonymous = common::request(addr, "POST", "/", RequestSpec::default()).await;
    assert_eq!(anonymous.status, 401);
    assert_eq!(anonymous.json()["code"], "unauthorized");

    let mut authorized = RequestSpec::default();
    authorized
        .headers
        .push(("Authorization".to_owned(), format!("Bearer {TOKEN}")));
    let unknown = common::request(addr, "POST", "/", authorized).await;
    assert_eq!(unknown.status, 404);
    assert_eq!(unknown.json()["code"], "not_found");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn host_and_origin_guards_apply_to_static_paths() {
    let fixture = fixture().await;
    let addr = fixture.addr();

    let mut bad_host = RequestSpec::default();
    bad_host
        .headers
        .push(("Host".to_owned(), "evil.example".to_owned()));
    let response = common::request(addr, "GET", "/", bad_host).await;
    assert_eq!(response.status, 421);
    assert_eq!(response.json()["code"], "invalid_host");
    assert!(!response.body_text().contains("spa"));

    let mut duplicate_host = RequestSpec::default();
    duplicate_host
        .headers
        .push(("Host".to_owned(), "127.0.0.1".to_owned()));
    duplicate_host
        .headers
        .push(("Host".to_owned(), "127.0.0.1".to_owned()));
    assert_eq!(
        common::request(addr, "GET", "/", duplicate_host)
            .await
            .status,
        421
    );

    for origin in [
        "http://evil.example",
        "http://127.0.0.1:1234",
        "https://127.0.0.1",
        "null",
    ] {
        let mut cross = RequestSpec::default();
        cross.headers.push(("Origin".to_owned(), origin.to_owned()));
        let response = common::request(addr, "GET", "/assets/app-1a2b3c4d.js", cross).await;
        assert_eq!(response.status, 403, "{origin}");
        assert_eq!(response.json()["code"], "cross_origin_denied");
        assert!(!response.body_text().contains("console.log"));
    }

    let mut same = RequestSpec::default();
    same.headers
        .push(("Origin".to_owned(), "http://127.0.0.1".to_owned()));
    let response = common::request(addr, "GET", "/", same).await;
    assert_eq!(response.status, 200);
    assert_eq!(response.body_text(), INDEX);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn traversal_paths_and_symlink_escapes_are_refused() {
    let fixture = fixture().await;
    let addr = fixture.addr();
    let secret = fixture.work.path().join("secret.txt");
    fs::write(&secret, SECRET).unwrap();

    for path in [
        "/../secret.txt",
        "/%2e%2e/secret.txt",
        "/%2E%2E%2Fsecret.txt",
        "/..%2fsecret.txt",
        "/assets/../../secret.txt",
        "/assets/%2e%2e/%2e%2e/secret.txt",
        "/./../secret.txt",
    ] {
        let response = get(addr, path).await;
        assert_eq!(response.status, 404, "{path}: {}", response.body_text());
        assert_eq!(response.json()["code"], "not_found", "{path}");
        assert!(
            !response.body_text().contains(SECRET),
            "{path} must not read outside the root"
        );
    }

    // An absolute host path is treated as a SPA route; the host file is
    // never read.
    let absolute = get(addr, "/etc/passwd").await;
    assert_eq!(absolute.status, 200);
    assert_equals_index(&absolute, "/etc/passwd");
    assert!(!absolute.body_text().contains("root:"));

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&secret, fixture.root.join("escape.txt")).unwrap();
        let response = get(addr, "/escape.txt").await;
        assert_eq!(response.status, 404, "{}", response.body_text());
        assert!(!response.body_text().contains(SECRET));

        std::os::unix::fs::symlink(fixture.work.path(), fixture.root.join("escape-dir")).unwrap();
        let response = get(addr, "/escape-dir/secret.txt").await;
        assert_eq!(response.status, 404, "{}", response.body_text());
        assert!(!response.body_text().contains(SECRET));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn head_returns_the_headers_without_the_body() {
    let fixture = fixture().await;
    let addr = fixture.addr();

    let response = common::request(addr, "HEAD", "/", RequestSpec::default()).await;
    assert_eq!(response.status, 200);
    assert_eq!(
        response.header("content-type"),
        Some("text/html; charset=utf-8")
    );
    assert_eq!(
        response.header("content-length"),
        Some(INDEX.len().to_string().as_str())
    );
    assert!(response.body.is_empty());

    let response = common::request(
        addr,
        "HEAD",
        "/assets/app-1a2b3c4d.js",
        RequestSpec::default(),
    )
    .await;
    assert_eq!(response.status, 200);
    assert_eq!(
        response.header("content-type"),
        Some("text/javascript; charset=utf-8")
    );
    assert_eq!(
        response.header("content-length"),
        Some(APP_JS.len().to_string().as_str())
    );
    assert_eq!(
        response.header("cache-control"),
        Some(STATIC_IMMUTABLE_CACHE)
    );
    assert!(response.body.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_root_keeps_the_json_404() {
    let work = tempfile::tempdir().unwrap();
    let server = TestServer::start(work.path().join("data"), TOKEN, 16_384, HashMap::new()).await;
    let addr = server.addr;

    for path in ["/", "/assets/app.js", "/index.html"] {
        let response = get(addr, path).await;
        assert_eq!(response.status, 404, "{path}");
        assert_eq!(
            response.header("content-type"),
            Some("application/json"),
            "{path}"
        );
        assert_eq!(response.json()["code"], "not_found", "{path}");
    }
    // The API still answers.
    assert_eq!(get(addr, "/api/studio/health").await.status, 200);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_launch_nonce_is_echoed_only_in_the_health_header() {
    let mut environ = HashMap::new();
    environ.insert(
        "DAWN_CAD_STUDIO_LAUNCH_NONCE".to_owned(),
        "nonce-abc_DEF-0123456789".to_owned(),
    );
    let fixture = fixture_with(environ).await;
    let addr = fixture.addr();

    let health = get(addr, "/api/studio/health").await;
    assert_eq!(health.status, 200);
    assert_eq!(
        health.header("x-dawn-cad-launch-nonce"),
        Some("nonce-abc_DEF-0123456789")
    );
    assert!(!health.body_text().contains("nonce-abc_DEF-0123456789"));

    // The nonce belongs to the health answer, not to every response.
    let index = get(addr, "/").await;
    assert_eq!(index.status, 200);
    assert_eq!(index.header("x-dawn-cad-launch-nonce"), None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unusable_launch_nonce_is_ignored() {
    let mut environ = HashMap::new();
    environ.insert(
        "DAWN_CAD_STUDIO_LAUNCH_NONCE".to_owned(),
        "bad\nnonce".to_owned(),
    );
    let fixture = fixture_with(environ).await;
    let health = get(fixture.addr(), "/api/studio/health").await;
    assert_eq!(health.status, 200);
    assert_eq!(health.header("x-dawn-cad-launch-nonce"), None);
    assert!(!health.body_text().contains("bad"));
}
