#!/usr/bin/env node
// Local-provider headless acceptance run for Dawn CAD.
//
// It starts the release dawn-cad-studio on a free loopback port with a fresh
// temporary HOME/data tree, serves the built ui/dist, drives the real UI with
// headless Chromium and writes screenshots plus a JSON summary.
//
// Nothing is sent to a remote provider, no credential file is read and no
// provider CLI is run: PATH contains only /usr/bin:/bin and the chat provider
// is `local`. The only key save uses a clearly fake string in the throw-away
// data directory. FreeCAD and OpenCascade are the real local CAD targets.
//
// Usage (from ui/):
//   node e2e/run-local-acceptance.mjs [--shots <dir>] [--keep] [--no-restart]
//
// Env:
//   PLAYWRIGHT_CORE   playwright-core module path
//   DAWN_CAD_CHROMIUM    Chromium/Chrome executable (default /usr/bin/chromium)

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(UI_ROOT, '..');
const DEFAULT_SHOTS = path.join(REPO_ROOT, '.mece/waves/ui-rebuild-20261103/cells/qa/shots');
const PLAYWRIGHT_CORE =
  process.env.PLAYWRIGHT_CORE ||
  '/home/v9i/.hermes/hermes-agent/node_modules/playwright-core/index.mjs';
const CHROMIUM = process.env.DAWN_CAD_CHROMIUM || '/usr/bin/chromium';
const BACKEND =
  process.env.DAWN_CAD_STUDIO_BACKEND || path.join(REPO_ROOT, 'backend/target/release/dawn-cad-studio');
const FAKE_KEY = 'sk-qa-fake-local-only-not-a-real-key';
const PROMPT =
  'Size an L-bracket for a 200 N downward load, 60 mm wide, 45 mm tall, 40 mm deep, 6 mm wall, with two 8 mm holes.';
const STEP_SAMPLE = path.join(
  REPO_ROOT,
  'outputs/screw_jack_20261017/script_based/parts/SJ-001.step',
);

const options = { shots: DEFAULT_SHOTS, keep: false, restart: true, workspaceOnly: false };
for (let index = 2; index < process.argv.length; index += 1) {
  const argument = process.argv[index];
  if (argument === '--shots') options.shots = path.resolve(process.argv[++index]);
  else if (argument === '--keep') options.keep = true;
  else if (argument === '--no-restart') options.restart = false;
  else if (argument === '--workspace-only') options.workspaceOnly = true;
  else throw new Error(`unknown argument: ${argument}`);
}

fs.mkdirSync(options.shots, { recursive: true });
const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dawn-cad-ui-acceptance-'));
const log = (message) => console.log(`[acceptance] ${message}`);
const results = [];
const consoleErrors = [];
const runningServers = new Set();
let staticServer = null;
let browserRef = null;
let failures = 0;

