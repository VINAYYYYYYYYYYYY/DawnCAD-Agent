// Temporary fake Codex/Claude CLIs for the subscription integration flow.
//
// The fixtures are ordinary executable scripts in a throw-away directory. They
// answer only the commands Dawn CAD actually runs (version, auth status, model
// metadata and one non-interactive turn), append every invocation to a JSONL
// log, and never contact a network. A prompt containing FAIL_ONCE fails one
// turn so the UI retry path can be exercised deterministically.
//
// The scripts are run by the real backend with its sanitized child
// environment, so they also record whether Dawn CAD leaked a token, key, data
// directory or the CLI override into the child.

import fs from 'node:fs';
import path from 'node:path';

const RUNNER = String.raw`'use strict';
const fs = require('node:fs');
const path = require('node:path');

function sleep(milliseconds) {
  if (!(milliseconds > 0)) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function appendRecord(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(record) + '\n');
}

function counter(home, tool) {
  const file = path.join(home, 'fixture-' + tool + '-turn-count');
  let value = 0;
  try {
    value = Number(fs.readFileSync(file, 'utf8')) || 0;
  } catch {
    value = 0;
  }
  const next = value + 1;
  fs.writeFileSync(file, String(next));
  return next;
}

function main(tool) {
  const root = __dirname;
  const config = readJson(path.join(root, 'fixture-config.json'), {});
  const argv = process.argv.slice(2);
  const home = process.env.HOME || root;
  const logDir =
    (tool === 'codex' ? process.env.CODEX_HOME : process.env.CLAUDE_CONFIG_DIR) ||
    path.join(home, 'fixture-logs');
  const logFile = path.join(logDir, 'fixture-calls-' + tool + '.jsonl');
  const versionDelay = (config.versionDelayMs || {})[tool] || 0;
  const authDelay = (config.authDelayMs || {})[tool] || 0;

  const isVersion = argv.length === 1 && argv[0] === '--version';
  const isCodexAuth =
    tool === 'codex' && argv.length === 2 && argv[0] === 'login' && argv[1] === 'status';
  const isClaudeAuth =
    tool === 'claude' && argv.length === 2 && argv[0] === 'auth' && argv[1] === 'status';
  const isCodexModels =
    tool === 'codex' &&
    argv.length === 3 &&
    argv[0] === 'debug' &&
    argv[1] === 'models' &&
    argv[2] === '--bundled';

  if (isVersion) {
    sleep(versionDelay);
    process.stdout.write(
      tool === 'codex' ? 'codex-cli 0.0.0-fixture\n' : '2.0.0 (Claude Code fixture)\n',
    );
    return;
  }
  if (isCodexAuth || isClaudeAuth) {
    sleep(authDelay);
    if (tool === 'codex') {
      process.stdout.write('Logged in using ChatGPT (fixture).\n');
    } else {
      process.stdout.write(JSON.stringify({ loggedIn: true }) + '\n');
    }
    return;
  }
  if (isCodexModels) {
    process.stdout.write(
      JSON.stringify({
        models: [
          {
            slug: 'fixture-codex',
            display_name: 'Fixture Codex',
            context_window: 100000,
            visibility: 'show',
          },
          {
            slug: 'fixture-hidden',
            display_name: 'Fixture Hidden',
            visibility: 'hide',
          },
        ],
      }) + '\n',
    );
    return;
  }

  // One non-interactive chat turn. The prompt is on stdin, never argv.
  let stdin = '';
  try {
    stdin = fs.readFileSync(0, 'utf8');
  } catch {
    stdin = '';
  }
  const count = counter(home, tool);
  const failMarker = path.join(home, 'fixture-' + tool + '-failed-once');
  const shouldFail = stdin.includes('FAIL_ONCE') && !fs.existsSync(failMarker);
  const reply =
    (tool === 'codex' ? 'FIXTURE codex reply #' : 'FIXTURE claude reply #') + count;
  appendRecord(logFile, {
    tool,
    argv,
    stdin,
    reply: shouldFail ? null : reply,
    failed: shouldFail,
    cwd: process.cwd(),
    env: {
      home: process.env.HOME || null,
      hasDawnCadToken: Boolean(process.env.DAWN_CAD_STUDIO_TOKEN),
      hasOpenAiKey: Boolean(process.env.OPENAI_API_KEY),
      hasOpenRouterKey: Boolean(process.env.OPENROUTER_API_KEY),
      hasDataDir: Boolean(
        process.env.DAWN_CAD_STUDIO_DATA_DIR || process.env.DAWN_CAD_AGENT_DATA_DIR,
      ),
      hasCliOverride: Boolean(
        process.env.DAWN_CAD_STUDIO_CODEX_CLI_PATH ||
          process.env.DAWN_CAD_STUDIO_CLAUDE_CLI_PATH ||
          process.env.DAWN_CAD_STUDIO_OPENCODE_CLI_PATH,
      ),
      hasCodexHome: Boolean(process.env.CODEX_HOME),
      hasClaudeConfig: Boolean(process.env.CLAUDE_CONFIG_DIR),
    },
  });
  if (stdin.includes('SLOW_TURN')) {
    sleep((config.slowTurnMs || 2500));
  }
  if (shouldFail) {
    fs.writeFileSync(failMarker, '1');
    process.stderr.write('fixture requested one failed turn\n');
    process.exitCode = 7;
    return;
  }
  if (tool === 'codex') {
    process.stdout.write(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: reply },
      }) + '\n',
    );
    process.stdout.write(
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 42, output_tokens: 7 },
      }) + '\n',
    );
  } else {
    process.stdout.write(
      JSON.stringify({
        result: reply,
        modelUsage: { 'fixture-claude': {} },
        usage: { input_tokens: 11, output_tokens: 5 },
      }) + '\n',
    );
  }
}

module.exports = { main };
`;

