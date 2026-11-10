//! Guarded static UI serving (SPEC §10.4 option A).
//!
//! The front door serves the built `ui/dist` from the API origin so the page
//! and `/api/studio` share a scheme, host and port: the server's Origin guard
//! and its `connect-src 'self'` CSP both require exactly that. The static
//! root is resolved in this order:
//!
//! 1. the `--static-dist` flag (handled by the CLI, which refuses a directory
//!    without an `index.html`),
//! 2. [`STATIC_DIST_ENV_VAR`] (`DAWN_CAD_STUDIO_DIST`), when it names a usable
//!    directory,
//! 3. a walk up from the executable's directory and then the working
//!    directory, looking for `ui/dist`,
//! 4. nothing: the server then has no static route at all and answers the
//!    existing JSON 404 for a non-`/api` GET.
//!
//! Lookups decode the request path once, reject traversal segments and read
//! control characters, canonicalize the target and refuse any path or symlink
//! that escapes the resolved root. Directory requests are never listed: an
//! extensionless route falls back to the root `index.html`, a missing asset
//! with an extension is a 404.

use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// The environment variable that overrides the discovered UI root.
pub const STATIC_DIST_ENV_VAR: &str = "DAWN_CAD_STUDIO_DIST";
/// The single-page application entry file.
pub const STATIC_DIST_INDEX: &str = "index.html";
/// The path prefix that always belongs to the API, never to static files.
pub const STATIC_API_PATH_PREFIX: &str = "/api";
/// The repository-relative directory of the built UI.
pub const STATIC_UI_DIST_PARTS: [&str; 2] = ["ui", "dist"];
/// `Cache-Control` for `index.html` and every unhashed asset.
pub const STATIC_NO_CACHE: &str = "no-cache";
/// `Cache-Control` for a content-hashed asset (Vite's `assets/` output).
pub const STATIC_IMMUTABLE_CACHE: &str = "public, max-age=31536000, immutable";
/// The CSP served with `index.html`.
///
/// It is the API CSP of SPEC §10.3 plus `worker-src 'self' blob:`: the app
/// may start a worker from a same-origin file or from a blob it made, and
/// nothing else. Scripts stay `'self'` with no `'unsafe-inline'` and no
/// `'unsafe-eval'`; `style-src` keeps the API's `'unsafe-inline'` because
/// Radix positions popovers with style attributes and CSS-in-JS is absent
/// from the stack. Images may come from the page, from `data:` URIs and from
/// object URLs the app creates.
pub const STATIC_HTML_CSP: &str = "default-src 'self'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

/// Resolve the static root for a launch.
///
/// `explicit` is the `--static-dist` value when the CLI already accepted it;
/// it wins over everything. `environ` is the backend's environment view (the
/// same one the token and settings read). `executable` and `cwd` are the two
/// walk starts. The returned path is canonical.
#[must_use]
pub fn resolve_static_root(
    explicit: Option<&Path>,
    environ: &BTreeMap<String, String>,
    executable: Option<&Path>,
    cwd: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(path) = explicit {
        return usable_static_root(path);
    }
    if let Some(raw) = environ.get(STATIC_DIST_ENV_VAR) {
        if let Some(path) = expand_path(raw) {
            if let Some(root) = usable_static_root(&path) {
                return Some(root);
            }
        }
    }
    let starts: Vec<&Path> = executable.into_iter().chain(cwd).collect();
    for start in starts {
        for parent in start.ancestors() {
            let candidate = parent
                .join(STATIC_UI_DIST_PARTS[0])
                .join(STATIC_UI_DIST_PARTS[1]);
            if let Some(root) = usable_static_root(&candidate) {
                return Some(root);
            }
        }
    }
    None
}

/// Canonicalize a directory that can serve the SPA, or `None`.
///
/// A usable root is a directory whose `index.html` is a regular file inside
/// that same directory: a root whose index symlinks elsewhere is refused.
#[must_use]
pub fn usable_static_root(path: &Path) -> Option<PathBuf> {
    let root = fs::canonicalize(path).ok()?;
    if !root.is_dir() {
        return None;
    }
    let index = fs::canonicalize(root.join(STATIC_DIST_INDEX)).ok()?;
    if !index.starts_with(&root) || !index.is_file() {
        return None;
    }
    Some(root)
}

/// Expand `~` and make a path absolute without requiring it to exist.
#[must_use]
pub fn expand_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let expanded = if trimmed == "~" {
        crate::boundary::home_directory()?
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        crate::boundary::home_directory()?.join(rest)
    } else {
        PathBuf::from(trimmed)
    };
    let absolute = if expanded.is_absolute() {
        normalise_lexically(&expanded)
    } else {
        normalise_lexically(&env::current_dir().ok()?.join(expanded))
    };
    Some(fs::canonicalize(&absolute).unwrap_or(absolute))
}