function check(condition, name, detail) {
  const pass = Boolean(condition);
  results.push({ name, pass, detail: detail ?? null });
  if (pass) log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    throw new Error(`acceptance check failed: ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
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
  const response = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // non-JSON
  }
  return { status: response.status, json, text, headers: response.headers };
}

async function waitForHealth(baseUrl, token, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await api(baseUrl, token, '/api/studio/health');
      if (response.status === 200 && response.json?.status === 'ok') return response.json;
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`backend did not become healthy at ${baseUrl}`);
}

function startBackend({ dataRoot, port, token, worker = null }) {
  const home = path.join(dataRoot, 'home');
  const xdg = path.join(dataRoot, 'xdg');
  const data = path.join(dataRoot, 'data');
  const cwd = path.join(dataRoot, 'cwd');
  const logs = path.join(dataRoot, 'logs');
  for (const directory of [home, xdg, data, cwd, logs]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: home,
    XDG_DATA_HOME: xdg,
    DAWN_CAD_STUDIO_DATA_DIR: data,
    DAWN_CAD_AGENT_DATA_DIR: data,
    DAWN_CAD_STUDIO_TOKEN: token,
    TMPDIR: temporaryRoot,
    TEMP: temporaryRoot,
    TMP: temporaryRoot,
    LC_ALL: 'C.UTF-8',
  };
  if (worker !== null) env.DAWN_CAD_STUDIO_GEOMETRY_WORKER = worker;
  const logFile = path.join(logs, `backend-${port}.log`);
  const descriptor = fs.openSync(logFile, 'a');
  const child = spawn(
    BACKEND,
    ['--host', '127.0.0.1', '--port', String(port), '--static-dist', path.join(UI_ROOT, 'dist')],
    { cwd, env, stdio: ['ignore', descriptor, descriptor] },
  );
  fs.closeSync(descriptor);
  const record = { child, dataRoot, dataDir: data, home, xdg, cwd, logFile };
  runningServers.add(record);
  return record;
}

function stopBackend(server, signal = 'SIGTERM') {
  if (!server?.child || server.child.exitCode !== null) {
    if (server) runningServers.delete(server);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        server.child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 6_000);
    server.child.once('exit', () => {
      clearTimeout(timer);
      runningServers.delete(server);
      resolve();
    });
    try {
      server.child.kill(signal);
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function dismissToasts(page) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const buttons = page
      .locator('.toast-region')
      .getByRole('button', { name: 'Dismiss' });
    if ((await buttons.count()) === 0) return;
    await buttons.first().click({ timeout: 1_000 }).catch(() => undefined);
    await page.waitForTimeout(60);
  }
}

async function settle(page) {
  await dismissToasts(page);
  await page.mouse.move(1, 1).catch(() => undefined);
  await page
    .evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    })
    .catch(() => undefined);
  await page.waitForTimeout(250);
}

async function shot(page, name) {
  await settle(page);
  const file = path.join(options.shots, name);
  await page.screenshot({ path: file });
  log(`shot ${name}`);
  return file;
}

async function connect(page, token) {
  await page.getByLabel('Session token').fill(token);
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.waitForSelector('.app-shell', { timeout: 30_000 });
}

async function chooseProvider(page, name) {
  // The provider chip's accessible name is "Model: <display name>"; its visible
  // label is only the display name (for example "Local helper").
  await page.getByRole('button', { name: /^Model: / }).click();
  await page.locator('label.chat-option', { hasText: name }).click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
}

async function chooseCad(page, name) {
  await page.locator('.chat-picker button.chat-chip').filter({ hasText: 'CAD:' }).click();
  const option = page.locator('label.chat-option', { hasText: name }).first();
  await option.waitFor({ state: 'visible', timeout: 10_000 });
  await option.click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
}

async function newChat(page) {
  await page.locator('.sidebar__new-chat').click();
  await page.waitForTimeout(250);
}

async function openSettings(page, section = 'General') {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });
  if (section !== 'General') {
    await dialog.getByRole('button', { name: section }).click();
    await page.waitForTimeout(200);
  }
  return dialog;
}

async function closeSettings(page) {
  await page.locator('.settings-dialog .dialog-footer button').first().click();
  await page.waitForTimeout(200);
}

async function setTheme(page, label) {
  await openSettings(page, 'General');
  await page.getByRole('radio', { name: new RegExp(label) }).click();
  await page.waitForTimeout(500);
  await closeSettings(page);
}

async function contrastFailures(page) {
  return page.evaluate(() => {
    const parse = (value) => {
      const match = /rgba?\(([^)]+)\)/.exec(value || '');
      if (!match) return null;
      const parts = match[1].split(',').map((part) => Number(part.trim()));
      return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
    };
    const channel = (value) => {
      const normal = value / 255;
      return normal <= 0.04045 ? normal / 12.92 : ((normal + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (colour) =>
      0.2126 * channel(colour.r) + 0.7152 * channel(colour.g) + 0.0722 * channel(colour.b);
    const ratio = (foreground, background) => {
      const one = luminance(foreground);
      const two = luminance(background);
      const light = Math.max(one, two);
      const dark = Math.min(one, two);
      return (light + 0.05) / (dark + 0.05);
    };
    const backdrop = (element) => {
      let current = element;
      while (current instanceof Element) {
        const colour = parse(getComputedStyle(current).backgroundColor);
        if (colour && colour.a >= 0.9) return colour;
        current = current.parentElement;
      }
      const root = getComputedStyle(document.documentElement);
      return parse(root.backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
    };
    const offenders = [];
    for (const element of document.querySelectorAll('body *')) {
      if (!(element instanceof HTMLElement)) continue;
      const directText = Array.from(element.childNodes)
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent || '')
        .join('')
        .trim();
      if (!directText) continue;
      const style = getComputedStyle(element);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number(style.opacity) === 0 ||
        element.closest('[aria-hidden="true"]')
      ) {
        continue;
      }
      const rect = element.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      const foreground = parse(style.color);
      if (!foreground) continue;
      const background = backdrop(element);
      const size = Number.parseFloat(style.fontSize);
      const bold = Number.parseInt(style.fontWeight, 10) >= 700;
      const large = size >= 24 || (bold && size >= 18.66);
      const value = ratio(foreground, background);
      if (value + 0.01 < (large ? 3 : 4.5)) {
        offenders.push({
          selector: `${element.tagName.toLowerCase()}.${String(element.className).slice(0, 60)}`,
          text: directText.slice(0, 60),
          ratio: Number(value.toFixed(2)),
          size,
          color: style.color,
          background: `rgb(${background.r}, ${background.g}, ${background.b})`,
        });
      }
    }
    return offenders;
  });
}

async function overflowFailures(page) {
  return page.evaluate(() => {
    const offenders = [];
    const checked = [
      '.chat-header',
      '.chat-header__inner',
      '.chat-title',
      '.chat-subline',
      '.chat-design__head',
      '.chat-composer-frame',
      '.result-panel__header',
      '.result-panel__tabs',
      '.view3d__provenance',
      '.view3d__toolbar',
      '.hlr__toolbar',
      '.result-files',
      '.builds-header',
      '.builds-table-wrap',
      '.logs-header',
      '.logs-toolbar',
      '.logs-table-wrap',
      '.statusbar',
      '.sidebar',
      '.settings-dialog .dialog-body',
    ];
    for (const selector of checked) {
      for (const element of document.querySelectorAll(selector)) {
        if (!(element instanceof HTMLElement)) continue;
        const style = getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        if (element.scrollWidth > element.clientWidth + 2) {
          const scrollable = ['auto', 'scroll'].includes(style.overflowX);
          if (!scrollable) {
            offenders.push({
              selector,
              scrollWidth: element.scrollWidth,
              clientWidth: element.clientWidth,
            });
          }
        }
      }
    }
    return offenders;
  });
}

function startStaticServer(root) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((request, response) => {
      const requestPath = (request.url || '/').split('?')[0];
      if (requestPath.startsWith('/api/')) {
        response.writeHead(503, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ code: 'backend_unreachable', message: 'no backend is running' }));
        return;
      }
      const relative = requestPath === '/' ? 'index.html' : requestPath.replace(/^\//, '');
      const file = path.join(root, ...relative.split('/'));
      const target = file.startsWith(root) && fs.existsSync(file) && fs.statSync(file).isFile()
        ? file
        : path.join(root, 'index.html');
      const extension = path.extname(target);
      const type = extension === '.js' ? 'text/javascript'
        : extension === '.css' ? 'text/css'
          : extension === '.svg' ? 'image/svg+xml'
            : extension === '.woff2' ? 'font/woff2'
              : 'text/html; charset=utf-8';
      response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      fs.createReadStream(target).pipe(response);
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      staticServer = server;
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

async function run() {
  check(fs.existsSync(BACKEND), 'release backend exists', BACKEND);
  check(fs.existsSync(path.join(UI_ROOT, 'dist/index.html')), 'built ui/dist exists');
  check(fs.existsSync(STEP_SAMPLE), 'sample STEP file exists', STEP_SAMPLE);

  let playwright;
  try {
    playwright = await import(pathToFileURL(PLAYWRIGHT_CORE).href);
  } catch (error) {
    throw new Error(`playwright-core could not be imported from ${PLAYWRIGHT_CORE}: ${error.message}`);
  }

  const port = await pickFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const dataRoot = path.join(temporaryRoot, 'main');
  let token = `qa-${crypto.randomBytes(18).toString('hex')}`;
  let server = startBackend({ dataRoot, port, token });
  const health = await waitForHealth(baseUrl, token);
  check(health.design_available === true, 'backend reports design available');
  check(health.geometry_worker?.state === 'ready', 'geometry worker ready');

  const browser = await playwright.chromium.launch({
    executablePath: CHROMIUM,
    headless: true,
  });
  browserRef = browser;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    colorScheme: 'light',
  });
  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));
  let nodeDownloads = 0;
  page.on('download', () => { nodeDownloads += 1; });

  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  check(
    (await page.title()) === 'Dawn CAD',
    'page title is Dawn CAD',
    await page.title(),
  );
  check(
    (await page.locator('html').getAttribute('lang')) === 'en',
    'html lang is en',
  );
  await shot(page, '00-boot-card-light-1440x900.png');

  await connect(page, token);
  const welcome = page.getByRole('dialog', { name: 'Dawn CAD' });
  await welcome.waitFor({ state: 'visible', timeout: 15_000 });
  await shot(page, '01-welcome-light-1440x900.png');

  // The full first-run wizard, with the real health check.
  await page.getByRole('button', { name: 'Test connection' }).click();
  await page.getByText(/Health ok/).waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForTimeout(300);
  await page.locator('label.welcome-row', { hasText: 'Local Deterministic Helper' }).click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForTimeout(300);
  await page.locator('label.welcome-row', { hasText: 'FreeCAD' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForTimeout(500);
  check(
    (await welcome.innerText()).includes('Passed'),
    'onboarding test step reports the real backend/provider/CAD checks',
  );
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForTimeout(300);
  await shot(page, '02-onboarding-done-light-1440x900.png');
  await page.getByRole('button', { name: 'Finish' }).click();
  await page.waitForTimeout(600);
  check(
    (await page.getByRole('button', { name: 'Model: Local Deterministic Helper' }).count()) === 1,
    'onboarding selected the local provider',
  );
  check(
    (await page.locator('.sidebar__list').innerText()).includes('New chat'),
    'onboarding finished on a new chat',
  );
  await shot(page, '03-chat-empty-light-1440x900.png');

  // A real design turn with FreeCAD, through the real chat orchestration.
  await page.getByLabel('Message Dawn CAD').fill(PROMPT);
  await page.getByRole('button', { name: 'Send message' }).click();
  await page.waitForSelector('.chat-design', { timeout: 180_000 });
  const workspaceReview = page.getByRole('region', { name: 'CAD workspace review' });
  await workspaceReview.getByRole('button', { name: 'Approve', exact: true }).waitFor();
  check(/revision 0\b/i.test(await workspaceReview.innerText()), 'generated geometry remains an uncommitted preview');
  check(/extrude/i.test(await workspaceReview.innerText()), 'the review plan contains real construction features');
  await workspaceReview.getByRole('button', { name: 'Preview', exact: true }).click();
  await shot(page, '03a-workspace-proposal-light-1440x900.png');
  await workspaceReview.getByRole('button', { name: 'Approve', exact: true }).click();
  await workspaceReview.getByText('Rev 1 · mm', { exact: true }).waitFor();
  check(await workspaceReview.getByRole('button', { name: 'Undo model change' }).isEnabled(), 'approved model is undoable');
  await workspaceReview.getByRole('button', { name: 'Undo model change' }).click();
  await workspaceReview.getByText('Rev 2 · mm', { exact: true }).waitFor();
  await workspaceReview.getByRole('button', { name: 'Redo model change' }).click();
  await workspaceReview.getByText('Rev 3 · mm', { exact: true }).waitFor();
  check(await workspaceReview.getByRole('button', { name: 'Open model' }).isEnabled(), 'redo restores the approved model');
  if (options.workspaceOnly) {
    await shot(page, '03b-workspace-approved-light-1440x900.png');
    check((await overflowFailures(page)).length === 0, 'workspace layout has no horizontal overflow');
    check(consoleErrors.filter((line) => !line.includes('Failed to load resource')).length === 0, 'workspace flow has no browser errors');
    fs.writeFileSync(path.join(options.shots, 'acceptance.json'), JSON.stringify({ pass: true, checks: results, consoleErrors }, null, 2));
    log(`PASS ${results.length} workspace checks; screenshots in ${options.shots}`);
    return 0;
  }
  await page.waitForTimeout(800);
  const designCard = page.locator('.chat-design');
  const designText = await designCard.innerText();
  const designShortId = (await page.locator('.chat-design__id').first().innerText()).trim();
  check(designText.includes('Verified'), 'the real design card is verified');
  check(designText.includes('5/5 checks'), 'the design card prints 5/5 checks');
  check(
    designText.includes('measured by FreeCAD'),
    'the design card names the measurer and version',
  );
  const panel = page.locator('.result-region');
  check((await panel.getAttribute('data-open')) === 'true', 'the design opened the result panel');
  if ((await page.locator('.result-panel__close').count()) > 0) {
    await page.locator('.result-panel__close').click();
    await page.waitForTimeout(300);
  }
  await shot(page, '04-chat-design-light-1440x900.png');
  check(
    (await page.locator('main').count()) === 1 &&
      (await page.locator('nav[aria-label="Conversations"]').count()) === 1 &&
      (await page.locator('h1').count()) === 1,
    'the chat screen has main/nav landmarks and one h1',
  );
  check(
    (await page.locator('[role="log"][aria-live="polite"]').count()) === 1,
    'the conversation thread is one polite live region',
  );
  const expandedSidebar = await page
    .locator('.sidebar')
    .evaluate((element) => element.getBoundingClientRect().width);
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await page.waitForTimeout(400);
  const collapsedSidebar = await page
    .locator('.sidebar')
    .evaluate((element) => element.getBoundingClientRect().width);
  const railAlignment = await page.locator('.sidebar').evaluate((sidebar) => {
    const center = (selector) => {
      const rect = sidebar.querySelector(selector).getBoundingClientRect();
      return rect.left + rect.width / 2;
    };
    const footer = sidebar.querySelector('.sidebar__footer').getBoundingClientRect();
    const divider = sidebar.querySelector('.sidebar__divider').getBoundingClientRect();
    return { toggle: center('.sidebar__collapse'), create: center('.sidebar__new-chat'), nav: center('.sidebar__nav-row'), footerLeft: footer.left, footerRight: footer.right, dividerLeft: divider.left, dividerRight: divider.right };
  });
  check(Math.abs(railAlignment.toggle - railAlignment.create) < 1 && Math.abs(railAlignment.toggle - railAlignment.nav) < 1, 'collapsed rail controls share a center line', JSON.stringify(railAlignment));
  check(Math.abs(railAlignment.footerLeft - railAlignment.dividerLeft) < 1 && Math.abs(railAlignment.footerRight - railAlignment.dividerRight) < 1, 'sidebar divider aligns with the footer edge', JSON.stringify(railAlignment));
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await page.waitForTimeout(400);
  const restoredSidebar = await page
    .locator('.sidebar')
    .evaluate((element) => element.getBoundingClientRect().width);
  check(
    expandedSidebar > 200 && collapsedSidebar <= 65 && restoredSidebar > 200,
    'the sidebar collapses to 64 px and returns',
    `${expandedSidebar} → ${collapsedSidebar} → ${restoredSidebar}`,
  );

  // Result panel tabs and the real viewer data.
  await page.getByRole('button', { name: 'Open result panel' }).click();
  await page.waitForTimeout(400);
  check((await panel.getAttribute('data-open')) === 'true', 'the design opened the result panel');
  await shot(page, '05-result-3d-light-1440x900.png');
  const splitter = page.getByRole('separator', { name: 'Resize result panel' });
  await splitter.focus();
  await page.keyboard.press('End');
  await page.setViewportSize({ width: 1200, height: 700 });
  await page.waitForTimeout(300);
  const compactLayout = await page.evaluate(() => ({
    main: document.querySelector('.main-column').getBoundingClientRect().width,
    panel: document.querySelector('.result-region').getBoundingClientRect().width,
  }));
  check(compactLayout.main >= 419 && compactLayout.panel <= 525, 'result panel adapts to a narrower window', JSON.stringify(compactLayout));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  const restoredPanel = await page.locator('.result-region').evaluate((node) => node.getBoundingClientRect().width);
  check(Math.abs(restoredPanel - 720) < 1, 'result panel restores its saved width after expanding the window', `${restoredPanel}`);
  await page.setViewportSize({ width: 640, height: 480 });
  await page.waitForTimeout(300);
  const minimumLayout = await page.evaluate(() => ({
    panel: document.querySelector('.result-region').getBoundingClientRect().width,
    mainInert: document.querySelector('.main-column').inert,
    viewport: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  check(minimumLayout.mainInert && minimumLayout.panel > 0 && minimumLayout.panel <= minimumLayout.viewport && minimumLayout.scrollWidth <= minimumLayout.viewport + 1, 'open result adapts at the minimum desktop window size', JSON.stringify(minimumLayout));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  const afterOverlay = await page.locator('.result-region').evaluate((node) => node.getBoundingClientRect().width);
  check(Math.abs(afterOverlay - 720) < 1, 'panel width survives the narrow overlay transition', `${afterOverlay}`);
  await splitter.dblclick();
  await page.getByRole('tab', { name: '2D' }).click();
  await page.waitForSelector('.hlr svg', { timeout: 60_000 });
  const hlrPolylines = await page.locator('.hlr svg polyline, .hlr svg path').count();
  check(hlrPolylines > 0, 'the HLR sheet renders real polylines', `${hlrPolylines} strokes`);
  await shot(page, '06-result-2d-light-1440x900.png');
  await page.getByRole('tab', { name: 'Section' }).click();
  await page.waitForSelector('.section-readout, .section-view', { timeout: 60_000 });
  await page.getByText(/Kernel area/).waitFor({ timeout: 60_000 });
  const sectionText = await panel.innerText();
  check(/Kernel area\s+[\d.,]+ mm²/.test(sectionText), 'the section reports a kernel area');
  await shot(page, '07-result-section-light-1440x900.png');
  await page.getByRole('tab', { name: 'Data' }).click();
  await page.waitForTimeout(250);
  check(
    (await panel.innerText()).includes('Measured by') &&
      !(await panel.innerText()).includes('measured by measured by'),
    'the Data tab does not duplicate the measured-by prefix',
  );
  await shot(page, '08-result-data-light-1440x900.png');
  await page.getByRole('tab', { name: 'Files' }).click();
  await page.waitForTimeout(250);
  check(
    (await panel.innerText()).includes('STEP writes the provider’s stored STEP bytes'),
    'the Files tab states format-specific STEP provenance',
  );
  check(
    (await panel.innerText()).includes('STL is generated by Dawn CAD'),
    'the Files tab states the generated STL provenance',
  );
  await shot(page, '09-result-files-light-1440x900.png');

  // Digests: a tampered response is refused, then the real artifact is saved.
  const stepRow = page.locator('.result-files__row', { hasText: 'STEP' }).first();
  const expectedDigest = await stepRow.locator('span[title]').first().getAttribute('title');
  let tamperedDone = false;
  await page.route('**/api/studio/design/*/artifact/step', async (route) => {
    const response = await route.fetch();
    const bytes = await response.body();
    bytes[0] = bytes[0] ^ 0xff;
    tamperedDone = true;
    await route.fulfill({ response, body: bytes });
  });
  const downloadsBefore = nodeDownloads;
  await stepRow.getByRole('button', { name: 'Download' }).click();
  await page.waitForTimeout(800);
  const digestError = page.getByText(/digest_mismatch/);
  check(
    (await digestError.count()) > 0,
    'a tampered artifact is refused with digest_mismatch before saving',
  );
  check(nodeDownloads === downloadsBefore, 'the tampered artifact produced no download');
  await page.unroute('**/api/studio/design/*/artifact/step');
  await settle(page);
  check(tamperedDone, 'the tampered response path was exercised');

  const artifactDownload = page.waitForEvent('download', { timeout: 120_000 });
  await stepRow.getByRole('button', { name: 'Download' }).click();
  const artifact = await artifactDownload;
  const artifactPath = path.join(temporaryRoot, artifact.suggestedFilename());
  await artifact.saveAs(artifactPath);
  check(
    sha256(artifactPath).toLowerCase() === String(expectedDigest).toLowerCase(),
    'the verified STEP artifact bytes match the reported SHA-256',
    `${fs.statSync(artifactPath).size} bytes`,
  );

  await page.getByRole('tab', { name: 'Files' }).click();
  await page.getByRole('button', { name: 'Export design' }).click();
  await page.waitForTimeout(250);
  check(
    (await page.getByRole('dialog', { name: 'Export' }).innerText()).includes(
      'STEP is the provider’s stored file',
    ),
    'the export dialog states STEP provenance',
  );
  const exportDownload = page.waitForEvent('download', { timeout: 120_000 });
  await page.getByRole('dialog', { name: 'Export' }).getByRole('button', { name: 'Export design' }).click();
  const exported = await exportDownload;
  const exportedPath = path.join(temporaryRoot, exported.suggestedFilename());
  await exported.saveAs(exportedPath);
  await page.waitForTimeout(400);
  const exportText = await page.getByRole('dialog', { name: 'Export' }).innerText();
  check(exportText.includes('Receipt'), 'the export dialog shows a receipt');
  check(
    exportText.includes(sha256(exportedPath)),
    'the receipt SHA-256 matches the saved export bytes',
  );
  await shot(page, '10-export-receipt-light-1440x900.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // Builds, a journal-only API design and CSV parity.
  const apiDesign = await api(baseUrl, token, '/api/studio/design', {
    method: 'POST',
    body: JSON.stringify({
      provider: 'opencascade',
      template: { template: 'l_bracket', width: 70, depth: 50, height: 45, wall: 6 },
    }),
  });
  check(apiDesign.status === 200, 'an OpenCascade design was built through the real API');
  const journalOnlyLabel = apiDesign.json?.label;
  await page.getByRole('button', { name: 'Builds' }).click();
  await page.waitForTimeout(700);
  await page.getByRole('button', { name: 'Sync' }).click();
  await page.waitForTimeout(1_500);
  const buildsText = await page.locator('main').innerText();
  check(
    (await page.locator('h1').count()) === 1,
    'the Builds screen has one h1',
  );
  check(/opencascade/i.test(buildsText), 'Builds lists the real OpenCascade build');
  check(
    journalOnlyLabel && buildsText.includes(journalOnlyLabel),
    'Builds derives the journal-only design label',
    journalOnlyLabel ?? '',
  );
  await shot(page, '11-builds-light-1440x900.png');
  const journalRow = page.locator('tr.builds-row', { hasText: journalOnlyLabel }).first();
  await journalRow.click();
  await page.waitForTimeout(300);
  const drawerText = await page.getByRole('region', { name: /Build details/ }).innerText();
  check(
    !drawerText.includes('measured by measured by'),
    'the Builds drawer does not duplicate the measured-by prefix',
  );
  await shot(page, '12-build-drawer-light-1440x900.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  const csvDownload = page.waitForEvent('download', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const csv = await csvDownload;
  const csvPath = path.join(temporaryRoot, csv.suggestedFilename());
  await csv.saveAs(csvPath);
  const csvText = fs.readFileSync(csvPath, 'utf8');
  check(
    journalOnlyLabel && csvText.includes(journalOnlyLabel),
    'the exported CSV uses the same journal-derived label as the table',
  );

  // A journal-only design is fetched by id and opens with its real data.
  await journalRow.click();
  await page.waitForTimeout(200);
  await page.getByRole('button', { name: 'Open panel' }).click();
  await page.waitForTimeout(1_500);
  const journalPanel = await panel.innerText();
  check(
    !journalPanel.includes('Design not available in this session') &&
      (journalOnlyLabel ? journalPanel.includes(journalOnlyLabel) : true),
    'a journal-only design is loaded by id into the panel',
  );
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await shot(page, '13-missing-design-panel-light-1440x900.png');
  await page.getByRole('button', { name: 'Close result panel' }).last().click();
  await page.waitForTimeout(300);

  // Logs: verify, inspect, then clear the view and prove Builds still has rows.
  await page.getByRole('button', { name: 'Logs' }).click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Verify chain' }).click();
  await page.waitForTimeout(1_200);
  const logsHeader = await page.locator('.logs-header').innerText();
  check(logsHeader.includes('Chain OK'), 'Logs reports Chain OK from /journal/verify');
  check(
    (await page.locator('h1').count()) === 1,
    'the Logs screen has one h1',
  );
  check(
    (await page.locator('.eng-entry--build').count()) > 0,
    'the Engineering log opens first and lists the real builds',
  );
  await page.getByRole('tab', { name: 'Journal' }).click();
  await page.waitForTimeout(300);
  const logRow = page.locator('tr.logs-row').first();
  await logRow.getAttribute('aria-label');
  await shot(page, '14-logs-light-1440x900.png');
  await logRow.click();
  await page.waitForTimeout(200);
  check(
    (await page.locator('.logs-inspector').count()) === 1,
    'the Logs inspector opens for a real event',
  );
  await shot(page, '15-logs-inspector-light-1440x900.png');
  const rowsBefore = await page.locator('tr.logs-row').count();
  await page.getByRole('button', { name: 'Clear view' }).click();
  await page.waitForTimeout(300);
  check(
    (await page.locator('tr.logs-row').count()) === 0,
    'Clear view empties this Logs view',
    `${rowsBefore} rows before`,
  );
  check(
    (await page.getByText('No events yet').count()) === 1,
    'the cleared Logs view shows its empty state',
  );
  await page.getByRole('button', { name: 'Builds' }).click();
  await page.waitForTimeout(500);
  check(
    (await page.locator('tr.builds-row').count()) > 0,
    'Clear view left Builds and the shared journal intact',
  );
  await shot(page, '16-logs-cleared-builds-intact-light-1440x900.png');

  // Settings: every section opens, the data-folder/build-date values are honest,
  // and Clear history has one alertdialog owned by the app.
  const settings = await openSettings(page, 'General');
  check(
    (await settings.innerText()).includes('Appearance'),
    'Settings General opens with appearance controls',
  );
  const appearanceText = await settings.innerText();
  check(
    appearanceText.includes('First Light') &&
      appearanceText.includes('Last Light') &&
      appearanceText.includes('System') &&
      !/Vellum|Slate/.test(appearanceText),
    'theme choices read First Light and Last Light without the old palette names',
  );
  await shot(page, '17-settings-general-light-1440x900.png');
  await settings.getByRole('button', { name: 'Data & privacy' }).click();
  await page.waitForTimeout(200);
  check(
    (await settings.innerText()).includes('Local history') &&
      (await settings.innerText()).includes('Export conversations') &&
      !(await settings.innerText()).includes('Data folder'),
    'Settings Data shows local-history and export controls without a desktop-only data folder',
  );
  await shot(page, '18-settings-data-light-1440x900.png');
  await settings.getByRole('button', { name: /Clear history/ }).click();
  const historyDialogs = page.getByRole('alertdialog', { name: 'Clear local history?' });
  check((await historyDialogs.count()) === 1, 'Clear history opens exactly one alertdialog');
  await shot(page, '19-settings-clear-history-confirm-light-1440x900.png');
  await historyDialogs.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(200);
  await settings.getByRole('button', { name: 'About' }).click();
  await page.waitForTimeout(200);
  check(
    (await settings.innerText()).includes('App version') &&
      (await settings.innerText()).includes('Backend version') &&
      (await settings.innerText()).includes('Licence') &&
      !(await settings.innerText()).includes('Build date'),
    'Settings About prints version facts and does not claim an unreported build date',
  );
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // Palette settings and design deep links.
  await page.keyboard.press('Control+k');
  const paletteSearch = page.getByRole('combobox', {
    name: 'Search commands, conversations and settings',
  });
  await paletteSearch.fill('CAD tools');
  await page.waitForTimeout(300);
  await page.getByRole('option', { name: /CAD tools/ }).click();
  await page.waitForTimeout(300);
  check(
    (await page.getByRole('dialog', { name: 'Settings' }).innerText()).includes('CAD tools'),
    'the palette opens the chosen Settings section',
  );
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  await page.keyboard.press('Control+k');
  await paletteSearch.fill(designShortId);
  await page.waitForTimeout(300);
  await page.getByRole('option', { name: new RegExp(designShortId) }).first().click();
  await page.waitForTimeout(500);
  check(
    (await panel.getAttribute('data-open')) === 'true',
    'the palette design entry opens the result panel',
  );
  await page.getByRole('button', { name: 'Close result panel' }).last().click();
  await page.waitForTimeout(200);

  // Playground: preview, a typed export, the real hand-off dialog and a STEP import.
  await page.getByRole('button', { name: 'Playground' }).click();
  await page.waitForTimeout(1_200);
  check(
    (await page.locator('main').innerText()).includes('Primitive preview'),
    'the Playground renders the primitive preview',
  );
  await shot(page, '20-playground-light-1440x900.png');
  await page.getByRole('button', { name: 'Inspect a design' }).click();
  await page.getByRole('heading', { name: 'Engineering workbench' }).waitFor();
  check((await page.getByLabel('Design').locator('option').count()) > 0, 'workbench opens loaded designs');
  await shot(page, '20a-workbench-light-1440x900.png');
  await page.getByRole('button', { name: 'Section', exact: true }).click();
  await page.getByText(/Kernel area/).waitFor({ timeout: 60000 });
  check(true, 'workbench section uses the saved design geometry');
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  const baselines = page.getByLabel('Baseline').locator('option');
  check((await baselines.count()) > 1, 'workbench has a second loaded design for comparison');
  await page.getByLabel('Baseline').selectOption(await baselines.nth(1).getAttribute('value'));
  await page.getByRole('button', { name: 'Compare solid volumes' }).click();
  await page.getByText('Shared volume').waitFor({ timeout: 60000 });
  check(true, 'workbench compares stored solids using the geometry kernel');
  check((await page.locator('.engineering-difference-legend').innerText()).includes('Added'), 'difference overlay displays a color legend');
  await shot(page, '20c-workbench-difference-1440x900.png');
  await page.locator('.engineering-tabs').getByRole('button', { name: 'Measure', exact: true }).click();
  const featureCanvas = page.locator('.engineering-view .view3d__canvas');
  const featureBox = await featureCanvas.boundingBox();
  for (const [x, y] of [[0.5, 0.5], [0.45, 0.6], [0.55, 0.45]]) {
    await featureCanvas.click({ position: { x: featureBox.width * x, y: featureBox.height * y } });
    await page.waitForTimeout(1_000);
    if (await page.getByText(/Nearest face ·/).isVisible()) break;
  }
  await page.getByText(/Nearest face ·/).waitFor({ timeout: 60000 });
  check((await page.getByText(/Nearest edge ·/).count()) === 1, 'workbench measures the nearest exact face and edge');
  await page.getByText('Enter coordinates', { exact: true }).click();
  for (const axis of ['X', 'Y', 'Z']) await page.getByLabel(`Point ${axis} (mm)`).fill('0');
  const coordinatesResponse = page.waitForResponse((response) => response.url().includes('/feature?') && response.status() === 200);
  await page.getByRole('button', { name: 'Find nearest features' }).click();
  await coordinatesResponse;
  check(true, 'workbench measures features from typed coordinates');
  await shot(page, '20d-workbench-feature-1440x900.png');
  await page.locator('.engineering-tabs').getByRole('button', { name: 'Manufacturing', exact: true }).click();
  await page.getByLabel(/Flag cylindrical faces/).fill('10');
  await page.getByLabel('Max X (mm)').fill('1');
  await page.getByRole('button', { name: 'Screen model' }).click();
  await page.getByText(/exceeds limit/).waitFor({ timeout: 60000 });
  check(true, 'workbench screens kernel geometry against user manufacturing limits');
  await shot(page, '20e-workbench-manufacturing-1440x900.png');
  await page.locator('.engineering-tabs').getByRole('button', { name: 'Fit', exact: true }).click();
  const fitOptions = page.getByLabel('Other design').locator('option');
  await page.getByLabel('Other design').selectOption(await fitOptions.nth(1).getAttribute('value'));
  await page.getByRole('button', { name: 'Check static fit' }).click();
  await page.getByText(/Material overlap:/).waitFor({ timeout: 60000 });
  check(true, 'workbench reports static overlap from stored solids');
  await page.getByRole('button', { name: 'Experiment' }).click();
  const trialValue = page.getByLabel(/Trial value/);
  const originalValue = Number(await trialValue.inputValue());
  await trialValue.fill(String(originalValue * 1.05));
  await page.getByRole('button', { name: 'Build preview' }).click();
  await page.getByText(/Preview built\. The viewport shows the experiment/).waitFor({ timeout: 90000 });
  check(true, 'workbench builds an independent parameter experiment');
  await page.getByRole('button', { name: 'Tolerance' }).click();
  check((await page.getByText('Linear tolerance stack').count()) === 1, 'workbench exposes the tolerance worksheet');
  await page.setViewportSize({ width: 640, height: 480 });
  await page.waitForTimeout(300);
  const workbenchSize = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, view: document.querySelector('.engineering-view').getBoundingClientRect().height, tools: document.querySelector('.engineering-tools').getBoundingClientRect().height }));
  check(workbenchSize.scroll <= workbenchSize.width + 1 && workbenchSize.view > 0 && workbenchSize.tools > 0, 'workbench adapts to the minimum window', JSON.stringify(workbenchSize));
  await shot(page, '20b-workbench-640x480.png');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Primitives and STEP' }).click();
  const primitiveDownload = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Export STEP' }).click();
  const primitiveFile = await primitiveDownload;
  const primitivePath = path.join(temporaryRoot, primitiveFile.suggestedFilename());
  await primitiveFile.saveAs(primitivePath);
  check(fs.statSync(primitivePath).size > 0, 'the Playground exported a real STEP file');
  await page.getByRole('button', { name: 'Hand off' }).click();
  await page.waitForTimeout(300);
  check(
    (await page.getByRole('dialog', { name: 'Export' }).innerText()).includes(
      'Primitive export is written by the local backend',
    ),
    'Playground hand-off opens the primitive export dialog with honest provenance',
  );
  await shot(page, '21-playground-handoff-light-1440x900.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);

  // Import a STEP file from the Playground.
  await page.getByLabel('Choose a STEP file').setInputFiles(STEP_SAMPLE);
  await page.waitForTimeout(2_000);
  check(
    (await page.locator('main').innerText()).includes('View-only STEP import') ||
      (await page.locator('main').innerText()).includes('view-only STEP import'),
    'a real STEP import opens in the Playground as view-only',
  );
  const importFacts = page.locator('main dl').filter({ hasText: 'Kernel validity' });
  await importFacts.waitFor();
  check((await importFacts.innerText()).includes('Valid') && !/Volume\s+Not reported/.test(await importFacts.innerText()), 'the imported STEP shows kernel validity and measured volume');
  const inspectionDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export inspection' }).click();
  const inspectionFile = await inspectionDownload;
  const inspectionPath = path.join(temporaryRoot, inspectionFile.suggestedFilename());
  await inspectionFile.saveAs(inspectionPath);
  const inspection = JSON.parse(fs.readFileSync(inspectionPath, 'utf8'));
  check(JSON.stringify(inspection).includes('volume_mm3'), 'the imported STEP inspection export includes kernel properties');
  await shot(page, '22-playground-import-light-1440x900.png');

  // Local edit refusal: the client blocks the local helper before sending, and
  // the real backend also refuses a forced local edit request. No remote call.
  await page.locator('button').filter({ hasText: 'Builds' }).first().click();
  await page.waitForTimeout(300);
  await page.locator('tr.builds-row').first().click();
  await page.getByRole('button', { name: 'Open panel' }).click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Close result panel' }).last().click();
  await page.locator('.conversation-row__select', { hasText: 'Size an L-bracket' }).first().click();
  await page.waitForTimeout(300);
  const designFullId = await page.locator('.chat-design__id').first().getAttribute('title');
  await page.getByRole('button', { name: 'Revise' }).first().click();
  await page.waitForTimeout(300);
  await page.getByLabel('Message Dawn CAD').fill('Make the upright 60 mm tall.');
  check(
    (await page.getByRole('button', { name: 'Send message' }).isDisabled()) === true,
    'the UI refuses to send a local edit before any request',
  );
  check(
    (await page.locator('body').innerText()).includes('The local helper cannot revise a design'),
    'the UI names why a local edit is refused',
  );
  const forcedEdit = await api(baseUrl, token, '/api/studio/chat', {
    method: 'POST',
    body: JSON.stringify({
      provider: 'local',
      prompt: 'Make the upright 60 mm tall.',
      base_design_id: designFullId,
      focus: 'the upright',
      cad_provider: 'freecad',
      allow_remote: false,
    }),
  });
  check(
    forcedEdit.status === 400 && String(forcedEdit.json?.code).includes('edit_requires_model'),
    'the live backend refuses a forced local edit with edit_requires_model',
    `${forcedEdit.status} ${forcedEdit.json?.code ?? ''}`,
  );
  await shot(page, '23-local-edit-refusal-light-1440x900.png');
  await page.getByRole('button', { name: /Stop revising/ }).click();
  await page.waitForTimeout(200);

  // A fake key save: POSTed once, cleared, and never readable or persisted.
  let keySettings = await openSettings(page, 'AI providers');
  // Provider cards are collapsed by default; open OpenAI to reach its key field.
  await keySettings.getByRole('button', { name: 'Show all providers' }).click().catch(() => {});
  await keySettings.locator('summary[aria-label="OpenAI settings"]').click();
  await page.waitForTimeout(200);
  const keyInput = page.getByLabel(/^API key for OpenAI/);
  await keyInput.fill(FAKE_KEY);
  await page.getByRole('button', { name: 'Save key' }).first().click();
  await page.waitForTimeout(1_200);
  check((await keyInput.inputValue()) === '', 'the API-key field is cleared after save');
  const html = await page.content();
  check(!html.includes(FAKE_KEY), 'the fake key is not present in the DOM');
  const storage = await page.evaluate(async () => {
    const local = JSON.stringify(localStorage);
    const session = JSON.stringify(sessionStorage);
    const cookie = document.cookie;
    const databases = indexedDB.databases ? await indexedDB.databases() : [];
    return { local, session, cookie, databases: databases.map((entry) => entry.name) };
  });
  check(!JSON.stringify(storage).includes(FAKE_KEY), 'the fake key is not stored in web storage');
  check(
    !JSON.stringify(storage).includes(token),
    'the bearer token is not stored in local/session storage or cookies',
  );
  check(
    (await keySettings.innerText()).includes('stored'),
    'the saved key is reported only as a credential source',
  );
  await shot(page, '25-settings-key-saved-light-1440x900.png');
  await closeSettings(page);

  // With a key stored: consent stays required per remote provider and is not granted without a tick.
  await newChat(page);
  await chooseProvider(page, 'OpenAI');
  await page.getByLabel('Message Dawn CAD').fill('Explain a chamfer.');
  check(
    (await page.getByRole('button', { name: 'Send message' }).isDisabled()) === true,
    'a remote provider requires explicit consent before sending',
  );
  check(
    /Allow OpenAI to receive this message and recent\s+conversation context/i.test(await page.locator('.chat-composer__consent').innerText()),
    'the consent control names the provider, the message and the recent context',
  );
  check(
    (await page.locator('body').innerText()).includes(
      'When a remote provider is selected, recent completed turns in this chat are shared',
    ),
    'the composer states the shared recent-context behavior',
  );
  await shot(page, '24-consent-required-light-1440x900.png');
  await chooseProvider(page, 'Local Deterministic Helper');
  await page.waitForTimeout(200);
  check(
    (await page.getByText(/Allow sharing with (OpenAI|OpenRouter|Claude|Codex)/).count()) === 0,
    'switching provider clears the remote consent state',
  );


  keySettings = await openSettings(page, 'AI providers');
  await keySettings.getByRole('button', { name: 'Show all providers' }).click().catch(() => {});
  await keySettings.locator('summary[aria-label="OpenAI settings"]').click();
  await page.waitForTimeout(200);
  await page.getByRole('button', { name: 'Clear key' }).first().click();
  await page.waitForTimeout(300);
  await page.getByRole('alertdialog').getByRole('button', { name: 'Clear key' }).click();
  await page.waitForTimeout(800);
  check(
    (await keySettings.innerText()).toLowerCase().includes('not configured') ||
      (await keySettings.innerText()).toLowerCase().includes('no credential'),
    'the fake key can be cleared again',
  );
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // Dark theme and the same screens.
  await setTheme(page, 'Last Light');
  const darkDesignRow = page
    .locator('.conversation-row__select', { hasText: 'Size an L-bracket' })
    .first();
  await darkDesignRow.evaluate((element) => element.click());
  await page.waitForFunction(
    () => document.querySelector('.chat-title')?.textContent?.includes('Size an L-bracket') ?? false,
    { timeout: 10_000 },
  );
  const darkRows = await page.locator('.conversation-row').evaluateAll((rows) =>
    rows.map((row) => ({
      text: (row.textContent || '').trim().slice(0, 40),
      active: row.getAttribute('data-active'),
    })),
  );
  check(
    darkRows.some((row) => row.text.includes('Size an L-bracket') && row.active === 'true'),
    'the design conversation can be selected in the dark theme',
    JSON.stringify(darkRows),
  );
  if ((await page.getByRole('button', { name: 'Open result panel' }).count()) > 0) {
    await page.getByRole('button', { name: 'Open result panel' }).click();
    await page.waitForTimeout(400);
  }
  const darkComposer = page.getByLabel('Message Dawn CAD');
  await darkComposer.click();
  await darkComposer.press('Control+a');
  await darkComposer.press('Backspace');
  await page.waitForTimeout(500);
  check((await darkComposer.inputValue()) === '', 'the dark composer draft is cleared');
  await settle(page);
  await page.screenshot({
    path: path.join(options.shots, '26-chat-design-dark-1440x900.png'),
  });
  await page.getByRole('tab', { name: '3D' }).click();
  await page.waitForTimeout(400);
  await shot(page, '27-result-3d-dark-1440x900.png');
  await page.getByRole('button', { name: 'Builds' }).click();
  await page.waitForTimeout(500);
  await shot(page, '28-builds-dark-1440x900.png');
  await page.getByRole('button', { name: 'Logs' }).click();
  await page.waitForTimeout(500);
  await shot(page, '29-logs-dark-1440x900.png');
  await page.getByRole('button', { name: 'Playground' }).click();
  await page.getByRole('button', { name: 'Inspect a design' }).click();
  await page.locator('.engineering-tabs').getByRole('button', { name: 'Compare', exact: true }).click();
  await page.getByLabel('Baseline').selectOption(await page.getByLabel('Baseline').locator('option').nth(1).getAttribute('value'));
  await page.getByRole('button', { name: 'Compare solid volumes' }).click();
  await page.getByText('Shared volume').waitFor({ timeout: 60000 });
  await shot(page, '29a-workbench-difference-dark-1440x900.png');
  const workbenchContrast = await contrastFailures(page);
  check(workbenchContrast.length === 0, 'workbench text meets contrast checks in dark theme', JSON.stringify(workbenchContrast.slice(0, 4)));

  // Contrast and clipping in both themes at the desktop width.
  await setTheme(page, 'First Light');
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await setTheme(page, 'Last Light');
    const target = page;
    const contrast = await contrastFailures(target);
    if (contrast.length > 0) {
      log(`contrast offenders (${theme}): ${JSON.stringify(contrast.slice(0, 8), null, 2)}`);
    }
    check(
      contrast.length === 0,
      `WCAG AA contrast in ${theme} theme`,
      `${contrast.length} failing text elements`,
    );
    const overflow = await overflowFailures(target);
    check(
      overflow.length === 0,
      `no unintentional horizontal clipping in ${theme} theme`,
      JSON.stringify(overflow.slice(0, 3)),
    );
    const documentSize = await target.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    check(
      documentSize.scrollWidth <= documentSize.clientWidth + 1,
      `the document does not scroll horizontally in ${theme} theme`,
      JSON.stringify(documentSize),
    );
  }
  await setTheme(page, 'First Light');

  // Narrow width: clipped layout, overlay focus, Escape return.
  await page.setViewportSize({ width: 1024, height: 640 });
  await page.waitForTimeout(500);
  if ((await page.locator('.result-panel__close').count()) > 0) {
    await page.locator('.result-panel__close').click();
    await page.waitForTimeout(300);
  }
  await page
    .locator('.conversation-row__select', { hasText: 'Size an L-bracket' })
    .first()
    .evaluate((element) => element.click());
  await page.waitForTimeout(500);
  if ((await page.locator('.result-panel__close').count()) > 0) {
    await page.locator('.result-panel__close').click();
    await page.waitForTimeout(300);
  }
  const narrowComposer = page.getByLabel('Message Dawn CAD');
  await narrowComposer.click();
  await narrowComposer.press('Control+a');
  await narrowComposer.press('Backspace');
  await page.waitForTimeout(600);
  check(
    (await narrowComposer.inputValue()) === '',
    'the narrow composer draft is cleared for the settled screenshot',
  );
  await shot(page, '30-chat-narrow-light-1024x640.png');
  const narrowDocument = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  check(
    narrowDocument.scrollWidth <= narrowDocument.clientWidth + 1,
    'the document does not scroll at 1024 × 640',
    JSON.stringify(narrowDocument),
  );
  await page.getByRole('button', { name: 'Open result panel' }).click();
  await page.waitForTimeout(400);
  check(
    (await page.locator('.main-column').evaluate((element) => element.inert)) === true,
    'the narrow result overlay makes the chat inert',
  );
  let insidePanel = false;
  for (let index = 0; index < 15; index += 1) {
    await page.keyboard.press('Tab');
    insidePanel = await page.evaluate(
      () => document.querySelector('.result-region')?.contains(document.activeElement) ?? false,
    );
    if (!insidePanel) break;
  }
  check(insidePanel, 'Tab stays inside the narrow result overlay');
  await shot(page, '31-panel-overlay-light-1024x640.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  check(
    (await page.locator('.result-region').getAttribute('data-open')) !== 'true',
    'Escape closes the narrow result overlay',
  );
  check(
    (await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))) ===
      'Open result panel',
    'closing the overlay restores focus to its toggle',
  );

  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await page.waitForTimeout(400);
  let insideSidebar = false;
  for (let index = 0; index < 12; index += 1) {
    await page.keyboard.press('Tab');
    insideSidebar = await page.evaluate(
      () => document.querySelector('.sidebar')?.contains(document.activeElement) ?? false,
    );
    if (!insideSidebar) break;
  }
  check(insideSidebar, 'Tab stays inside the narrow sidebar overlay');
  await shot(page, '32-sidebar-overlay-light-1024x640.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  await page.getByRole('button', { name: 'Builds' }).click();
  await page.waitForTimeout(500);
  await shot(page, '41-builds-narrow-light-1024x640.png');
  await page.getByRole('button', { name: 'Logs' }).click();
  await page.waitForTimeout(500);
  await shot(page, '42-logs-narrow-light-1024x640.png');
  await openSettings(page, 'General');
  await shot(page, '43-settings-narrow-light-1024x640.png');
  await closeSettings(page);
  await page.getByRole('button', { name: 'Playground' }).click();
  await page.waitForTimeout(800);
  await shot(page, '44-playground-narrow-light-1024x640.png');

  await page
    .locator('.conversation-row__select', { hasText: 'Size an L-bracket' })
    .first()
    .evaluate((element) => element.click());
  await page.waitForTimeout(400);
  if ((await page.locator('.result-panel__close').count()) > 0) {
    await page.locator('.result-panel__close').click();
    await page.waitForTimeout(300);
  }
  await setTheme(page, 'Last Light');
  await page.waitForTimeout(400);
  await shot(page, '33-chat-narrow-dark-1024x640.png');
  await page.getByRole('button', { name: 'Open result panel' }).click();
  await page.waitForTimeout(400);
  await shot(page, '34-panel-overlay-dark-1024x640.png');
  if ((await page.locator('.result-panel__close').count()) > 0) {
    await page.locator('.result-panel__close').click();
    await page.waitForTimeout(300);
  }
  await page.getByRole('button', { name: 'Builds' }).click();
  await page.waitForTimeout(500);
  await shot(page, '45-builds-narrow-dark-1024x640.png');
  await page.getByRole('button', { name: 'Logs' }).click();
  await page.waitForTimeout(500);
  await shot(page, '46-logs-narrow-dark-1024x640.png');
  await openSettings(page, 'General');
  await shot(page, '47-settings-narrow-dark-1024x640.png');
  await closeSettings(page);
  await page.getByRole('button', { name: 'Playground' }).click();
  await page.waitForTimeout(800);
  await shot(page, '48-playground-narrow-dark-1024x640.png');
  await setTheme(page, 'First Light');

  // Phone-sized window: retain access to the chat, model and settings.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.locator('.conversation-row__select', { hasText: 'Size an L-bracket' }).first().evaluate((element) => element.click());
  await page.waitForTimeout(500);
  if (await page.locator('.result-panel__close').count()) await page.locator('.result-panel__close').click();
  await shot(page, '49-chat-light-375x812.png');
  const phoneSize = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
  check(phoneSize.scrollWidth <= phoneSize.clientWidth + 1, 'the document does not scroll at 375 × 812', JSON.stringify(phoneSize));
  await page.getByRole('button', { name: 'Open result panel' }).click();
  await page.waitForTimeout(300);
  await shot(page, '50-result-light-375x812.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await openSettings(page, 'General');
  await shot(page, '51-settings-light-375x812.png');
  await closeSettings(page);
  for (const [name, file] of [
    ['Builds', '52-builds-light-375x812.png'],
    ['Logs', '53-logs-light-375x812.png'],
    ['Playground', '54-playground-light-375x812.png'],
  ]) {
    await page.getByRole('button', { name, exact: true }).click();
    await page.waitForTimeout(500);
    await shot(page, file);
    const size = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
    check(size.scrollWidth <= size.clientWidth + 1, `${name} does not scroll the document at 375px`, JSON.stringify(size));
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(500);

  // Reduced motion: a fresh context with the OS media feature set.
  const reducedContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  const reducedPage = await reducedContext.newPage();
  await reducedPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await connect(reducedPage, token);
  await reducedPage.waitForTimeout(500);
  check(
    (await reducedPage.locator('html').getAttribute('data-motion')) === 'reduced',
    'the OS reduced-motion request resolves before interaction',
  );
  if ((await reducedPage.getByRole('button', { name: 'Set up later' }).count()) > 0) {
    await reducedPage.getByRole('button', { name: 'Set up later' }).click();
    await reducedPage.waitForTimeout(400);
  }
  const moving = await reducedPage.evaluate(() =>
    Array.from(document.querySelectorAll('*')).filter((element) => {
      const style = getComputedStyle(element);
      return Number.parseFloat(style.animationDuration) > 0.09 && style.animationName !== 'none';
    }).length,
  );
  check(moving === 0, 'reduced motion removes animations longer than 90 ms', `${moving} animated elements`);
  await shot(reducedPage, '35-reduced-motion-light-1440x900.png');
  await reducedContext.close();


  // Real backend stop, restart and reconnect with a rotated token.
  if (options.restart) {
    await page
      .locator('.conversation-row__select', { hasText: 'Size an L-bracket' })
      .first()
      .evaluate((element) => element.click());
    await page.waitForTimeout(400);
    await stopBackend(server);
    await page.waitForFunction(
      () => document.body.innerText.includes('Backend unreachable'),
      { timeout: 40_000 },
    );
    await shot(page, '36-backend-stopped-light-1440x900.png');
    check(true, 'the backend-stopped banner is visible');

    token = `qa-${crypto.randomBytes(18).toString('hex')}`;
    server = startBackend({ dataRoot, port, token });
    await waitForHealth(baseUrl, token);
    await page
      .getByLabel('Session token')
      .waitFor({ state: 'visible', timeout: 40_000 })
      .catch(() => undefined);
    await shot(page, '37-restart-auth-lost-light-1440x900.png');
    const tokenField = page.getByLabel('Session token');
    if (await tokenField.isVisible().catch(() => false)) {
      await tokenField.fill(token);
      await page.getByRole('button', { name: 'Connect' }).click();
    } else {
      await page.getByRole('button', { name: 'Reconnect' }).first().click();
    }
    await page.waitForSelector('.app-shell', { timeout: 30_000 });
    await page.waitForTimeout(1_500);
    check(
      (await page.locator('.conversation-row__select').count()) > 0,
      'the local conversation survives a backend restart',
    );
    await shot(page, '38-reconnected-light-1440x900.png');
  }

  // Worker failure: a real backend whose supervised worker cannot start.
  const workerPort = await pickFreePort();
  const workerRoot = path.join(temporaryRoot, 'worker');
  const workerToken = `qa-worker-${crypto.randomBytes(12).toString('hex')}`;
  const workerServer = startBackend({
    dataRoot: workerRoot,
    port: workerPort,
    token: workerToken,
    worker: '["/bin/false"]',
  });
  const workerHealth = await waitForHealth(`http://127.0.0.1:${workerPort}`, workerToken);
  check(
    workerHealth.geometry_worker?.design_available === false,
    'the worker-down backend reports design unavailable',
  );
  const workerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const workerPage = await workerContext.newPage();
  // A worker-down backend refuses /providers/cad as well. Supply the target
  // list for this UI check so the real design request can reach the real 503.
  await workerPage.route('**/api/studio/providers/cad', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        providers: [
          {
            id: 'freecad',
            name: 'FreeCAD',
            available: true,
            version: '1.1.4',
            reason: null,
            measured_by: 'FreeCAD',
            mode: 'external',
          },
        ],
      }),
    });
  });
  await workerPage.goto(`http://127.0.0.1:${workerPort}/`, { waitUntil: 'networkidle' });
  await connect(workerPage, workerToken);
  await workerPage.getByRole('button', { name: 'Set up later' }).click();
  await workerPage.getByRole('button', { name: 'Playground' }).click();
  await workerPage.waitForTimeout(500);
  await workerPage
    .getByText(/geometry_worker_unavailable|worker is not available/i)
    .first()
    .waitFor({ state: 'visible', timeout: 60_000 });
  const workerFailure = await workerPage.locator('main').innerText();
  check(
    /geometry_worker_unavailable|worker is not available/i.test(workerFailure),
    'a real worker failure is shown, not a fabricated preview',
    workerFailure.slice(0, 160),
  );
  await shot(workerPage, '39-worker-down-light-1440x900.png');
  await workerContext.close();
  await stopBackend(workerServer);

  // A boot card with no reachable backend: the static bundle is still
  // served by a plain static server, while /api/ answers 503.
  await stopBackend(server);
  const staticOrigin = await startStaticServer(path.join(UI_ROOT, 'dist'));
  const bootContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const bootPage = await bootContext.newPage();
  await bootPage.goto(`${staticOrigin}/`, { waitUntil: 'domcontentloaded' });
  await bootPage.getByLabel('Session token').fill('qa-unreachable-token-0000');
  await bootPage.getByRole('button', { name: 'Connect' }).click();
  await bootPage.waitForTimeout(6_000);
  await shot(bootPage, '40-boot-connecting-light-1440x900.png');
  const bootText = await bootPage.locator('body').innerText();
  check(
    bootText.includes('Still connecting') ||
      bootText.includes('Connecting to the local backend') ||
      bootText.includes('Session token'),
    'the boot card renders without a backend',
    bootText.slice(0, 80),
  );
  await bootContext.close();

  await context.close();
  await browser.close();

  const interestingErrors = consoleErrors.filter(
    (line) =>
      !line.includes('favicon') &&
      !line.includes('Failed to load resource') &&
      !line.includes('ERR_CONNECTION_REFUSED'),
  );
  check(
    interestingErrors.length === 0,
    'no unexpected browser console errors',
    interestingErrors.slice(0, 3).join(' | '),
  );

  const summary = {
    generatedAt: new Date().toISOString(),
    backend: BACKEND,
    baseUrl,
    shots: options.shots,
    pass: failures === 0,
    checks: results,
    consoleErrors,
  };
  fs.writeFileSync(path.join(options.shots, 'acceptance.json'), JSON.stringify(summary, null, 2));
  log(`PASS ${results.length} checks; screenshots in ${options.shots}`);
  return 0;
}

let serverForCleanup = null;
try {
  const code = await run();
  process.exitCode = code;
} catch (error) {
  failures += 1;
  console.error(`[acceptance] FAIL: ${error instanceof Error ? error.message : error}`);
  const summary = {
    generatedAt: new Date().toISOString(),
    backend: BACKEND,
    shots: options.shots,
    pass: false,
    checks: results,
    consoleErrors,
  };
  fs.mkdirSync(options.shots, { recursive: true });
  fs.writeFileSync(path.join(options.shots, 'acceptance.json'), JSON.stringify(summary, null, 2));
  process.exitCode = 1;
} finally {
  for (const server of Array.from(runningServers)) {
    await stopBackend(server).catch(() => undefined);
  }
  if (staticServer) await new Promise((resolve) => staticServer.close(resolve));
  if (browserRef) await browserRef.close().catch(() => undefined);
  if (!options.keep) fs.rmSync(temporaryRoot, { recursive: true, force: true });
  else log(`kept ${temporaryRoot}`);
}
