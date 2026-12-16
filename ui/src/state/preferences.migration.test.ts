import { afterEach, describe, expect, it, vi } from 'vitest';

const PREFERENCES_KEY = 'dawn-cad-studio.preferences.v1';

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  localStorage.clear();
});

describe('preferences migration from localStorage', () => {
  it('pushes non-default browser preferences once when backend preferences are empty', async () => {
    vi.resetModules();
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ theme: 'dark' }));
    const connection = await import('../api/connection');
    connection.setConnection({ baseUrl: 'http://127.0.0.1:8765', token: 'x'.repeat(24) });
    const fresh = await import('./preferences');

    const calls: { url: string; method: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        calls.push({ url: String(input), method, body });
        return json({
          preferences: {},
          updated_at: method === 'PUT' ? 1700000000 : null,
        });
      }),
    );

    await fresh.usePreferences.getState().hydrateFromBackend();
    await vi.waitFor(() =>
      expect(calls.some((call) => call.method === 'PUT')).toBe(true),
    );
    const put = calls.find((call) => call.method === 'PUT');
    expect(put?.url).toBe('http://127.0.0.1:8765/api/studio/preferences');
    expect(put?.body).toMatchObject({ theme: 'dark' });

    const putsBefore = calls.filter((call) => call.method === 'PUT').length;
    await fresh.usePreferences.getState().hydrateFromBackend();
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(putsBefore);
    connection.clearConnection();
  });
});