fn normalise_lexically(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                result.pop();
            }
            other => result.push(other.as_os_str()),
        }
    }
    result
}

/// A configured, canonical static directory.
#[derive(Debug, Clone)]
pub struct StaticRoot {
    root: PathBuf,
}

impl StaticRoot {
    /// Configure a root only when it resolves to a usable directory.
    #[must_use]
    pub fn new(root: PathBuf) -> Option<Self> {
        Some(Self {
            root: usable_static_root(&root)?,
        })
    }

    /// The canonical root path.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.root
    }
}

/// Lookup outcome for one GET/HEAD request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StaticLookup {
    /// A file inside the root.
    File(PathBuf),
    /// The request names a path outside the root (or is otherwise hostile);
    /// answer 404 without an SPA fallback.
    Blocked,
    /// No static file or fallback exists; answer 404.
    Missing,
}

/// Resolve a request path (raw, still percent-encoded) inside the root.
#[must_use]
pub fn lookup(root: &StaticRoot, raw_path: &str) -> StaticLookup {
    let Some(decoded) = decode_static_path(raw_path) else {
        return StaticLookup::Blocked;
    };
    let Some(segments) = request_segments(&decoded) else {
        return StaticLookup::Blocked;
    };
    if segments.is_empty() {
        return index(root);
    }
    let has_extension = segments
        .last()
        .is_some_and(|segment| has_extension(segment));
    let mut relative = PathBuf::new();
    for segment in &segments {
        relative.push(segment);
    }
    let resolved = match fs::canonicalize(root.path().join(relative)) {
        Ok(resolved) => resolved,
        Err(_) => return fallback(root, has_extension),
    };
    if !resolved.starts_with(root.path()) {
        return StaticLookup::Blocked;
    }
    if resolved.is_file() {
        return StaticLookup::File(resolved);
    }
    // A directory is never listed: the route falls back like any other
    // extensionless SPA route, or 404s when it looks like an asset.
    fallback(root, has_extension)
}

fn index(root: &StaticRoot) -> StaticLookup {
    match fs::canonicalize(root.path().join(STATIC_DIST_INDEX)) {
        Ok(resolved) if !resolved.starts_with(root.path()) => StaticLookup::Blocked,
        Ok(resolved) if resolved.is_file() => StaticLookup::File(resolved),
        _ => StaticLookup::Missing,
    }
}

fn fallback(root: &StaticRoot, has_extension: bool) -> StaticLookup {
    if has_extension {
        StaticLookup::Missing
    } else {
        index(root)
    }
}

/// Decode one request path to UTF-8, refusing control bytes and invalid UTF-8.
fn decode_static_path(raw_path: &str) -> Option<String> {
    let path = raw_path.split(['?', '#']).next().unwrap_or_default();
    let bytes = path.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let (Some(high), Some(low)) =
                (hex_value(bytes[index + 1]), hex_value(bytes[index + 2]))
            {
                decoded.push((high << 4) | low);
                index += 3;
                continue;
            }
        }
        decoded.push(bytes[index]);
        index += 1;
    }
    if decoded
        .iter()
        .any(|byte| *byte == 0 || *byte < 0x20 || *byte == 0x7f)
    {
        return None;
    }
    String::from_utf8(decoded).ok()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Split a decoded path into safe relative segments.
///
/// `None` means the request is refused outright: a `..` segment (literal or
/// percent-encoded), a backslash, or anything that is not exactly one normal
/// path component on this platform (a Windows drive prefix, for example).
fn request_segments(decoded: &str) -> Option<Vec<&str>> {
    let mut segments = Vec::new();
    for segment in decoded.split('/') {
        match segment {
            "" | "." => continue,
            ".." => return None,
            _ => {
                if segment
                    .chars()
                    .any(|character| character == '\\' || character == '\0')
                {
                    return None;
                }
                let mut components = Path::new(segment).components();
                match (components.next(), components.next()) {
                    (Some(Component::Normal(_)), None) => segments.push(segment),
                    _ => return None,
                }
            }
        }
    }
    Some(segments)
}

fn has_extension(segment: &str) -> bool {
    segment
        .rfind('.')
        .is_some_and(|index| index > 0 && index + 1 < segment.len())
}

/// Whether a path is an HTML document (and therefore must revalidate).
#[must_use]
pub fn is_html_asset(path: &Path) -> bool {
    matches!(lowercase_extension(path).as_str(), "html" | "htm")
}

