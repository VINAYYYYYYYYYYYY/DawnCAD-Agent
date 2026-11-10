#!/usr/bin/env node
// Headless subscription-integrity flow for Dawn CAD.
//
// This is the reproducible integration check behind the 2026-11-03 wave:
//
//   * the real native backend discovers temporary fake Codex/Claude CLIs
//     (explicit override for Codex, thin PATH for Claude) and reports the
//     honest checking -> ready transition;
//   * the real built UI selects the provider, grants per-provider consent,
//     and switches Codex -> Claude -> Codex in one conversation;
//   * every model prompt lands on the CLI's stdin (never argv), carries the
//     bounded completed history, and a second conversation never leaks into
//     the first;
//   * a failed turn retries with its original history snapshot, and retrying
//     an older assistant answer keeps its original user row;
//   * the General settings show Light/Dark/System and no Vellum/Slate names.
//
// No real provider, model call, credential file, login or user data directory
// is touched. The fixture CLIs only record the sanitized child environment
// they actually received.
//
// Usage (from ui/):
//   node e2e/run-subscription-integration.mjs [options]
//
// Options:
//   --backend <path>       native release binary (default backend/target/release/dawn-cad-studio)
//   --static-dist <dir>    built UI (default ui/dist)
//   --appimage <path>      extract this AppImage and test the packaged backend/UI
//   --shots <dir>          screenshot directory
//   --summary <file>       write the JSON summary here
//   --keep                 keep the temporary HOME/data/fixture tree
//
// Env:
//   PLAYWRIGHT_CORE        playwright-core module path
//   DAWN_CAD_CHROMIUM          Chromium/Chrome executable (default /usr/bin/chromium)

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  chatCalls,
  createSubscriptionFixtures,
  parsePromptEnvelope,
} from './lib/subscription-fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(UI_ROOT, '..');
const PLAYWRIGHT_CORE =
  process.env.PLAYWRIGHT_CORE ||
  '/home/v9i/.hermes/hermes-agent/node_modules/playwright-core/index.mjs';
const CHROMIUM = process.env.DAWN_CAD_CHROMIUM || '/usr/bin/chromium';
const DEFAULT_SHOTS = path.join(
  REPO_ROOT,
  '.mece/waves/subscription-chat-20261103/cells/verify/shots',
);
const FIRST_PROMPT =
  'First turn: remember the project marker DAWN-CAD-ALPHA-731. Reply with RECEIVED.';
const SECOND_PROMPT =
  'Second turn: confirm the same project marker in one short sentence.';
const THIRD_PROMPT =
  'Third turn: list both answers you received, then say READY.';
const FAIL_PROMPT =
  'Please FAIL_ONCE once, then answer normally after the retry.';
const CROSS_CHECK_PROMPT =
  'Cross-check: confirm this conversation still has the ALPHA marker.';
const OTHER_PROMPT =
  'Other conversation: remember OTHER-SECRET-999 and do not repeat it.';
const FINAL_PROMPT =
  'Final turn: summarise this conversation and name the current provider.';

const options = {
  backend: process.env.DAWN_CAD_STUDIO_BACKEND || path.join(REPO_ROOT, 'backend/target/release/dawn-cad-studio'),
  staticDist: path.join(UI_ROOT, 'dist'),
  appimage: null,
  shots: DEFAULT_SHOTS,
  summary: null,
  keep: false,
};

for (let index = 2; index < process.argv.length; index += 1) {
  const argument = process.argv[index];
  if (argument === '--backend') options.backend = path.resolve(process.argv[++index]);
  else if (argument === '--static-dist') options.staticDist = path.resolve(process.argv[++index]);
  else if (argument === '--appimage') options.appimage = path.resolve(process.argv[++index]);
  else if (argument === '--shots') options.shots = path.resolve(process.argv[++index]);
  else if (argument === '--summary') options.summary = path.resolve(process.argv[++index]);
  else if (argument === '--keep') options.keep = true;
  else throw new Error(`unknown argument: ${argument}`);
}

const results = [];
let failures = 0;
const log = (message) => console.log(`[subscription-e2e] ${message}`);

