import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BackendLogSnapshot } from '../api/connection';
import {
  BACKEND_LOG_MAX_CHARS,
  BACKEND_LOG_MAX_LINES,
  boundBackendLogTail,
  resetBackendLog,
  startBackendLogPoller,
  stopBackendLogPoller,
  useBackendLog,
} from './backendLog';

function bridge(snapshot: BackendLogSnapshot) {
  return {
    getConnection: () => null,
    getBackendLog: vi.fn(async () => snapshot),
  };
}

afterEach(() => {
  resetBackendLog();
  delete window.dawncad;
  vi.useRealTimers();
});

describe('boundBackendLogTail', () => {
  it('normalises CRLF, drops trailing blanks and keeps the newest lines', () => {
    expect(boundBackendLogTail('one\r\ntwo\nthree\n')).toEqual(['one', 'two', 'three']);
    expect(boundBackendLogTail('')).toBeNull();
    expect(boundBackendLogTail('\n\n')).toBeNull();
  });

  it('bounds the line count from the front', () => {
    const text = Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n');
    const tail = boundBackendLogTail(text, 3);
    expect(tail).toEqual(['line 17', 'line 18', 'line 19']);
    expect(BACKEND_LOG_MAX_LINES).toBeGreaterThan(3);
  });

  it('bounds the characters from the front', () => {
    const text = 'a'.repeat(50) + '\n' + 'b'.repeat(50);
    const tail = boundBackendLogTail(text, 1000, 40);
    expect(tail).toEqual(['b'.repeat(50)]);
    expect(BACKEND_LOG_MAX_CHARS).toBeGreaterThan(40);
  });
});

describe('the backend log store', () => {
  it('reports unavailable in a plain browser and keeps no timer', async () => {
    startBackendLogPoller();
    await Promise.resolve();
    expect(useBackendLog.getState().available).toBe(false);
    expect(useBackendLog.getState().tail).toBeNull();
  });

  it('reads the shell snapshot into a bounded in-memory tail', async () => {
    window.dawncad = bridge({
      text: 'first\nsecond\n',
      bytes: 13,
      truncated: true,
      maxBytes: 262_144,
    });

    await useBackendLog.getState().refresh();

    const state = useBackendLog.getState();
    expect(state.available).toBe(true);
    expect(state.tail).toEqual(['first', 'second']);
    expect(state.bytes).toBe(13);
    expect(state.truncated).toBe(true);
    expect(state.error).toBeNull();
  });

  it('keeps the tab and an empty tail when the bridge read fails', async () => {
    window.dawncad = {
      getConnection: () => null,
      getBackendLog: vi.fn(async () => {
        throw new Error('log unreadable');
      }),
    };

    await useBackendLog.getState().refresh();

    const state = useBackendLog.getState();
    expect(state.available).toBe(true);
    expect(state.tail).toBeNull();
    expect(state.error).toBe('log unreadable');
  });

  it('polls the bridge while started and stops on request', async () => {
    vi.useFakeTimers();
    const reader = bridge({ text: 'line', bytes: 4, truncated: false, maxBytes: 262_144 });
    window.dawncad = reader;

    startBackendLogPoller();
    await vi.advanceTimersByTimeAsync(0);
    expect(reader.getBackendLog).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reader.getBackendLog).toHaveBeenCalledTimes(2);

    stopBackendLogPoller();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reader.getBackendLog).toHaveBeenCalledTimes(2);
    expect(useBackendLog.getState().tail).toEqual(['line']);
  });
});