/// The `Cache-Control` value for one static file.
///
/// `index.html` (and every other HTML document) is always `no-cache`. A
/// content-hashed file name gets the long immutable cache; every other asset
/// revalidates.
#[must_use]
pub fn cache_control_for(path: &Path) -> &'static str {
    if is_html_asset(path) {
        return STATIC_NO_CACHE;
    }
    if has_hashed_name(path) {
        STATIC_IMMUTABLE_CACHE
    } else {
        STATIC_NO_CACHE
    }
}

fn has_hashed_name(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    // Vite writes content hashes as a `-` or `.` separated segment:
    // `index-2c3d4e5f.js`, `index-2c3d4e5f.js.map`. A segment is a hash when
    // it is at least eight characters, alphanumeric (base64url inner `_` is
    // allowed) and contains a digit; a long plain word such as
    // `site.webmanifest` therefore does not qualify.
    name.split(['-', '.']).any(|segment| {
        segment.len() >= 8
            && segment
                .chars()
                .all(|character| character.is_ascii_alphanumeric() || character == '_')
            && segment.chars().any(|character| character.is_ascii_digit())
    })
}

fn lowercase_extension(path: &Path) -> String {
    path.extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

/// Guess a media type from the file extension.
#[must_use]
pub fn media_type_for(path: &Path) -> &'static str {
    match lowercase_extension(path).as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json",
        "webmanifest" => "application/manifest+json",
        "wasm" => "application/wasm",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "txt" => "text/plain; charset=utf-8",
        "xml" => "text/xml; charset=utf-8",
        "pdf" => "application/pdf",
        "step" | "stp" => "application/step",
        _ => "application/octet-stream",
    }
}

