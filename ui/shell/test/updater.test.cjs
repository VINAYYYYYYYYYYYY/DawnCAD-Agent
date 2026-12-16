// Tests for the manual-only GitHub Release update checker.
//
// Run with: `node --test shell/test` from `ui/`.
// No network, Electron, or credentials are used: every request is a mock.

'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  parseSemver,
  compareSemver,
  isNewerVersion,
  validateReleasePayload,
  checkForUpdates,
} = require('../updater.cjs');

const OWNER = 'VINAYYYYYYYYYYYY';
const REPO = 'DawnCAD-Agent';
const API_URL = `https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`;
const RELEASE_URL = `https://github.com/${OWNER}/${REPO}/releases/tag/v1.2.0`;

function validPayload(overrides = {}) {
  return {
    tag_name: 'v1.2.0',
    html_url: RELEASE_URL,
    published_at: '2026-01-02T03:04:05Z',
    body: 'Release notes',
    draft: false,
    ...overrides,
  };
}

function okResponse(payload, extra = {}) {
  return {
    ok: true,
    status: 200,
    redirected: false,
    url: API_URL,
    async json() {
      return payload;
    },
    ...extra,
  };
}

function updateArguments(overrides = {}) {
  return {
    currentVersion: '0.1.0',
    owner: OWNER,
    repo: REPO,
    fetchImpl: async () => okResponse(validPayload()),
    ...overrides,
  };
}

test('parseSemver parses release versions and prereleases', () => {
  assert.deepEqual(parseSemver('1.2.3'), {
    major: 1,
    minor: 2,
    patch: 3,
    prerelease: [],
  });
  assert.deepEqual(parseSemver('v1.2.3'), {
    major: 1,
    minor: 2,
    patch: 3,
    prerelease: [],
  });
  assert.deepEqual(parseSemver('V2.0.1-alpha.1+build.5'), {
    major: 2,
    minor: 0,
    patch: 1,
    prerelease: ['alpha', '1'],
  });
  assert.deepEqual(parseSemver('1.0.0-0'), {
    major: 1,
    minor: 0,
    patch: 0,
    prerelease: ['0'],
  });
  assert.deepEqual(parseSemver('1.0.0-beta+exp.sha.5114f85'), {
    major: 1,
    minor: 0,
    patch: 0,
    prerelease: ['beta'],
  });
});

test('parseSemver rejects malformed versions and leading zeros', () => {
  for (const value of [
    '',
    '1',
    '1.2',
    '1.2.3.4',
    '01.2.3',
    '1.02.3',
    '1.2.03',
    '1.2.3-01',
    '1.2.3-',
    '1.2.3+',
    '1.2.3 beta',
    ' 1.2.3 ',
    'v1.2',
    'not-a-version',
    null,
    undefined,
    42,
  ]) {
    assert.equal(parseSemver(value), null, String(value));
  }
});

test('compareSemver orders major, minor, patch and stable over prerelease', () => {
  assert.equal(compareSemver('1.2.3', '1.2.3'), 0);
  assert.equal(compareSemver('v1.2.3', '1.2.3'), 0);
  assert.equal(compareSemver('1.2.3', '1.2.4'), -1);
  assert.equal(compareSemver('1.3.0', '1.2.9'), 1);
  assert.equal(compareSemver('2.0.0', '1.99.99'), 1);
  assert.equal(compareSemver('1.0.0', '1.0.0-alpha'), 1);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0+build.1', '1.0.0+build.2'), 0);
});