function wrapper(tool) {
  return `#!/usr/bin/env node
'use strict';
require('./fake-subscription-cli.cjs').main('${tool}');
`;
}

/**
 * Create the isolated fixture tree.
 *
 * `bin` holds the working CLIs. `poison-bin` holds a `codex` that must never
 * run: the backend's explicit override must win over PATH. `codexHome` and
 * `claudeConfig` are the CLI-owned homes (they also hold the invocation log).
 */
export function createSubscriptionFixtures(root) {
  const binDir = path.join(root, 'bin');
  const poisonBin = path.join(root, 'poison-bin');
  const codexHome = path.join(root, 'codex-home');
  const claudeConfig = path.join(root, 'claude-config');
  const logRoot = path.join(root, 'logs');
  for (const directory of [binDir, poisonBin, codexHome, claudeConfig, logRoot]) {
    fs.mkdirSync(directory, { recursive: true });
  }

  fs.writeFileSync(path.join(binDir, 'fake-subscription-cli.cjs'), RUNNER, {
    mode: 0o644,
  });
  fs.writeFileSync(
    path.join(binDir, 'fixture-config.json'),
    JSON.stringify({
      versionDelayMs: { codex: 1800, claude: 0 },
      authDelayMs: { codex: 1800, claude: 0 },
      slowTurnMs: 2500,
    }),
  );
  for (const tool of ['codex', 'claude']) {
    const file = path.join(binDir, tool);
    fs.writeFileSync(file, wrapper(tool), { mode: 0o755 });
  }

  const poisonMarker = path.join(logRoot, 'poison-codex-ran');
  fs.writeFileSync(
    path.join(poisonBin, 'codex'),
    `#!/bin/sh\nprintf 'poison codex ran\\n' > '${poisonMarker}'\nexit 99\n`,
    { mode: 0o755 },
  );

  const codexLog = path.join(codexHome, 'fixture-calls-codex.jsonl');
  const claudeLog = path.join(claudeConfig, 'fixture-calls-claude.jsonl');
  return {
    root,
    binDir,
    poisonBin,
    codexHome,
    claudeConfig,
    codexPath: path.join(binDir, 'codex'),
    claudePath: path.join(binDir, 'claude'),
    poisonMarker,
    logFiles: { codex: codexLog, claude: claudeLog },
    readCalls(tool) {
      const file = this.logFiles[tool];
      if (!fs.existsSync(file)) return [];
      return fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
  };
}

/** Parse the backend's labelled history block out of one CLI stdin payload. */
export function parsePromptEnvelope(stdin) {
  const lines = stdin.split('\n');
  const start = lines.findIndex((line) => line.startsWith('CONVERSATION HISTORY'));
  if (start < 0) return { history: [], prompt: stdin.trim() };
  let history = [];
  try {
    history = JSON.parse(lines[start + 1] || '[]');
  } catch {
    history = [];
  }
  const epilogue = lines.findIndex((line) => line.startsWith('END CONVERSATION HISTORY'));
  const remainder = lines.slice(epilogue + 1).join('\n').trim();
  const prompt = remainder.replace(/^User request:\s*/, '').trim();
  return { history, prompt };
}

/** The turn entries only (probe commands have no stdin/reply). */
export function chatCalls(fixtures, tool) {
  return fixtures.readCalls(tool).filter((entry) => entry.reply !== undefined);
}
