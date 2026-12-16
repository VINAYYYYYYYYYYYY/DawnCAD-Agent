import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearConnection, setConnection } from '../api/connection';
import {
  CURRENT_SAFETY_DISCLAIMER_VERSION,
  PREFERENCES_STORAGE_KEY,
  usePreferences,
} from './preferences';

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const FORBIDDEN = [
  'api_key',
  'apikey',
  'secret',
  'password',
  'bearer',
  'token',
  'credential',
  'private_key',
];

beforeEach(() => {
  clearConnection();
  localStorage.clear();
  usePreferences.getState().reset();
});

afterEach(() => {
  clearConnection();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('backend preference persistence', () => {
  it('records the safety disclaimer acknowledgement and mirrors it to backend SQLite', async () => {
    setConnection({ baseUrl: 'http://127.0.0.1:8765', token: 'x'.repeat(24) });
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        calls.push({ url: String(input), init: init ?? {} });
        return json({ preferences: body, updated_at: 1700000000 });
      }),
    );

    const before = Date.now();
    usePreferences.getState().acceptSafetyDisclaimer();
    const state = usePreferences.getState();
    expect(state.safetyDisclaimerVersion).toBe(CURRENT_SAFETY_DISCLAIMER_VERSION);
    expect(state.safetyDisclaimerAcceptedAt).not.toBeNull();
    expect(Date.parse(state.safetyDisclaimerAcceptedAt ?? '')).toBeGreaterThanOrEqual(before);
    expect(localStorage.getItem(PREFERENCES_STORAGE_KEY)).toContain(
      `"safetyDisclaimerVersion":"${CURRENT_SAFETY_DISCLAIMER_VERSION}"`,
    );

    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
    const put = calls.find((call) => call.init.method === 'PUT');
    expect(put?.url).toBe('http://127.0.0.1:8765/api/studio/preferences');
    const payload = JSON.parse(String(put?.init.body)) as Record<string, unknown>;
    expect(payload['safetyDisclaimerVersion']).toBe(CURRENT_SAFETY_DISCLAIMER_VERSION);
    expect(typeof payload['safetyDisclaimerAcceptedAt']).toBe('string');
    const serialised = JSON.stringify(payload).toLowerCase();
    for (const word of FORBIDDEN) expect(serialised).not.toContain(word);
  });

  it('sends every preference change best-effort with no secret-shaped fields', async () => {
    setConnection({ baseUrl: 'http://127.0.0.1:8765', token: 'x'.repeat(24) });
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(input), init: init ?? {} });
        return json({ preferences: {}, updated_at: 1 });
      }),
    );

    usePreferences.getState().setTheme('dark');
    await vi.waitFor(() => expect(calls.some((call) => call.init.method === 'PUT')).toBe(true));
    const put = calls.find((call) => call.init.method === 'PUT');
    const payload = JSON.parse(String(put?.init.body)) as Record<string, unknown>;
    expect(payload['theme']).toBe('dark');
    const serialised = JSON.stringify(payload).toLowerCase();
    for (const word of FORBIDDEN) expect(serialised).not.toContain(word);
    expect(localStorage.getItem(PREFERENCES_STORAGE_KEY)).toContain('"theme":"dark"');
  });

  it('keeps the safety acknowledgement across a preference reset', () => {
    usePreferences.getState().acceptSafetyDisclaimer();
    const acceptedAt = usePreferences.getState().safetyDisclaimerAcceptedAt;
    usePreferences.getState().setTheme('dark');
    usePreferences.getState().setLocalHistory(false);

    usePreferences.getState().reset();

    const state = usePreferences.getState();
    expect(state.theme).toBe('system');
    expect(state.localHistory).toBe(false);
    expect(state.safetyDisclaimerVersion).toBe(CURRENT_SAFETY_DISCLAIMER_VERSION);
    expect(state.safetyDisclaimerAcceptedAt).toBe(acceptedAt);
  });

  it('hydrates validated preferences from backend SQLite and applies appearance', async () => {
    setConnection({ baseUrl: 'http://127.0.0.1:8765', token: 'x'.repeat(24) });
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(input), init: init ?? {} });
        return json({
          preferences: {
            theme: 'dark',
            density: 'compact',
            motion: 'reduced',
            panelWidth: 600,
            startup: 'restore',
            providerId: 'openai',
            cadProviderId: 'freecad',
            defaultModels: { openai: 'gpt-5' },
            freecadAfterBuild: 'files',
            afterBuildLiveMigrated: true,
            safetyDisclaimerVersion: CURRENT_SAFETY_DISCLAIMER_VERSION,
            safetyDisclaimerAcceptedAt: '2026-04-01T00:00:00.000Z',
            api_key: 'sk-never-applied',
          },
          updated_at: 1700000000,
        });
      }),
    );

    await usePreferences.getState().hydrateFromBackend();

    const state = usePreferences.getState();
    expect(state.theme).toBe('dark');
    expect(state.density).toBe('compact');
    expect(state.motion).toBe('reduced');
    expect(state.panelWidth).toBe(600);
    expect(state.startup).toBe('restore');
    expect(state.providerId).toBe('openai');
    expect(state.cadProviderId).toBe('freecad');
    expect(state.defaultModels).toEqual({ openai: 'gpt-5' });
    expect(state.freecadAfterBuild).toBe('files');
    expect(state.safetyDisclaimerVersion).toBe(CURRENT_SAFETY_DISCLAIMER_VERSION);
    expect(state.safetyDisclaimerAcceptedAt).toBe('2026-04-01T00:00:00.000Z');
    expect('api_key' in state).toBe(false);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-density')).toBe('compact');
    expect(localStorage.getItem(PREFERENCES_STORAGE_KEY)).toContain('"theme":"dark"');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.method).toBe('GET');
  });

  it('silently no-ops when hydration is disconnected or the route is absent', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(usePreferences.getState().hydrateFromBackend()).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();

    setConnection({ baseUrl: 'http://127.0.0.1:8765', token: 'x'.repeat(24) });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ code: 'not_found', message: 'missing', details: [] }, 404)),
    );
    usePreferences.getState().setTheme('dark');
    // The setTheme above writes locally; hydration 404 must keep that choice.
    await expect(usePreferences.getState().hydrateFromBackend()).resolves.toBeUndefined();
    expect(usePreferences.getState().theme).toBe('dark');
  });
});