/// Protocol reservation: `/api` and everything below it never reaches the
/// static handler.
#[must_use]
pub fn is_reserved_api_path(path: &str) -> bool {
    path == STATIC_API_PATH_PREFIX || path.starts_with("/api/")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn root_with_index() -> (tempfile::TempDir, StaticRoot) {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("dist");
        fs::create_dir_all(root.join("assets")).unwrap();
        let mut index = fs::File::create(root.join("index.html")).unwrap();
        index.write_all(b"<!doctype html><html>spa</html>").unwrap();
        let static_root = StaticRoot::new(root).unwrap();
        (directory, static_root)
    }

    #[test]
    fn protocol_reservation_matches_the_api_prefix() {
        assert!(is_reserved_api_path("/api"));
        assert!(is_reserved_api_path("/api/studio/health"));
        assert!(!is_reserved_api_path("/apix"));
        assert!(!is_reserved_api_path("/asset.txt"));
    }

    #[test]
    fn the_spa_fallback_and_missing_assets_differ() {
        let (_work, root) = root_with_index();
        assert!(matches!(lookup(&root, "/"), StaticLookup::File(_)));
        assert!(matches!(
            lookup(&root, "/conversations/abc"),
            StaticLookup::File(_)
        ));
        assert!(matches!(
            lookup(&root, "/design/abc"),
            StaticLookup::File(_)
        ));
        assert_eq!(lookup(&root, "/assets/app.js"), StaticLookup::Missing);
        assert_eq!(lookup(&root, "/styles.css"), StaticLookup::Missing);
        // A directory is never listed; the extensionless route falls back.
        assert!(matches!(lookup(&root, "/assets"), StaticLookup::File(_)));
    }

    #[test]
    fn traversal_and_symlink_escape_are_blocked() {
        let (work, root) = root_with_index();
        let secret = work.path().join("secret.txt");
        fs::write(&secret, "secret").unwrap();

        for path in [
            "/../secret.txt",
            "/%2e%2e/secret.txt",
            "/%2E%2E%2Fsecret.txt",
            "/..%2fsecret.txt",
            "/assets/../../secret.txt",
            "/./../secret.txt",
        ] {
            assert_eq!(lookup(&root, path), StaticLookup::Blocked, "{path}");
        }
        // An absolute filesystem path is served relative to the root; the
        // file outside the root is never returned. `/etc/passwd` is an
        // extensionless route, so it falls back to the SPA index rather than
        // reading the host file.
        let index = fs::canonicalize(root.path().join(STATIC_DIST_INDEX)).unwrap();
        assert_eq!(
            lookup(&root, "/etc/passwd"),
            StaticLookup::File(index.clone())
        );
        assert_eq!(lookup(&root, "//etc/passwd"), StaticLookup::File(index));

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&secret, root.path().join("escape.txt")).unwrap();
            assert_eq!(lookup(&root, "/escape.txt"), StaticLookup::Blocked);
            std::os::unix::fs::symlink(work.path(), root.path().join("escape-dir")).unwrap();
            assert_eq!(
                lookup(&root, "/escape-dir/secret.txt"),
                StaticLookup::Blocked
            );
        }
    }

    #[test]
    fn control_bytes_and_invalid_utf8_are_blocked() {
        let (_work, root) = root_with_index();
        assert_eq!(lookup(&root, "/a%00b"), StaticLookup::Blocked);
        assert_eq!(lookup(&root, "/a%0ab"), StaticLookup::Blocked);
        assert_eq!(lookup(&root, "/a%ffb"), StaticLookup::Blocked);
        assert_eq!(lookup(&root, "/a\\b"), StaticLookup::Blocked);
    }

    #[test]
    fn media_types_cover_the_bundle() {
        for (name, expected) in [
            ("index.html", "text/html; charset=utf-8"),
            ("app-1a2b3c4d.js", "text/javascript; charset=utf-8"),
            ("app-1a2b3c4d.css", "text/css; charset=utf-8"),
            ("app-1a2b3c4d.js.map", "application/json"),
            ("data.json", "application/json"),
            ("inter.woff2", "font/woff2"),
            ("inter.woff", "font/woff"),
            ("core.wasm", "application/wasm"),
            ("icon.svg", "image/svg+xml"),
            ("logo.png", "image/png"),
            ("favicon.ico", "image/x-icon"),
            ("site.webmanifest", "application/manifest+json"),
            ("blob.bin", "application/octet-stream"),
        ] {
            assert_eq!(media_type_for(Path::new(name)), expected, "{name}");
        }
    }

    #[test]
    fn cache_control_follows_the_hashed_name() {
        assert_eq!(cache_control_for(Path::new("index.html")), STATIC_NO_CACHE);
        assert_eq!(
            cache_control_for(Path::new("assets/app-1a2b3c4d.js")),
            STATIC_IMMUTABLE_CACHE
        );
        assert_eq!(
            cache_control_for(Path::new("assets/app-1a2b3c4d.js.map")),
            STATIC_IMMUTABLE_CACHE
        );
        assert_eq!(
            cache_control_for(Path::new("assets/app.js")),
            STATIC_NO_CACHE
        );
        assert_eq!(
            cache_control_for(Path::new("site.webmanifest")),
            STATIC_NO_CACHE
        );
        assert_eq!(
            cache_control_for(Path::new("fonts/inter-latin-wght-normal.woff2")),
            STATIC_NO_CACHE
        );
    }

    #[test]
    fn root_resolution_prefers_the_flag_then_the_environment_then_the_walk() {
        let work = tempfile::tempdir().unwrap();
        let flag_root = work.path().join("flag-dist");
        let env_root = work.path().join("env-dist");
        let walked = work.path().join("checkout").join("ui").join("dist");
        for root in [&flag_root, &env_root, &walked] {
            fs::create_dir_all(root).unwrap();
            fs::write(root.join("index.html"), "<html></html>").unwrap();
        }
        let mut environ = BTreeMap::new();
        environ.insert(
            STATIC_DIST_ENV_VAR.to_owned(),
            env_root.display().to_string(),
        );
        let cwd = work.path().join("checkout");
        let executable = cwd.join("backend").join("target").join("debug");

        assert_eq!(
            resolve_static_root(Some(&flag_root), &environ, Some(&executable), Some(&cwd)),
            Some(fs::canonicalize(&flag_root).unwrap())
        );
        assert_eq!(
            resolve_static_root(None, &environ, Some(&executable), Some(&cwd)),
            Some(fs::canonicalize(&env_root).unwrap())
        );

        let mut broken = BTreeMap::new();
        broken.insert(
            STATIC_DIST_ENV_VAR.to_owned(),
            work.path().join("absent").display().to_string(),
        );
        assert_eq!(
            resolve_static_root(None, &broken, Some(&executable), Some(&cwd)),
            Some(fs::canonicalize(&walked).unwrap())
        );

        // No candidate at all.
        let empty = work.path().join("empty");
        fs::create_dir_all(&empty).unwrap();
        assert_eq!(
            resolve_static_root(None, &BTreeMap::new(), Some(&empty), Some(&empty)),
            None
        );
    }

    #[test]
    fn a_root_without_an_index_is_not_usable() {
        let work = tempfile::tempdir().unwrap();
        let directory = work.path().join("dist");
        fs::create_dir_all(&directory).unwrap();
        assert!(StaticRoot::new(directory.clone()).is_none());
        assert!(usable_static_root(&directory).is_none());
        fs::write(directory.join("index.html"), "<html></html>").unwrap();
        assert!(StaticRoot::new(directory).is_some());
    }
}
