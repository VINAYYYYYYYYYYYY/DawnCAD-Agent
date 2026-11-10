/**
 * The desktop shell's backend-log tail (SPEC §11 gap 4).
 *
 * The shell owns the log file and exposes only a bounded, already-scrubbed
 * snapshot through `window.dawncad.getBackendLog()`. This store keeps the last
 * read in memory and polls it while Logs is open. It never writes anything,
 * never takes a path and never persists the text.
 */

import { create } from 'zustand';

import type { BackendLogSnapshot } from '../api/connection';

export const BACKEND_LOG_MAX_LINES = 2_000;
export const BACKEND_LOG_MAX_CHARS = 200_000;
export const BACKEND_LOG_POLL_MS = 3_000;

export interface BackendLogState {
  /** True when the bridge exposes the read call (the tab can be offered). */
  available: boolean;
  /** Bounded tail lines, or null when the shell supplied no lines. */
  tail: string[] | null;
  bytes: number | null;
  truncated: boolean | null;
  lastReadAt: number | null;
  error: string | null;
  reading: boolean;
  refresh(): Promise<void>;
  reset(): void;
}

/** Normalise and bound a shell snapshot; exported for the unit test. */
export function boundBackendLogTail(
  text: string,
  maxLines = BACKEND_LOG_MAX_LINES,
  maxChars = BACKEND_LOG_MAX_CHARS,
): string[] | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const kept: string[] = [];
  let chars = 0;
  for (let index = lines.length - 1; index >= 0 && kept.length < maxLines; index -= 1) {
    const line = lines[index] ?? '';
    const cost = line.length + 1;
    if (kept.length > 0 && chars + cost > maxChars) break;
    kept.push(line);
    chars += cost;
  }
  kept.reverse();
  return kept.length > 0 ? kept : null;
}

function bridgeLogReader():
  | (() => Promise<BackendLogSnapshot>)
  | null {
  if (typeof window === 'undefined') return null;
  const reader = window.dawncad?.getBackendLog;
  if (typeof reader !== 'function') return null;
  return () => reader.call(window.dawncad);
}

export const useBackendLog = create<BackendLogState>()((set, get) => ({
  available: false,
  tail: null,
  bytes: null,
  truncated: null,
  lastReadAt: null,
  error: null,
  reading: false,

  refresh: async () => {
    const reader = bridgeLogReader();
    if (!reader) {
      set({
        available: false,
        tail: null,
        bytes: null,
        truncated: null,
        error: null,
        reading: false,
      });
      return;
    }
    if (get().reading) return;
    set({ reading: true, available: true });
    try {
      const snapshot = await reader();
      set({
        available: true,
        tail: boundBackendLogTail(snapshot.text),
        bytes: Number.isFinite(snapshot.bytes) ? snapshot.bytes : null,
        truncated: typeof snapshot.truncated === 'boolean' ? snapshot.truncated : null,
        lastReadAt: Date.now(),
        error: null,
        reading: false,
      });
    } catch (error) {
      set({
        // The bridge exists but did not answer: keep the tab and say the tail
        // is unavailable rather than inventing log lines.
        available: true,
        tail: null,
        bytes: null,
        truncated: null,
        error: error instanceof Error ? error.message : String(error),
        reading: false,
      });
    }
  },

  reset: () =>
    set({
      available: false,
      tail: null,
      bytes: null,
      truncated: null,
      lastReadAt: null,
      error: null,
      reading: false,
    }),
}));

let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;

function scheduleNext(delayMs = BACKEND_LOG_POLL_MS): void {
  if (!running) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    void (async () => {
      await useBackendLog.getState().refresh();
      if (running) scheduleNext();
    })();
  }, delayMs);
}

/**
 * Start the one poller. A browser without the bridge is marked unavailable
 * and no timer is kept.
 */
export function startBackendLogPoller(): void {
  if (running) return;
  if (!bridgeLogReader()) {
    useBackendLog.setState({ available: false });
    return;
  }
  running = true;
  void useBackendLog.getState().refresh();
  scheduleNext();
}

export function stopBackendLogPoller(): void {
  running = false;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

/** Reset both the poller and the in-memory tail (tests, disconnect). */
export function resetBackendLog(): void {
  stopBackendLogPoller();
  useBackendLog.getState().reset();
}
