// Dawn CAD — bounded, rotating, scrubbed backend log.
//
// The backend is a child process of the Electron main process. It writes its
// diagnostics to stdout/stderr, so the shell is the only party that can keep a
// copy for the UI's Logs › Backend log tab and for the startup-failure dialog.
//
// Rules (SPEC §1 rule 4, §10.9):
//   * the log is bounded: five files of at most 1 MiB each;
//   * the bearer token and the launch nonce are scrubbed before every write,
//     including the shapes an environment dump or an `Authorization` header
//     would produce;
//   * the renderer can read a bounded tail, never a path, and never a write
//     handle;
//   * a log that cannot be written must never take the application down.
//
// This module is deliberately Electron-free so its logic can be exercised by
// `node:test` without installing the desktop dependencies.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_MAX_BYTES = 1024 * 1024;
const DEFAULT_MAX_FILES = 5;
const DEFAULT_NAME = 'backend.log';
const REDACTION = '[redacted]';
const DEFAULT_RECENT_LINES = 200;
const DIALOG_TAIL_LINES = 20;
const DEFAULT_READ_BYTES = 256 * 1024;
const MAX_TAIL_BYTES = 1024 * 1024;
// OpenCascade and FreeCAD print ANSI colour sequences. The log tab is plain
// text, so the sequences are removed before they reach the file.
const ANSI_ESCAPE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/**
 * Remove secrets from a chunk of backend output.
 *
 * `secrets` holds literal values (the bearer token, the launch nonce) that
 * must never reach the log or a dialog. The generic expressions cover the
 * shapes a backend or a library could echo: an environment assignment and an
 * `Authorization` header.
 */
function scrubSecrets(text, secrets = []) {
  let scrubbed = String(text ?? '');
  const literals = [...new Set(
    secrets.filter((value) => typeof value === 'string' && value.length >= 8),
  )].sort((left, right) => right.length - left.length);
  for (const secret of literals) {
    scrubbed = scrubbed.split(secret).join(REDACTION);
  }
  scrubbed = scrubbed.replace(
    /(DAWN_CAD_STUDIO_TOKEN\s*[=:]\s*)(\S+)/gi,
    (_match, prefix) => `${prefix}${REDACTION}`,
  );
  scrubbed = scrubbed.replace(
    /(DAWN_CAD_STUDIO_LAUNCH_NONCE\s*[=:]\s*)(\S+)/gi,
    (_match, prefix) => `${prefix}${REDACTION}`,
  );
  scrubbed = scrubbed.replace(
    /(Authorization\s*:\s*Bearer\s+)(\S+)/gi,
    (_match, prefix) => `${prefix}${REDACTION}`,
  );
  return scrubbed;
}

function positiveInteger(value, fallback, minimum = 1) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum) return fallback;
  return Math.floor(parsed);
}

/**
 * A bounded, rotating text log.
 *
 * The caller chooses the directory and the file name (Electron's
 * `app.getPath('logs')` in production). Rotation keeps at most `maxFiles`
 * files: `backend.log`, `backend.log.1` … `backend.log.<maxFiles - 1>`.
 */