test('compareSemver follows SemVer prerelease precedence', () => {
  const ordered = [
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-alpha.beta',
    '1.0.0-beta',
    '1.0.0-beta.2',
    '1.0.0-beta.11',
    '1.0.0-rc.1',
    '1.0.0',
  ];
  for (let index = 0; index < ordered.length - 1; index += 1) {
    assert.equal(compareSemver(ordered[index], ordered[index + 1]), -1, `${ordered[index]} < ${ordered[index + 1]}`);
    assert.equal(compareSemver(ordered[index + 1], ordered[index]), 1, `${ordered[index + 1]} > ${ordered[index]}`);
  }
  assert.equal(compareSemver('1.0.0-1', '1.0.0-alpha'), -1);
  assert.equal(compareSemver('1.0.0-2', '1.0.0-11'), -1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.1'), 0);
  assert.equal(compareSemver('1.0.0-alpha', parseSemver('1.0.0-alpha')), 0);
});

test('compareSemver rejects invalid input', () => {
  assert.throws(() => compareSemver('1.0', '1.0.0'), /invalid semantic version/);
  assert.throws(() => compareSemver('1.0.0', 'nope'), /invalid semantic version/);
});

test('isNewerVersion handles stable, prerelease and invalid pairs', () => {
  assert.equal(isNewerVersion('0.1.0', '0.2.0'), true);
  assert.equal(isNewerVersion('0.1.0', 'v0.1.1'), true);
  assert.equal(isNewerVersion('1.0.0-beta.1', '1.0.0'), true);
  assert.equal(isNewerVersion('1.0.0', '1.0.0-beta.1'), false);
  assert.equal(isNewerVersion('1.0.0', '1.0.0'), false);
  assert.equal(isNewerVersion('2.0.0', '1.9.9'), false);
  assert.equal(isNewerVersion('invalid', '1.0.0'), false);
  assert.equal(isNewerVersion('1.0.0', 'invalid'), false);
});

test('validateReleasePayload normalizes a valid GitHub release payload', () => {
  const release = validateReleasePayload(validPayload(), { owner: OWNER, repo: REPO });
  assert.deepEqual(release, {
    latestVersion: '1.2.0',
    releaseUrl: RELEASE_URL,
    publishedAt: '2026-01-02T03:04:05Z',
    notes: 'Release notes',
  });
  const positional = validateReleasePayload(validPayload({ tag_name: '2.3.4' }), OWNER, REPO);
  assert.equal(positional.latestVersion, '2.3.4');
  const withoutPrefix = validateReleasePayload(validPayload({ tag_name: '2.3.4' }), { owner: OWNER, repo: REPO });
  assert.equal(withoutPrefix.latestVersion, '2.3.4');
});

test('validateReleasePayload accepts null optional fields and bounds long notes', () => {
  const release = validateReleasePayload(
    validPayload({ published_at: null, body: null }),
    { owner: OWNER, repo: REPO },
  );
  assert.equal(release.publishedAt, null);
  assert.equal(release.notes, null);

  const longNotes = 'x'.repeat(10_000);
  const bounded = validateReleasePayload(validPayload({ body: longNotes }), { owner: OWNER, repo: REPO });
  assert.equal(bounded.notes.length, 4_000);
});

test('validateReleasePayload rejects drafts, malformed tags and payloads', () => {
  for (const payload of [
    null,
    'string',
    [],
    validPayload({ draft: true }),
    validPayload({ tag_name: '' }),
    validPayload({ tag_name: 'v1.2' }),
    validPayload({ tag_name: 123 }),
    validPayload({ html_url: '' }),
    validPayload({ html_url: null }),
    validPayload({ published_at: 'not-a-date' }),
    validPayload({ published_at: 123 }),
    validPayload({ body: { text: 'no' } }),
  ]) {
    assert.throws(
      () => validateReleasePayload(payload, { owner: OWNER, repo: REPO }),
      /./,
      JSON.stringify(payload),
    );
  }
});

test('validateReleasePayload strictly requires the configured GitHub release URL', () => {
  const hostileUrls = [
    `http://github.com/${OWNER}/${REPO}/releases/tag/v1.2.0`,
    `https://github.com.evil.example/${OWNER}/${REPO}/releases/tag/v1.2.0`,
    `https://evil.example/${OWNER}/${REPO}/releases/tag/v1.2.0`,
    `https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`,
    `https://github.com/${OWNER}/other/releases/tag/v1.2.0`,
    `https://github.com/other/${REPO}/releases/tag/v1.2.0`,
    `https://github.com/${OWNER}/${REPO}/releases`,
    `https://github.com/${OWNER}/${REPO}/releases/`,
    `https://github.com/${OWNER}/${REPO}/releasesX/tag/v1.2.0`,
    `https://github.com:8443/${OWNER}/${REPO}/releases/tag/v1.2.0`,
    `https://user:password@github.com/${OWNER}/${REPO}/releases/tag/v1.2.0`,
    `https://github.com/${OWNER}/${REPO}/releases/../evil`,
    `https://github.com/${OWNER}/${REPO}/releases/%2e%2e/evil`,
    `https://github.com/${OWNER}/${REPO}/releases/tag/v1.2.0?redirect=https://evil.example`,
    `https://github.com/${OWNER}/${REPO}/releases/tag/v1.2.0#fragment`,
    `https://github.com/${OWNER}/${REPO}/releases/tag/v1.2.0//extra`,
    `javascript:alert(1)`,
    `file:///etc/passwd`,
    'not a url',
  ];
  for (const html_url of hostileUrls) {
    assert.throws(
      () => validateReleasePayload(validPayload({ html_url }), { owner: OWNER, repo: REPO }),
      /invalid release URL/,
      html_url,
    );
  }
  // Without an explicit repository, the host and path shape are still strict.
  assert.throws(
    () => validateReleasePayload(validPayload({ html_url: `https://github.com/a/b/not-releases/tag/v1` })),
    /invalid release URL/,
  );
});

test('checkForUpdates reports an available update and sends one bounded API request', async () => {
  const calls = [];
  const result = await checkForUpdates(updateArguments({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return okResponse(validPayload());
    },
  }));
  assert.deepEqual(result, {
    status: 'update_available',
    currentVersion: '0.1.0',
    latestVersion: '1.2.0',
    releaseUrl: RELEASE_URL,
    publishedAt: '2026-01-02T03:04:05Z',
    notes: 'Release notes',
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, API_URL);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(calls[0].init.cache, 'no-store');
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.headers.Accept, 'application/vnd.github+json');
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.deepEqual(
    Object.keys(result).sort(),
    ['currentVersion', 'latestVersion', 'notes', 'publishedAt', 'releaseUrl', 'status'],
  );
});

