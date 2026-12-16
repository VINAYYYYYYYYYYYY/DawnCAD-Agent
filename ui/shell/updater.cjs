// Dawn CAD — manual-only GitHub Release update checker.
//
// This module is Electron-free and makes no network request by itself: the
// caller must explicitly invoke checkForUpdates with a fetch implementation.
// It has no timers other than one request timeout, no background polling, no
// automatic download and no automatic execution of release code. That keeps
// ADR-0001's local-first, no-egress-by-default posture intact: nothing leaves
// the machine unless the user asks for one check.
//
// The only request is a single GET to the public GitHub Releases API for the
// configured repository. The returned release URL is strictly validated to be
// `https://github.com/<owner>/<repo>/releases/...`; this module never opens
// that URL, fetches it or downloads any asset. A caller may show it or hand
// it to the system browser only after validation.

'use strict';

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_NOTES_LENGTH = 4_000;
const GITHUB_NAME_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const SEMVER_PATTERN =
  /^[vV]?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/**
 * Parse a strict Semantic Versioning 2.0.0 string (optionally prefixed with
 * `v`, as GitHub release tags usually are).
 *
 * Returns `{ major, minor, patch, prerelease }` where `prerelease` is an array
 * of identifiers, or `null` when the input is not valid. Build metadata is
 * accepted and ignored because it does not participate in precedence.
 */
function parseSemver(value) {
  if (typeof value !== 'string') return null;
  const match = SEMVER_PATTERN.exec(value);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function coerceSemver(value) {
  if (typeof value === 'string') return parseSemver(value);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (
      !Number.isInteger(value.major)
      || !Number.isInteger(value.minor)
      || !Number.isInteger(value.patch)
    ) {
      return null;
    }
    if (value.prerelease !== undefined && !Array.isArray(value.prerelease)) return null;
    return {
      major: value.major,
      minor: value.minor,
      patch: value.patch,
      prerelease: value.prerelease === undefined ? [] : value.prerelease.map(String),
    };
  }
  return null;
}

function isNumericIdentifier(identifier) {
  return /^\d+$/.test(identifier);
}

function comparePrerelease(left, right) {
  if (left.length === 0 && right.length === 0) return 0;
  if (left.length === 0) return 1;
  if (right.length === 0) return -1;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (index >= left.length) return -1;
    if (index >= right.length) return 1;
    const a = left[index];
    const b = right[index];
    if (a === b) continue;
    const aNumeric = isNumericIdentifier(a);
    const bNumeric = isNumericIdentifier(b);
    if (aNumeric && bNumeric) {
      // Valid semver numeric identifiers have no leading zeros, so length then
      // lexicographic comparison is exact even beyond Number.MAX_SAFE_INTEGER.
      if (a.length !== b.length) return a.length < b.length ? -1 : 1;
      return a < b ? -1 : 1;
    }
    if (aNumeric) return -1;
    if (bNumeric) return 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

/**
 * Compare two semantic versions (strings or parseSemver results).
 * Returns -1, 0 or 1; throws on invalid input.
 */
function compareSemver(left, right) {
  const a = coerceSemver(left);
  const b = coerceSemver(right);
  if (!a || !b) throw new Error('invalid semantic version');
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  return comparePrerelease(a.prerelease, b.prerelease);
}

/** Whether `latestVersion` is strictly newer than `currentVersion`. */
function isNewerVersion(currentVersion, latestVersion) {
  const current = coerceSemver(currentVersion);
  const latest = coerceSemver(latestVersion);
  if (!current || !latest) return false;
  return compareSemver(latest, current) > 0;
}

function isValidGitHubName(value) {
  return (
    typeof value === 'string'
    && value.length > 0
    && value.length <= 100
    && GITHUB_NAME_PATTERN.test(value)
  );
}

/**
 * Validate a GitHub release page URL.
 *
 * Only plain `https://github.com/<owner>/<repo>/releases/...` URLs qualify.
 * Credentials, non-default ports, queries, fragments, encoded path traversal,
 * look-alike hosts and any other repository are refused.
 */
function validateReleaseUrl(value, owner, repo) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) {
    throw new Error('invalid release URL');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('invalid release URL');
  }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port !== '') {
    throw new Error('invalid release URL');
  }
  if (url.username || url.password) throw new Error('invalid release URL');
  if (url.search || url.hash) throw new Error('invalid release URL');

  const pathname = url.pathname;
  if (
    pathname.includes('\\')
    || pathname.includes('//')
    || /%2e|%2f|%5c/i.test(pathname)
  ) {
    throw new Error('invalid release URL');
  }
  const segments = pathname.split('/').slice(1);
  if (segments.length < 4 || segments.some((segment) => segment.length === 0)) {
    throw new Error('invalid release URL');
  }
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new Error('invalid release URL');
  }
  if (segments[2] !== 'releases') throw new Error('invalid release URL');

  if (owner !== null || repo !== null) {
    if (!isValidGitHubName(owner) || !isValidGitHubName(repo)) {
      throw new Error('invalid repository');
    }
    if (
      segments[0].toLowerCase() !== owner.toLowerCase()
      || segments[1].toLowerCase() !== repo.toLowerCase()
    ) {
      throw new Error('invalid release URL');
    }
  } else if (!isValidGitHubName(segments[0]) || !isValidGitHubName(segments[1])) {
    throw new Error('invalid release URL');
  }
  return url.href;
}

function sanitizeNotes(value) {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/\u0000/g, '');
  return cleaned.length > MAX_NOTES_LENGTH ? cleaned.slice(0, MAX_NOTES_LENGTH) : cleaned;
}

function normalizeVersion(value) {
  return value.replace(/^[vV]/, '');
}