class RotatingLog {
  constructor({
    dir,
    name = DEFAULT_NAME,
    maxBytes = DEFAULT_MAX_BYTES,
    maxFiles = DEFAULT_MAX_FILES,
    secrets = [],
    recentLines = DEFAULT_RECENT_LINES,
  } = {}) {
    if (!dir) throw new Error('RotatingLog requires a directory');
    this.dir = path.resolve(dir);
    this.name = name;
    this.maxBytes = positiveInteger(maxBytes, DEFAULT_MAX_BYTES, 1024);
    this.maxFiles = positiveInteger(maxFiles, DEFAULT_MAX_FILES, 1);
    this.secrets = [...secrets];
    this.recentLines = positiveInteger(recentLines, DEFAULT_RECENT_LINES, 1);
    this.recent = [];
    this.bytes = 0;
    this.failed = null;
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      this.bytes = this.currentSize();
    } catch (error) {
      this.failed = error;
    }
  }

  /** The absolute path of the file that is currently being written. */
  get filePath() {
    return path.join(this.dir, this.name);
  }

  /** The absolute paths of every file this log owns, newest first. */
  get filePaths() {
    const files = [this.filePath];
    for (let index = 1; index < this.maxFiles; index += 1) {
      files.push(`${this.filePath}.${index}`);
    }
    return files;
  }

  currentSize() {
    try {
      return fs.statSync(this.filePath).size;
    } catch {
      return 0;
    }
  }

  /** Rotate the log so the current file starts empty again. */
  rotate() {
    const files = this.filePaths;
    try {
      fs.rmSync(files[files.length - 1], { force: true });
    } catch {
      // ignore: a missing or locked archive is not fatal
    }
    for (let index = files.length - 2; index >= 1; index -= 1) {
      try {
        fs.renameSync(files[index], files[index + 1]);
      } catch {
        // ignore
      }
    }
    try {
      fs.renameSync(files[0], files[1]);
    } catch {
      // ignore
    }
    this.bytes = 0;
  }

  /** Append a chunk of text after scrubbing it. */
  write(chunk) {
    const text = scrubSecrets(chunk, this.secrets).replace(ANSI_ESCAPE, '');
    if (!text) return;
    this.remember(text);
    if (this.failed) return;
    try {
      const buffer = Buffer.from(text, 'utf8');
      let offset = 0;
      while (offset < buffer.length) {
        if (this.bytes >= this.maxBytes) this.rotate();
        const room = this.maxBytes - this.bytes;
        const end = Math.min(buffer.length, offset + room);
        const slice = buffer.subarray(offset, end);
        fs.appendFileSync(this.filePath, slice, { mode: 0o600 });
        this.bytes += slice.length;
        offset = end;
        if (offset < buffer.length) this.rotate();
      }
    } catch (error) {
      this.failed = error;
    }
  }

  remember(text) {
    const lines = text.split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    for (const line of lines) this.recent.push(line);
    while (this.recent.length > this.recentLines) this.recent.shift();
  }

  /**
   * The last `count` lines. It reads the current file so lines written by a
   * previous run still appear in the startup-failure dialog; the in-memory
   * list is the fallback when the file cannot be read.
   */
  tail(count = DIALOG_TAIL_LINES) {
    const wanted = Math.max(0, Number(count) || 0);
    if (wanted === 0) return [];
    let lines = [];
    try {
      const descriptor = fs.openSync(this.filePath, 'r');
      try {
        const size = fs.fstatSync(descriptor).size;
        const start = Math.max(0, size - 64 * 1024);
        const buffer = Buffer.alloc(size - start);
        const read = fs.readSync(descriptor, buffer, 0, buffer.length, start);
        lines = buffer.subarray(0, read).toString('utf8').split(/\r?\n/);
        if (start > 0 && lines.length > 0) lines.shift();
        if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
      } finally {
        fs.closeSync(descriptor);
      }
    } catch {
      // fall back to the in-memory list
    }
    if (lines.length === 0) lines = this.recent.slice();
    return lines.slice(Math.max(0, lines.length - wanted));
  }

  /**
   * A read-only snapshot for `getBackendLog()`. `text` is the last
   * `maxBytes` bytes of the current file; `truncated` says the snapshot
   * starts after the beginning. Nothing outside this object is exposed.
   */
  readTail(maxBytes = DEFAULT_READ_BYTES) {
    const limit = Math.min(
      MAX_TAIL_BYTES,
      positiveInteger(maxBytes, DEFAULT_READ_BYTES, 1024),
    );
    let descriptor;
    try {
      descriptor = fs.openSync(this.filePath, 'r');
      const size = fs.fstatSync(descriptor).size;
      let start = Math.max(0, size - limit);
      let text = '';
      if (size > start) {
        const buffer = Buffer.alloc(size - start);
        const read = fs.readSync(descriptor, buffer, 0, buffer.length, start);
        text = buffer.subarray(0, read).toString('utf8');
      }
      if (start > 0) {
        const newline = text.indexOf('\n');
        if (newline >= 0) {
          text = text.slice(newline + 1);
        } else {
          start = size;
          text = '';
        }
      }
      return { text, bytes: Buffer.byteLength(text, 'utf8'), truncated: start > 0, maxBytes: limit };
    } catch {
      return { text: '', bytes: 0, truncated: false, maxBytes: limit };
    } finally {
      if (descriptor !== undefined) {
        try {
          fs.closeSync(descriptor);
        } catch {
          // ignore
        }
      }
    }
  }

  /** The files this log owns that exist on disk, newest first. */
  existingFiles() {
    const files = [];
    for (const candidate of this.filePaths) {
      try {
        if (fs.statSync(candidate).isFile()) files.push(candidate);
      } catch {
        // ignore
      }
    }
    return files;
  }
}

/**
 * Build the plain-text body of the startup failure dialog. The body names the
 * failure, the log file and the last log lines. It never contains a secret:
 * the log is scrubbed on the way in and the caller's reason contains no token.
 */
function formatStartupFailure({
  reason,
  logPath,
  lines = [],
  tailLines = DIALOG_TAIL_LINES,
  secrets = [],
} = {}) {
  const parts = [];
  const text = scrubSecrets(String(reason ?? '').trim(), secrets);
  parts.push(text.length > 0 ? text : 'Dawn CAD could not start.');
  if (logPath) {
    parts.push('');
    parts.push(`Log file: ${logPath}`);
  }
  const shown = lines.slice(Math.max(0, lines.length - Math.max(0, tailLines)));
  if (shown.length > 0) {
    parts.push('');
    parts.push(`Last ${shown.length} log line${shown.length === 1 ? '' : 's'}:`);
    for (const line of shown) parts.push(scrubSecrets(line, secrets));
  }
  return parts.join('\n');
}

/**
 * Show a startup failure to the user. `dialog` and `console` are injectable so
 * the path can be tested without Electron. It never throws: a headless machine
 * without a dialog must still report on stderr.
 */
function reportStartupFailure({
  dialog,
  logger = null,
  title = 'Dawn CAD could not start',
  reason,
  tailLines = DIALOG_TAIL_LINES,
  console: consoleLike = console,
} = {}) {
  const logPath = logger && logger.filePath ? logger.filePath : null;
  const lines = logger && typeof logger.tail === 'function' ? logger.tail(tailLines) : [];
  const secrets = logger && Array.isArray(logger.secrets) ? logger.secrets : [];
  const body = formatStartupFailure({ reason, logPath, lines, tailLines, secrets });
  try {
    if (dialog && typeof dialog.showErrorBox === 'function') {
      dialog.showErrorBox(title, body);
    }
  } catch {
    // A dialog that refuses to open must not take the app down.
  }
  try {
    if (consoleLike && typeof consoleLike.error === 'function') {
      consoleLike.error(`[dawn-cad-studio] ${title}\n${body}`);
    }
  } catch {
    // ignore
  }
  return body;
}

module.exports = {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_FILES,
  DEFAULT_NAME,
  DEFAULT_READ_BYTES,
  DIALOG_TAIL_LINES,
  MAX_TAIL_BYTES,
  REDACTION,
  RotatingLog,
  formatStartupFailure,
  reportStartupFailure,
  scrubSecrets,
};