test('checkForUpdates reports up_to_date for equal and older releases', async () => {
  const equal = await checkForUpdates(updateArguments({
    currentVersion: '1.2.0',
    fetchImpl: async () => okResponse(validPayload()),
  }));
  assert.equal(equal.status, 'up_to_date');
  assert.equal(equal.latestVersion, '1.2.0');

  const newerCurrent = await checkForUpdates(updateArguments({
    currentVersion: '2.0.0',
    fetchImpl: async () => okResponse(validPayload()),
  }));
  assert.equal(newerCurrent.status, 'up_to_date');
});

test('checkForUpdates handles prerelease precedence', async () => {
  const prereleaseToStable = await checkForUpdates(updateArguments({
    currentVersion: '1.0.0-beta.1',
    fetchImpl: async () => okResponse(validPayload({ tag_name: 'v1.0.0' })),
  }));
  assert.equal(prereleaseToStable.status, 'update_available');
  assert.equal(prereleaseToStable.latestVersion, '1.0.0');

  const stableToPrerelease = await checkForUpdates(updateArguments({
    currentVersion: '1.0.0',
    fetchImpl: async () => okResponse(validPayload({ tag_name: 'v1.0.0-beta.1' })),
  }));
  assert.equal(stableToPrerelease.status, 'up_to_date');
  assert.equal(stableToPrerelease.latestVersion, '1.0.0-beta.1');
});

test('checkForUpdates rejects hostile release URLs and never fetches them', async () => {
  const requested = [];
  for (const html_url of [
    'https://evil.example/releases/tag/v1.2.0',
    `https://github.com/${OWNER}/other/releases/tag/v1.2.0`,
    `https://github.com/${OWNER}/${REPO}/releases/../../evil`,
    `https://github.com/${OWNER}/${REPO}/releases/tag/v1.2.0?x=1`,
  ]) {
    const result = await checkForUpdates(updateArguments({
      fetchImpl: async (url) => {
        requested.push(url);
        return okResponse(validPayload({ html_url }));
      },
    }));
    assert.equal(result.status, 'error', html_url);
    assert.equal(result.latestVersion, null);
    assert.equal(result.releaseUrl, null);
    assert.ok(!JSON.stringify(result).includes('evil.example'));
  }
  assert.deepEqual(requested, Array(4).fill(API_URL));
});

test('checkForUpdates refuses redirects and unexpected response origins', async () => {
  const redirected = await checkForUpdates(updateArguments({
    fetchImpl: async () => okResponse(validPayload(), { redirected: true }),
  }));
  assert.equal(redirected.status, 'error');
  assert.match(redirected.notes, /redirect/);
  assert.equal(redirected.releaseUrl, null);

  const unexpectedOrigin = await checkForUpdates(updateArguments({
    fetchImpl: async () => okResponse(validPayload(), { url: 'https://evil.example/releases/latest' }),
  }));
  assert.equal(unexpectedOrigin.status, 'error');
  assert.match(unexpectedOrigin.notes, /origin/);
  assert.ok(!JSON.stringify(unexpectedOrigin).includes('evil.example'));

  const fetchRedirectError = await checkForUpdates(updateArguments({
    fetchImpl: async () => {
      throw new Error('redirect to https://evil.example/secret-token');
    },
  }));
  assert.equal(fetchRedirectError.status, 'error');
  assert.match(fetchRedirectError.notes, /redirect/);
  assert.ok(!JSON.stringify(fetchRedirectError).includes('evil.example'));
  assert.ok(!JSON.stringify(fetchRedirectError).includes('secret-token'));
});