function check(condition, name, detail) {
  const pass = Boolean(condition);
  results.push({ name, pass, detail: detail ?? null });
  if (pass) log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    throw new Error(`subscription integration check failed: ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

async function api(baseUrl, token, route, init = {}) {
  const body =
    init.body === undefined || init.body === null
      ? null
      : typeof init.body === 'string'
        ? init.body
        : JSON.stringify(init.body);
  const response = await fetch(`${baseUrl}${route}`, {
    method: init.method ?? (body ? 'POST' : 'GET'),
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
    ...(body ? { body } : {}),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // Non-JSON response.
  }
  return { status: response.status, json, text };
}

async function waitForHealth(baseUrl, token, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await api(baseUrl, token, '/api/studio/health');
      if (response.status === 200 && response.json?.status === 'ok') return response.json;
    } catch {
      // Retry.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`backend did not become healthy at ${baseUrl}`);
}

function startBackend({ binary, staticDist, dataRoot, fixtures, port, token }) {
  const home = path.join(dataRoot, 'home');
  const xdg = path.join(dataRoot, 'xdg');
  const data = path.join(dataRoot, 'data');
  const cwd = path.join(dataRoot, 'cwd');
  const logs = path.join(dataRoot, 'logs');
  const temp = path.join(dataRoot, 'tmp');
  for (const directory of [home, xdg, data, cwd, logs, temp]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  const logFile = path.join(logs, 'backend.log');
  const descriptor = fs.openSync(logFile, 'a');
  // A GUI launch has a thin PATH: the fixture bin is present, but a poison
  // `codex` comes first. Only the explicit override can select the real fake.
  const env = {
    PATH: `${fixtures.poisonBin}:${fixtures.binDir}:/usr/bin:/bin`,
    HOME: home,
    XDG_DATA_HOME: xdg,
    DAWN_CAD_STUDIO_DATA_DIR: data,
    DAWN_CAD_AGENT_DATA_DIR: data,
    DAWN_CAD_STUDIO_TOKEN: token,
    DAWN_CAD_STUDIO_CODEX_CLI_PATH: fixtures.codexPath,
    CODEX_HOME: fixtures.codexHome,
    CLAUDE_CONFIG_DIR: fixtures.claudeConfig,
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
    LC_ALL: 'C.UTF-8',
  };
  const child = spawn(
    binary,
    ['--host', '127.0.0.1', '--port', String(port), '--static-dist', staticDist],
    { cwd, env, stdio: ['ignore', descriptor, descriptor] },
  );
  fs.closeSync(descriptor);
  return { child, logFile, dataRoot, home, data };
}

async function stopBackend(server) {
  if (!server?.child || server.child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        server.child.kill('SIGKILL');
      } catch {
        // Ignore.
      }
      resolve();
    }, 6_000);
    server.child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      server.child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

function extractAppImage(appimage, root) {
  fs.mkdirSync(root, { recursive: true });
  const result = spawnSync(appimage, ['--appimage-extract'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 300_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`AppImage extraction failed (${result.status}):\n${result.stderr || result.stdout}`);
  }
  const backendRoot = path.join(root, 'squashfs-root', 'resources', 'backend');
  const binary = path.join(backendRoot, 'dawn-cad-studio');
  const staticDist = path.join(backendRoot, 'ui', 'dist');
  if (!fs.existsSync(binary)) throw new Error(`packaged backend missing: ${binary}`);
  if (!fs.existsSync(path.join(staticDist, 'index.html'))) {
    throw new Error(`packaged UI missing: ${staticDist}`);
  }
  return { backendRoot, binary, staticDist };
}

async function connect(page, token) {
  await page.getByLabel('Session token').fill(token);
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.waitForSelector('.app-shell', { timeout: 30_000 });
}

function providerPanel(page) {
  return page.getByRole('dialog', { name: 'Provider and model' });
}

async function openProviderPanel(page) {
  const chip = page
    .locator('.chat-picker button.chat-chip')
    .filter({ hasText: /Choose provider|local · offline|openai|openrouter|claude|codex|opencode/ })
    .first();
  await chip.click();
  const panel = providerPanel(page);
  await panel.waitFor({ state: 'visible', timeout: 10_000 });
  return panel;
}

async function chooseProvider(page, name, { consent = true } = {}) {
  const panel = await openProviderPanel(page);
  const row = panel.locator('label.chat-option', { hasText: name }).first();
  await row.waitFor({ state: 'visible', timeout: 10_000 });
  await row.click();
  const checkbox = panel.locator('.chat-consent__input');
  await checkbox.waitFor({ state: 'visible', timeout: 10_000 });
  const wasChecked = await checkbox.isChecked();
  if (consent) await checkbox.check();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden', timeout: 5_000 });
  return { wasChecked };
}

async function replyCount(page) {
  return page.locator('article[aria-label="Dawn CAD reply"]').count();
}

async function lastReplyText(page) {
  return page.locator('article[aria-label="Dawn CAD reply"] .chat-assistant__text').last().innerText();
}

async function sendAndWait(page, prompt, expectedCount) {
  await page.getByLabel('Message Dawn CAD').fill(prompt);
  await page.getByRole('button', { name: 'Send message' }).click();
  await page.waitForFunction(
    (count) => document.querySelectorAll('article[aria-label="Dawn CAD reply"]').length >= count,
    expectedCount,
    { timeout: 60_000 },
  );
  await page.waitForTimeout(250);
}

async function dismissToasts(page) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const buttons = page.locator('.toast-region').getByRole('button', { name: 'Dismiss' });
    if ((await buttons.count()) === 0) return;
    await buttons.first().click({ timeout: 1_000 }).catch(() => undefined);
    await page.waitForTimeout(60);
  }
}

async function shot(page, name, { keepPopover = false } = {}) {
  // Dismissing a toast clicks outside the picker, which closes its popover;
  // a screenshot taken while the provider panel is open must skip that.
  if (!keepPopover) await dismissToasts(page);
  await page.mouse.move(1, 1).catch(() => undefined);
  await page.waitForTimeout(200);
  const file = path.join(options.shots, name);
  await page.screenshot({ path: file });
  log(`shot ${name}`);
  return file;
}

async function openSettings(page, section = 'General') {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });
  if (section !== 'General') await dialog.getByRole('button', { name: section }).click();
  return dialog;
}

async function closeSettings(page) {
  await page.locator('.settings-dialog .dialog-footer button').first().click();
  await page.waitForTimeout(200);
}

function assertArrayEqual(actual, expected, label) {
  check(
    JSON.stringify(actual) === JSON.stringify(expected),
    label,
    JSON.stringify(actual).slice(0, 400),
  );
}

async function run() {
  fs.mkdirSync(options.shots, { recursive: true });
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dawn-cad-subscription-e2e-'));
  const fixtures = createSubscriptionFixtures(path.join(temporaryRoot, 'fixtures'));
  let server = null;
  let browser = null;
  let packaged = null;

  try {
    let binary = options.backend;
    let staticDist = options.staticDist;
    if (options.appimage) {
      packaged = extractAppImage(options.appimage, path.join(temporaryRoot, 'appimage'));
      binary = packaged.binary;
      staticDist = packaged.staticDist;
      log(`packaged backend: ${binary}`);
    }
    check(fs.existsSync(binary), 'backend binary exists', binary);
    check(fs.existsSync(path.join(staticDist, 'index.html')), 'built UI exists', staticDist);

    let playwright;
    try {
      playwright = await import(pathToFileURL(PLAYWRIGHT_CORE).href);
    } catch (error) {
      throw new Error(`playwright-core could not be imported from ${PLAYWRIGHT_CORE}: ${error.message}`);
    }

    const port = await pickFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = `subscription-e2e-${crypto.randomBytes(18).toString('hex')}`;
    server = startBackend({
      binary,
      staticDist,
      dataRoot: path.join(temporaryRoot, 'main'),
      fixtures,
      port,
      token,
    });
    const health = await waitForHealth(baseUrl, token);
    check(health.status === 'ok', 'real backend is healthy', health.version);

    browser = await playwright.chromium.launch({
      executablePath: CHROMIUM,
      headless: true,
    });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: 'light',
    });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(`console: ${message.text()}`);
    });
    page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
    await connect(page, token);
    const welcome = page.getByRole('dialog', { name: 'Dawn CAD' });
    await welcome.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => undefined);
    if (await welcome.isVisible().catch(() => false)) {
      await page.getByRole('button', { name: 'Set up later' }).click();
      await page.waitForTimeout(300);
    }

    // ---- real provider checking -> ready ---------------------------------
    const panel = await openProviderPanel(page);
    const codexRow = panel.locator('label.chat-option', { hasText: 'Codex CLI' }).first();
    await codexRow.waitFor({ state: 'visible', timeout: 10_000 });
    const checkingText = await codexRow.innerText();
    check(
      /checking/i.test(checkingText),
      'the real probe reports the honest checking row first',
      checkingText.replace(/\s+/g, ' ').slice(0, 160),
    );
    await shot(page, '00-provider-checking.png', { keepPopover: true });
    await codexRow.getByText('configured', { exact: true }).waitFor({ timeout: 15_000 });
    check(
      (await codexRow.locator('input[type="radio"]').isDisabled()) === false,
      'the Codex row is selectable once ready',
    );
    const claudeRow = panel.locator('label.chat-option', { hasText: 'Claude Code CLI' }).first();
    await claudeRow.getByText('configured', { exact: true }).waitFor({ timeout: 15_000 });
    await shot(page, '01-provider-ready.png', { keepPopover: true });
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });

    // ---- Codex turn 1 ----------------------------------------------------
    const codexConsent = await chooseProvider(page, 'Codex CLI');
    check(!codexConsent.wasChecked, 'consent starts unchecked for the selected provider');
    await shot(page, '02-codex-consent.png');
    let expected = await replyCount(page);
    await sendAndWait(page, FIRST_PROMPT, expected + 1);
    const firstReply = await lastReplyText(page);
    check(/FIXTURE codex reply #1/.test(firstReply), 'Codex answered the first turn', firstReply);

    // ---- Claude turn 2, with consent cleared by the provider switch -----
    const claudeConsent = await chooseProvider(page, 'Claude Code CLI');
    check(!claudeConsent.wasChecked, 'switching provider cleared the previous consent');
    const consentCopy = await page.locator('.chat-consent-status').innerText();
    check(
      consentCopy.includes('recent completed turns leave this machine'),
      'granted consent names the recent-context egress',
      consentCopy,
    );
    expected = await replyCount(page);
    await sendAndWait(page, SECOND_PROMPT, expected + 1);
    const secondReply = await lastReplyText(page);
    check(/FIXTURE claude reply #1/.test(secondReply), 'Claude answered the second turn', secondReply);

    // ---- Codex turn 3, consent re-granted -------------------------------
    const codexAgain = await chooseProvider(page, 'Codex CLI');
    check(!codexAgain.wasChecked, 'switching back to Codex cleared Claude consent');
    expected = await replyCount(page);
    await sendAndWait(page, THIRD_PROMPT, expected + 1);
    const thirdReply = await lastReplyText(page);
    check(/FIXTURE codex reply #2/.test(thirdReply), 'Codex answered the third turn', thirdReply);
    await shot(page, '03-provider-switches.png');

    // ---- failed turn + Retry --------------------------------------------
    const beforeFailure = await replyCount(page);
    await page.getByLabel('Message Dawn CAD').fill(FAIL_PROMPT);
    await page.getByRole('button', { name: 'Send message' }).click();
    const failureRow = page.locator('.chat-error').last();
    await failureRow.waitFor({ state: 'visible', timeout: 30_000 });
    const failureText = await failureRow.innerText();
    check(
      /provider_subprocess_error/.test(failureText),
      'the failed CLI turn is shown as a provider failure, not a reply',
      failureText.replace(/\s+/g, ' ').slice(0, 160),
    );
    check(
      (await replyCount(page)) === beforeFailure,
      'a failed turn invents no assistant reply',
    );
    await shot(page, '04-retry-failure.png');
    await failureRow.getByRole('button', { name: 'Retry', exact: true }).click();
    await page.waitForFunction(
      (count) => document.querySelectorAll('article[aria-label="Dawn CAD reply"]').length >= count,
      beforeFailure + 1,
      { timeout: 60_000 },
    );
    await page.waitForTimeout(250);
    const retryReply = await lastReplyText(page);
    check(/FIXTURE codex reply #4/.test(retryReply), 'Retry produced the successful reply', retryReply);
    check(
      (await page
        .locator('article[aria-label="Your message"]')
        .filter({ hasText: 'Please FAIL_ONCE once' })
        .count()) === 1,
      'Retry reused the original user row instead of duplicating it',
    );
    await shot(page, '05-retry-success.png');

    // ---- another conversation must not leak into this one ---------------
    await page.locator('.sidebar__new-chat').click();
    await page.waitForTimeout(300);
    await sendAndWait(page, OTHER_PROMPT, 1);
    const otherReply = await lastReplyText(page);
    check(/FIXTURE codex reply #5/.test(otherReply), 'the second conversation answered', otherReply);
    await page
      .locator('.conversation-row__select', { hasText: 'First turn: remember' })
      .first()
      .click();
    await page.waitForTimeout(400);
    check(
      (await page.locator('article[aria-label="Your message"]').filter({ hasText: 'DAWN-CAD-ALPHA-731' }).count()) === 1,
      'the first conversation is restored with its own transcript',
    );
    expected = await replyCount(page);
    await sendAndWait(page, CROSS_CHECK_PROMPT, expected + 1);
    const crossReply = await lastReplyText(page);
    check(/FIXTURE codex reply #6/.test(crossReply), 'the first conversation continued after the switch', crossReply);

    // ---- retry an older answer; the replacement keeps its user row ------
    const firstReplyArticle = page.locator('article[aria-label="Dawn CAD reply"]').first();
    await firstReplyArticle.getByRole('button', { name: 'Retry this turn' }).click();
    expected = await replyCount(page);
    await page.waitForFunction(
      (count) => document.querySelectorAll('article[aria-label="Dawn CAD reply"]').length >= count,
      expected + 1,
      { timeout: 60_000 },
    );
    await page.waitForTimeout(250);
    const revisedFirst = await lastReplyText(page);
    check(/FIXTURE codex reply #7/.test(revisedFirst), 'the older answer was retried', revisedFirst);
    check(
      (await page.locator('article[aria-label="Your message"]').filter({ hasText: 'DAWN-CAD-ALPHA-731' }).count()) === 1,
      'retrying an older answer did not duplicate its user row',
    );

    // ---- final turn proves the ordered, bounded history -----------------
    expected = await replyCount(page);
    await sendAndWait(page, FINAL_PROMPT, expected + 1);
    const finalReply = await lastReplyText(page);
    check(/FIXTURE codex reply #8/.test(finalReply), 'the final turn answered', finalReply);
    await shot(page, '06-shared-history.png');

    // ---- Stop a slow turn, then prove it contributes no history ---------
    await page.locator('.sidebar__new-chat').click();
    await page.waitForTimeout(300);
    await page.getByLabel('Message Dawn CAD').fill('SLOW_TURN: wait before answering this one.');
    await page.getByRole('button', { name: 'Send message' }).click();
    await page.getByRole('button', { name: 'Stop' }).waitFor({ timeout: 5_000 });
    await page.getByRole('button', { name: 'Stop' }).click();
    await page.locator('.chat-notice', { hasText: 'Cancelled' }).waitFor({ timeout: 10_000 });
    check(
      (await page.locator('.chat-error').count()) === 0,
      'a user Stop is a cancellation, not a failure row',
    );
    check(
      (await page.locator('article[aria-label="Dawn CAD reply"] .chat-assistant__text').last().innerText()).trim() === '—',
      'the cancelled turn invents no assistant text',
    );
    const afterStopCount = await replyCount(page);
    await sendAndWait(page, 'After the stop, answer once.', afterStopCount + 1);
    check(
      /FIXTURE codex reply #10/.test(await lastReplyText(page)),
      'a turn after the Stop still works',
    );
    await shot(page, '07-after-stop.png');

    // ---- theme labels ----------------------------------------------------
    const settings = await openSettings(page, 'General');
    const settingsText = await settings.innerText();
    check(
      settingsText.includes('Light') && settingsText.includes('Dark') && settingsText.includes('System'),
      'theme choices read Light, Dark and System',
    );
    check(!/Vellum|Slate/.test(settingsText), 'the old Vellum/Slate labels are gone');
    await settings.getByRole('radio', { name: 'Dark', exact: true }).click();
    await page.waitForTimeout(300);
    check(
      (await page.locator('html').getAttribute('data-theme')) === 'dark',
      'Dark applies immediately',
    );
    await shot(page, '08-settings-theme-dark.png');
    await settings.getByRole('radio', { name: 'Light', exact: true }).click();
    await page.waitForTimeout(300);
    check(
      (await page.locator('html').getAttribute('data-theme')) === 'light',
      'Light applies immediately',
    );
    await closeSettings(page);

    // ---- backend/API contract and CLI stdin assertions ------------------
    const providersResponse = await api(baseUrl, token, '/api/studio/providers');
    check(providersResponse.status === 200, 'GET /providers succeeds');
    const providerRows = providersResponse.json?.providers ?? [];
    for (const id of ['codex_cli', 'claude_code']) {
      const row = providerRows.find((entry) => entry.id === id);
      check(row !== undefined, `provider ${id} is listed`);
      check(row?.configured === true, `${id} is configured from its signed-in CLI`);
      check(row?.available === true, `${id} is available from its signed-in CLI`);
      check(row?.reason === null, `${id} reports no failure reason when ready`, row?.reason);
      check(row?.source === 'subscription (CLI)', `${id} names the subscription source`);
    }
    check(!fs.existsSync(fixtures.poisonMarker), 'the poison PATH codex was never executed');

    const catalog = await api(
      baseUrl,
      token,
      '/api/studio/providers/codex_cli/models?allow_remote=true',
    );
    check(catalog.status === 200, 'the Codex model catalog succeeds');
    check(catalog.json?.source === 'cli', 'the Codex catalog comes from local CLI metadata', catalog.json?.source);
    check(catalog.json?.models?.[0]?.id === 'default', 'the honest default alias is listed first');
    check(
      Array.isArray(catalog.json?.models) &&
        catalog.json.models.some((model) => model.id === 'fixture-codex') &&
        !catalog.json.models.some((model) => model.id === 'fixture-hidden'),
      'the catalog lists visible metadata and hides the hidden row',
    );

    const invalidHistories = [
      {
        name: 'unknown role',
        history: [{ role: 'system', content: 'x' }],
      },
      {
        name: 'empty message',
        history: [{ role: 'user', content: '' }],
      },
      {
        name: 'unknown item field',
        history: [{ role: 'user', content: 'x', extra: 1 }],
      },
      {
        name: 'too many messages',
        history: Array.from({ length: 25 }, () => ({ role: 'user', content: 'x' })),
      },
      {
        name: 'oversized total',
        history: Array.from({ length: 9 }, () => ({
          role: 'user',
          content: 'x'.repeat(4_096),
        })),
      },
    ];
    for (const item of invalidHistories) {
      const response = await api(baseUrl, token, '/api/studio/chat', {
        body: {
          provider: 'codex_cli',
          prompt: 'This request must be refused before dispatch.',
          allow_remote: true,
          history: item.history,
        },
      });
      check(
        response.status === 422 && response.json?.code === 'invalid_request',
        `the backend refuses history with ${item.name}`,
        `HTTP ${response.status}: ${response.text.slice(0, 120)}`,
      );
    }

    const cliCallsBeforeConsent = chatCalls(fixtures, 'codex').length;
    const noConsent = await api(baseUrl, token, '/api/studio/chat', {
      body: {
        provider: 'codex_cli',
        prompt: 'This turn has history but no consent.',
        allow_remote: false,
        history: [{ role: 'user', content: 'prior question' }],
      },
    });
    check(
      noConsent.status !== 200 && /allow_remote/.test(noConsent.text),
      'history never bypasses the allow_remote consent gate',
      `HTTP ${noConsent.status}: ${noConsent.text.slice(0, 120)}`,
    );
    check(
      chatCalls(fixtures, 'codex').length === cliCallsBeforeConsent,
      'a refused consent turn starts no CLI process',
    );

    const journal = await api(baseUrl, token, '/api/studio/journal?after=0&limit=500');
    check(journal.status === 200, 'the journal can be read after the turns');
    const journalText = journal.text;
    check(
      !journalText.includes('DAWN-CAD-ALPHA-731') &&
        !journalText.includes('OTHER-SECRET-999') &&
        !journalText.includes('FIXTURE codex reply'),
      'the journal never stores chat history or reply text',
    );
    check(
      journal.json?.events?.some((event) => event.event_type === 'chat.turn') === true,
      'the turn is journalled as chat.turn',
    );

    // Every CLI turn: stdin prompt, private cwd, sanitized environment.
    const codexCalls = chatCalls(fixtures, 'codex');
    const claudeCalls = chatCalls(fixtures, 'claude');
    check(codexCalls.length === 10, 'ten Codex turn invocations were recorded', String(codexCalls.length));
    check(claudeCalls.length === 1, 'one Claude turn invocation was recorded', String(claudeCalls.length));
    for (const call of [...codexCalls, ...claudeCalls]) {
      check(
        !call.argv.some(
          (argument) =>
            argument.includes('DAWN-CAD-ALPHA-731') ||
            argument.includes('OTHER-SECRET-999') ||
            argument.includes('FAIL_ONCE') ||
            argument.includes('Final turn:') ||
            argument.includes('Cross-check:'),
        ),
        'the prompt never rides on the CLI argv',
      );
      check(
        call.cwd.startsWith(temporaryRoot) && call.cwd !== REPO_ROOT,
        'the CLI runs in a private temporary directory',
        call.cwd,
      );
      check(
        call.env.hasDawnCadToken === false &&
          call.env.hasOpenAiKey === false &&
          call.env.hasOpenRouterKey === false &&
          call.env.hasDataDir === false &&
          call.env.hasCliOverride === false,
        'the CLI child environment carries no Dawn CAD token, key, data directory or override',
      );
    }
    for (const call of codexCalls) {
      check(
        call.argv.includes('exec') &&
          call.argv.includes('--sandbox') &&
          call.argv.includes('read-only') &&
          call.argv.includes('--ephemeral') &&
          call.argv.includes('--ignore-user-config'),
        'the Codex turn keeps the read-only, ephemeral, config-isolated argv',
        JSON.stringify(call.argv),
      );
      check(call.env.hasCodexHome === true, 'Codex receives its own CODEX_HOME to find its login');
    }
    for (const call of claudeCalls) {
      check(
        call.argv.includes('--safe-mode') &&
          call.argv.includes('--strict-mcp-config') &&
          call.argv.includes('--no-session-persistence') &&
          call.argv.includes('dontAsk') &&
          call.argv.includes('--tools') &&
          call.argv[call.argv.indexOf('--tools') + 1] === '',
        'the Claude turn keeps the no-tools, safe-mode, no-session argv',
        JSON.stringify(call.argv),
      );
      check(call.env.hasClaudeConfig === true, 'Claude receives its own CLAUDE_CONFIG_DIR to find its login');
    }

    const firstCodex = parsePromptEnvelope(codexCalls[0].stdin);
    check(firstCodex.history.length === 0, 'the first turn sends no history', JSON.stringify(firstCodex.history));
    check(firstCodex.prompt === FIRST_PROMPT, 'the first turn sends the current prompt');

    const claudeCall = parsePromptEnvelope(claudeCalls[0].stdin);
    assertArrayEqual(
      claudeCall.history,
      [
        { role: 'user', content: FIRST_PROMPT },
        { role: 'assistant', content: firstReply },
      ],
      'Claude receives the completed Codex exchange exactly once',
    );
    check(claudeCall.prompt === SECOND_PROMPT, 'Claude keeps the current prompt separate from history');
    check(
      claudeCall.history.every((message) => message.content !== SECOND_PROMPT),
      'Claude history excludes the current prompt',
    );

    const thirdCall = codexCalls.find(
      (call) => parsePromptEnvelope(call.stdin).prompt === THIRD_PROMPT,
    );
    check(thirdCall !== undefined, 'the third turn reached Codex');
    const thirdCodex = parsePromptEnvelope(thirdCall.stdin);
    assertArrayEqual(
      thirdCodex.history,
      [
        { role: 'user', content: FIRST_PROMPT },
        { role: 'assistant', content: firstReply },
        { role: 'user', content: SECOND_PROMPT },
        { role: 'assistant', content: secondReply },
      ],
      'the third turn carries both prior exchanges across the provider switches',
    );
    check(thirdCodex.prompt === THIRD_PROMPT, 'the third turn keeps the current prompt separate');

    const failedCall = codexCalls.find((call) => call.failed);
    check(failedCall !== undefined, 'one Codex turn failed deliberately');
    const failedEnvelope = parsePromptEnvelope(failedCall.stdin);
    const retryCall = codexCalls.find(
      (call) => !call.failed && parsePromptEnvelope(call.stdin).prompt === FAIL_PROMPT,
    );
    check(retryCall !== undefined, 'the retried turn reached the CLI');
    const retryEnvelope = parsePromptEnvelope(retryCall.stdin);
    assertArrayEqual(
      retryEnvelope.history,
      failedEnvelope.history,
      'Retry reuses the exact history snapshot of the failed attempt',
    );
    check(
      !failedEnvelope.history.some((message) => message.content === FAIL_PROMPT),
      'the failed prompt is never in its own history',
    );

    const crossCall = codexCalls.find(
      (call) => parsePromptEnvelope(call.stdin).prompt === CROSS_CHECK_PROMPT,
    );
    check(crossCall !== undefined, 'the cross-conversation turn reached the CLI');
    const crossEnvelope = parsePromptEnvelope(crossCall.stdin);
    check(
      !JSON.stringify(crossEnvelope.history).includes('OTHER-SECRET-999'),
      'the other conversation is absent from this conversation history',
    );
    check(
      crossEnvelope.history.length === 8,
      'the first conversation still owns its four completed exchanges before the retry',
      JSON.stringify(crossEnvelope.history.map((message) => message.role)),
    );

    const finalCall = codexCalls.find(
      (call) => parsePromptEnvelope(call.stdin).prompt === FINAL_PROMPT,
    );
    check(finalCall !== undefined, 'the final context turn reached the CLI');
    const finalEnvelope = parsePromptEnvelope(finalCall.stdin);
    assertArrayEqual(
      finalEnvelope.history,
      [
        { role: 'user', content: FIRST_PROMPT },
        { role: 'assistant', content: revisedFirst },
        { role: 'user', content: SECOND_PROMPT },
        { role: 'assistant', content: secondReply },
        { role: 'user', content: THIRD_PROMPT },
        { role: 'assistant', content: thirdReply },
        { role: 'user', content: FAIL_PROMPT },
        { role: 'assistant', content: retryReply },
        { role: 'user', content: CROSS_CHECK_PROMPT },
        { role: 'assistant', content: crossReply },
      ],
      'older-answer retry updates its original exchange in the ordered history',
    );
    check(
      !JSON.stringify(finalEnvelope.history).includes('OTHER-SECRET-999'),
      'the final history contains no other conversation',
    );
    check(
      !finalEnvelope.history.some((message) => message.content === FINAL_PROMPT),
      'the final history excludes the current prompt',
    );

    const stopCall = codexCalls.find((call) =>
      parsePromptEnvelope(call.stdin).prompt.includes('SLOW_TURN'),
    );
    check(stopCall !== undefined, 'the stopped turn reached the CLI');
    const afterStopCall = codexCalls.find(
      (call) => parsePromptEnvelope(call.stdin).prompt === 'After the stop, answer once.',
    );
    check(afterStopCall !== undefined, 'the turn after the Stop reached the CLI');
    check(
      parsePromptEnvelope(afterStopCall.stdin).history.length === 0,
      'a cancelled turn contributes nothing to later history',
    );

    const otherCall = codexCalls.find(
      (call) => parsePromptEnvelope(call.stdin).prompt === OTHER_PROMPT,
    );
    check(otherCall !== undefined, 'the other conversation turn reached the CLI');
    check(
      parsePromptEnvelope(otherCall.stdin).history.length === 0,
      'a new conversation starts with no history from the first one',
    );

    const totalHistoryCharacters = finalEnvelope.history.reduce(
      (sum, message) => sum + Array.from(message.content).length,
      0,
    );
    check(totalHistoryCharacters <= 32_768, 'the final history is inside the 32,768-character bound', String(totalHistoryCharacters));
    check(finalEnvelope.history.length <= 24, 'the final history is inside the 24-message bound');

    const unexpectedConsoleErrors = consoleErrors.filter(
      (message) => !/Failed to load resource: the server responded with a status of 502/.test(message),
    );
    check(
      unexpectedConsoleErrors.length === 0,
      'the UI logged no unexpected console or page errors',
      unexpectedConsoleErrors.slice(0, 2).join(' | '),
    );
    check(
      consoleErrors.length <= 1,
      'the only console error is the deliberate failed-turn 502',
      String(consoleErrors.length),
    );

    const summary = {
      pass: failures === 0,
      checks: results,
      shots: options.shots,
      appimage: options.appimage,
      backend: binary,
      transcript: {
        codex_calls: codexCalls.length,
        claude_calls: claudeCalls.length,
        final_history_messages: finalEnvelope.history.length,
        final_history_characters: totalHistoryCharacters,
      },
      no_real_model_call: true,
      credential_files_read: false,
    };
    if (options.summary) {
      fs.mkdirSync(path.dirname(options.summary), { recursive: true });
      fs.writeFileSync(options.summary, JSON.stringify(summary, null, 2));
    }
    log(`${results.length} checks passed`);
    if (options.keep) log(`kept temporary tree ${temporaryRoot}`);
    else fs.rmSync(temporaryRoot, { recursive: true, force: true });
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    if (server) await stopBackend(server);
    if (!options.keep) {
      try {
        fs.rmSync(temporaryRoot, { recursive: true, force: true });
      } catch {
        // Best effort.
      }
    }
  }
}

run().catch((error) => {
  console.error(`[subscription-e2e] FAILED: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