/**
 * Validate a GitHub Releases API payload and normalize its release fields.
 *
 * Accepts `(payload, { owner, repo })` or `(payload, owner, repo)`. Throws on
 * any malformed or untrusted field; never returns or logs the raw input.
 */
function validateReleasePayload(payload, options = {}, maybeRepo = undefined) {
  let owner = null;
  let repo = null;
  if (typeof options === 'string') {
    owner = options;
    repo = maybeRepo ?? null;
  } else if (options && typeof options === 'object') {
    owner = options.owner ?? null;
    repo = options.repo ?? null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('invalid release payload');
  }
  if (payload.draft === true) throw new Error('draft release');
  if (typeof payload.tag_name !== 'string' || payload.tag_name.length === 0) {
    throw new Error('missing release tag');
  }
  if (!parseSemver(payload.tag_name)) throw new Error('invalid release tag');
  if (typeof payload.html_url !== 'string' || payload.html_url.length === 0) {
    throw new Error('missing release URL');
  }
  const releaseUrl = validateReleaseUrl(payload.html_url, owner, repo);

  let publishedAt = null;
  if (payload.published_at !== null && payload.published_at !== undefined && payload.published_at !== '') {
    if (typeof payload.published_at !== 'string' || Number.isNaN(Date.parse(payload.published_at))) {
      throw new Error('invalid release timestamp');
    }
    publishedAt = payload.published_at;
  }

  let notes = null;
  if (payload.body !== null && payload.body !== undefined) {
    if (typeof payload.body !== 'string') throw new Error('invalid release notes');
    notes = sanitizeNotes(payload.body);
  }

  return {
    latestVersion: normalizeVersion(payload.tag_name),
    releaseUrl,
    publishedAt,
    notes,
  };
}

function buildResult(status, currentVersion, values = {}) {
  return {
    status,
    currentVersion,
    latestVersion: values.latestVersion ?? null,
    releaseUrl: values.releaseUrl ?? null,
    publishedAt: values.publishedAt ?? null,
    notes: values.notes ?? null,
  };
}

/**
 * Check the latest published GitHub Release for a newer version.
 *
 * Strictly opt-in and manual-only: no network call occurs unless the caller
 * invokes this function. Redirects are refused, the response body is validated
 * before use, and errors are reduced to safe static messages so secrets, raw
 * response bodies and hostile URLs never leak into the result.
 */
async function checkForUpdates({
  currentVersion,
  owner,
  repo,
  fetchImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const reportedCurrent = typeof currentVersion === 'string' ? currentVersion : null;
  const errorResult = (notes) => buildResult('error', reportedCurrent, { notes });

  if (!coerceSemver(currentVersion)) {
    return errorResult('The current version is not a valid semantic version.');
  }
  if (!isValidGitHubName(owner) || !isValidGitHubName(repo)) {
    return errorResult('The update repository is not valid.');
  }
  if (typeof fetchImpl !== 'function') {
    return errorResult('No network client is available for the update check.');
  }
  let effectiveTimeout = DEFAULT_TIMEOUT_MS;
  if (timeoutMs !== undefined && timeoutMs !== null) {
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return errorResult('The update check timeout is not valid.');
    }
    effectiveTimeout = Math.floor(timeoutMs);
  }

  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`;
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error('timeout'));
    }, effectiveTimeout);
  });

  try {
    let response;
    try {
      response = await Promise.race([
        Promise.resolve().then(() => fetchImpl(apiUrl, {
          method: 'GET',
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'Dawn-CAD-Studio-Updater',
            'X-GitHub-Api-Version': '2022-11-28',
          },
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
          signal: controller.signal,
        })),
        timeoutPromise,
      ]);
    } catch (cause) {
      if (timedOut) return errorResult('The update check timed out.');
      const redirectRefused = cause
        && typeof cause.message === 'string'
        && /redirect/i.test(cause.message);
      return errorResult(
        redirectRefused
          ? 'The update check refused a redirect.'
          : 'The update check could not reach GitHub.',
      );
    }
    if (timedOut) return errorResult('The update check timed out.');
    if (!response || typeof response !== 'object') {
      return errorResult('The update service returned an invalid response.');
    }
    if (response.redirected === true) {
      return errorResult('The update check refused a redirect.');
    }
    if (typeof response.url === 'string' && response.url.length > 0 && response.url !== apiUrl) {
      return errorResult('The update check refused an unexpected response origin.');
    }
    const successful = response.ok === true
      || (
        response.ok === undefined
        && (typeof response.status !== 'number' || (response.status >= 200 && response.status < 300))
      );
    if (!successful) {
      return errorResult(
        typeof response.status === 'number'
          ? `The update service returned HTTP ${response.status}.`
          : 'The update service returned an unsuccessful response.',
      );
    }
    if (typeof response.json !== 'function') {
      return errorResult('The update service returned an unreadable response.');
    }

    let payload;
    try {
      payload = await Promise.race([
        Promise.resolve().then(() => response.json()),
        timeoutPromise,
      ]);
    } catch {
      return errorResult(
        timedOut ? 'The update check timed out.' : 'The release metadata could not be read.',
      );
    }

    let release;
    try {
      release = validateReleasePayload(payload, { owner, repo });
    } catch {
      return errorResult('The release metadata is not valid.');
    }

    const status = compareSemver(release.latestVersion, currentVersion) > 0
      ? 'update_available'
      : 'up_to_date';
    return buildResult(status, currentVersion, {
      latestVersion: release.latestVersion,
      releaseUrl: release.releaseUrl,
      publishedAt: release.publishedAt,
      notes: release.notes,
    });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

module.exports = {
  parseSemver,
  compareSemver,
  isNewerVersion,
  validateReleasePayload,
  checkForUpdates,
};