test('checkForUpdates enforces the request timeout and aborts the signal', async () => {
  let aborted = false;
  const started = Date.now();
  const result = await checkForUpdates(updateArguments({
    timeoutMs: 30,
    fetchImpl: (url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        aborted = true;
        reject(new Error('aborted secret-token-should-not-leak'));
      });
    }),
  }));
  const elapsed = Date.now() - started;
  assert.equal(result.status, 'error');
  assert.match(result.notes, /timed out/i);
  assert.equal(result.releaseUrl, null);
  assert.equal(result.latestVersion, null);
  assert.equal(aborted, true);
  assert.ok(elapsed < 2_000, `timeout took ${elapsed} ms`);
  assert.ok(!JSON.stringify(result).includes('secret-token'));
});

test('checkForUpdates times out a stalled response body read', async () => {
  const result = await checkForUpdates(updateArguments({
    timeoutMs: 25,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      redirected: false,
      url: API_URL,
      json: () => new Promise(() => {}),
    }),
  }));
  assert.equal(result.status, 'error');
  assert.match(result.notes, /timed out/i);
});

test('checkForUpdates sanitizes network, HTTP and parse failures', async () => {
  const secret = 'github_pat_super_secret_0123456789';
  const networkFailure = await checkForUpdates(updateArguments({
    fetchImpl: async () => {
      throw new Error(`request to https://evil.example/?token=${secret} failed`);
    },
  }));
  assert.equal(networkFailure.status, 'error');
  assert.equal(networkFailure.notes, 'The update check could not reach GitHub.');
  assert.ok(!JSON.stringify(networkFailure).includes(secret));
  assert.ok(!JSON.stringify(networkFailure).includes('evil.example'));

  const httpFailure = await checkForUpdates(updateArguments({
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      redirected: false,
      url: API_URL,
      json: async () => ({ message: secret }),
    }),
  }));
  assert.equal(httpFailure.status, 'error');
  assert.match(httpFailure.notes, /HTTP 503/);
  assert.ok(!JSON.stringify(httpFailure).includes(secret));

  const parseFailure = await checkForUpdates(updateArguments({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      redirected: false,
      url: API_URL,
      json: async () => {
        throw new Error(`bad json ${secret}`);
      },
    }),
  }));
  assert.equal(parseFailure.status, 'error');
  assert.equal(parseFailure.notes, 'The release metadata could not be read.');
  assert.ok(!JSON.stringify(parseFailure).includes(secret));

  const payloadFailure = await checkForUpdates(updateArguments({
    fetchImpl: async () => okResponse({ message: secret }),
  }));
  assert.equal(payloadFailure.status, 'error');
  assert.equal(payloadFailure.notes, 'The release metadata is not valid.');
  assert.ok(!JSON.stringify(payloadFailure).includes(secret));
});

test('checkForUpdates validates its inputs and never fetches on invalid input', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return okResponse(validPayload());
  };
  const badVersion = await checkForUpdates(updateArguments({
    currentVersion: 'not-a-version',
    fetchImpl,
  }));
  assert.equal(badVersion.status, 'error');
  assert.match(badVersion.notes, /current version/);
  assert.equal(badVersion.currentVersion, 'not-a-version');

  for (const repository of [
    { owner: '', repo: REPO },
    { owner: OWNER, repo: '' },
    { owner: `${OWNER}/evil`, repo: REPO },
    { owner: OWNER, repo: `${REPO}?x=1` },
    { owner: undefined, repo: undefined },
  ]) {
    const result = await checkForUpdates(updateArguments({ ...repository, fetchImpl }));
    assert.equal(result.status, 'error');
    assert.match(result.notes, /repository/);
  }

  const missingFetch = await checkForUpdates(updateArguments({ fetchImpl: undefined }));
  assert.equal(missingFetch.status, 'error');

  for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '50']) {
    const result = await checkForUpdates(updateArguments({ timeoutMs, fetchImpl }));
    assert.equal(result.status, 'error');
    assert.match(result.notes, /timeout/);
  }
  assert.equal(calls, 0);
});
