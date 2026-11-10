import { afterEach, describe, expect, it, vi } from 'vitest';

import { apiRequest, apiRequestBytes, onUnauthorized } from './client';
import { clearConnection, setConnection } from './connection';
import { parseHealth } from './validators';

const HEALTH = {
  status: 'ok',
  service: 'dawn-cad-studio',
  version: '0.1.0',
  offline: true,
  step_available: true,
  design_available: true,
  integrations: [],
  providers: ['local'],
};

function connect(): void {
  setConnection({ baseUrl: 'http://127.0.0.1:8765', token: 'x'.repeat(24) });
}

afterEach(() => {
  clearConnection();
  vi.unstubAllGlobals();
});

describe('apiRequest', () => {
  it('refuses to send without an in-memory connection', async () => {
    clearConnection();
    await expect(
      apiRequest('/api/studio/health', { timeoutMs: 1000, parse: parseHealth }),
    ).rejects.toMatchObject({ kind: 'not_connected' });
  });

  it('sends the bearer token and the required fetch options', async () => {
    connect();
    const fetchMock = vi.fn(
      async (_input: string | URL | Request, _init?: RequestInit) =>
        new Response(JSON.stringify(HEALTH), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const health = await apiRequest('/api/studio/health', {
      timeoutMs: 1000,
      parse: parseHealth,
    });
    expect(health.version).toBe('0.1.0');
    const [, init] = fetchMock.mock.calls[0] ?? [];
    const request = init as RequestInit;
    expect(request.cache).toBe('no-store');
    expect(request.redirect).toBe('error');
    expect(request.referrerPolicy).toBe('no-referrer');
    expect(request.credentials).toBe('omit');
    expect((request.headers as Headers).get('authorization')).toBe(`Bearer ${'x'.repeat(24)}`);
  });

  it('refuses a path outside /api/studio', async () => {
    connect();
    await expect(
      apiRequest('/health', { timeoutMs: 1000, parse: parseHealth }),
    ).rejects.toMatchObject({ kind: 'invalid_request' });
  });

  it('reports the backend envelope and fires the 401 detector', async () => {
    connect();
    const listener = vi.fn();
    const unsubscribe = onUnauthorized(listener);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            code: 'unauthorized',
            message: 'the bearer token is missing',
            details: [],
          }),
          { status: 401 },
        ),
      ),
    );
    await expect(apiRequest('/api/studio/journal', { timeoutMs: 1000 })).rejects.toMatchObject({
      kind: 'http',
      status: 401,
      code: 'unauthorized',
    });
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('refuses a malformed response instead of rendering it', async () => {
    connect();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ status: 'ok' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    await expect(
      apiRequest('/api/studio/health', { timeoutMs: 1000, parse: parseHealth }),
    ).rejects.toMatchObject({ kind: 'malformed', code: 'malformed_response' });
  });

  it('distinguishes a timeout from a user cancellation', async () => {
    connect();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }),
      ),
    );
    await expect(
      apiRequest('/api/studio/health', { timeoutMs: 10, parse: parseHealth }),
    ).rejects.toMatchObject({ kind: 'timeout', code: 'timeout' });

    const controller = new AbortController();
    controller.abort();
    await expect(
      apiRequest('/api/studio/health', {
        timeoutMs: 1000,
        parse: parseHealth,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ kind: 'cancelled' });
  });

  it('keeps the deadline over a slow JSON body, not only over the headers', async () => {
    connect();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => delayedResponse(JSON.stringify(HEALTH), 80)),
    );
    await expect(
      apiRequest('/api/studio/health', { timeoutMs: 20, parse: parseHealth }),
    ).rejects.toMatchObject({ kind: 'timeout', code: 'timeout' });
  });

  it('keeps the caller abort over a slow JSON body', async () => {
    connect();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => delayedResponse(JSON.stringify(HEALTH), 150)),
    );
    const controller = new AbortController();
    const request = apiRequest('/api/studio/health', {
      timeoutMs: 2_000,
      parse: parseHealth,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 20);
    await expect(request).rejects.toMatchObject({ kind: 'cancelled' });
  });

  it('still reports a malformed body that arrives inside the budget', async () => {
    connect();
    vi.stubGlobal('fetch', vi.fn(async () => delayedResponse('{"status": "ok"', 10)));
    await expect(
      apiRequest('/api/studio/health', { timeoutMs: 1_000, parse: parseHealth }),
    ).rejects.toMatchObject({ kind: 'malformed', code: 'malformed_response' });
  });

  it('keeps the deadline over a slow binary body', async () => {
    connect();
    vi.stubGlobal('fetch', vi.fn(async () => delayedResponse('PK\u0003\u0004', 80)));
    await expect(
      apiRequestBytes('/api/studio/design/export', { timeoutMs: 20 }),
    ).rejects.toMatchObject({ kind: 'timeout', code: 'timeout' });
  });
});

/**
 * A response whose headers arrive at once and whose body arrives after
 * `delayMs`. The signal intentionally does not reject the stream: the client
 * itself must still apply the deadline and the caller's abort.
 */
function delayedResponse(body: string, delayMs: number): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      setTimeout(() => {
        controller.enqueue(encoder.encode(body));
        controller.close();
      }, delayMs);
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}
