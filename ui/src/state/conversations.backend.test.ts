import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearConnection, setConnection } from '../api/connection';
import { newConversationRecord, useConversations } from './conversations';
import { usePreferences } from './preferences';
import type { ConversationRecord } from './conversations';

const persistenceApi = vi.hoisted(() => ({
  readAllConversations: vi.fn(),
  writeConversation: vi.fn(),
  deleteConversation: vi.fn(),
  clearConversations: vi.fn(),
}));

vi.mock('./persistence', () => ({
  readAllConversations: persistenceApi.readAllConversations,
  writeConversation: persistenceApi.writeConversation,
  deleteConversation: persistenceApi.deleteConversation,
  clearConversations: persistenceApi.clearConversations,
}));

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function conversation(id: string, updatedAt: string, title: string): ConversationRecord {
  return { ...newConversationRecord(), id, updatedAt, title };
}

beforeEach(() => {
  persistenceApi.readAllConversations.mockReset().mockResolvedValue([]);
  persistenceApi.writeConversation.mockReset().mockResolvedValue(undefined);
  persistenceApi.deleteConversation.mockReset().mockResolvedValue(undefined);
  persistenceApi.clearConversations.mockReset().mockResolvedValue(undefined);
  usePreferences.setState({ localHistory: true });
  useConversations.setState({
    items: [],
    activeId: null,
    loaded: false,
    loading: false,
    storageError: null,
  });
  setConnection({ baseUrl: 'http://127.0.0.1:8765', token: 'x'.repeat(24) });
});

afterEach(() => {
  clearConnection();
  vi.unstubAllGlobals();
});

describe('backend conversation persistence', () => {
  it('loads backend conversations and migrates IndexedDB-only threads once', async () => {
    const backend = conversation('backend-thread', '2026-12-16T12:00:00Z', 'Backend thread');
    const localOnly = conversation('local-thread', '2026-12-16T11:00:00Z', 'Local only');
    const localDuplicate = { ...backend, title: 'Stale local copy' };
    persistenceApi.readAllConversations.mockResolvedValue([localOnly, localDuplicate]);

    const calls: { url: string; method: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        calls.push({ url, method, body });
        if (url.endsWith('/api/studio/conversations') && method === 'GET') {
          return json({ conversations: [backend] });
        }
        if (url.endsWith(`/api/studio/conversations/${localOnly.id}`) && method === 'PUT') {
          return json(body);
        }
        return json({ code: 'not_found', message: 'missing', details: [] }, 404);
      }),
    );

    await useConversations.getState().load();

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET http://127.0.0.1:8765/api/studio/conversations',
      `PUT http://127.0.0.1:8765/api/studio/conversations/${localOnly.id}`,
    ]);
    expect(calls[1]?.body).toMatchObject({ id: localOnly.id, title: 'Local only' });
    const state = useConversations.getState();
    expect(state.items.map((item) => item.id)).toEqual([backend.id, localOnly.id]);
    expect(state.activeId).toBe(backend.id);
    expect(state.storageError).toBeNull();
    expect(state.loaded).toBe(true);
  });

  it('falls back to IndexedDB without an error when the backend route is absent', async () => {
    const localOnly = conversation('local-thread', '2026-12-16T11:00:00Z', 'Local only');
    persistenceApi.readAllConversations.mockResolvedValue([localOnly]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({ code: 'not_found', message: 'no such route', details: [] }, 404),
      ),
    );

    await useConversations.getState().load();

    const state = useConversations.getState();
    expect(state.items.map((item) => item.id)).toEqual([localOnly.id]);
    expect(state.storageError).toBeNull();
  });

  it('uses IndexedDB directly when there is no backend connection', async () => {
    clearConnection();
    const localOnly = conversation('local-thread', '2026-12-16T11:00:00Z', 'Local only');
    persistenceApi.readAllConversations.mockResolvedValue([localOnly]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await useConversations.getState().load();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(useConversations.getState().items).toHaveLength(1);
    expect(useConversations.getState().storageError).toBeNull();
  });

  it('writes changes to backend SQLite and keeps IndexedDB as a local cache', async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        calls.push({ url, method, body });
        return json(body);
      }),
    );

    const created = useConversations.getState().create();
    await vi.waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]).toMatchObject({
      url: `http://127.0.0.1:8765/api/studio/conversations/${created.id}`,
      method: 'PUT',
    });
    expect(calls[0]?.body).toMatchObject({ id: created.id });
    expect(persistenceApi.writeConversation).toHaveBeenCalledWith(created);
    expect(useConversations.getState().storageError).toBeNull();
  });

  it('silently ignores a backend write failure when the IndexedDB cache succeeds', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ code: 'not_found', message: 'missing', details: [] }, 404)),
    );
    useConversations.getState().create();
    await vi.waitFor(() => expect(persistenceApi.writeConversation).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    await Promise.resolve();
    expect(useConversations.getState().storageError).toBeNull();
  });

  it('removes and clears conversations on both backend SQLite and IndexedDB', async () => {
    const record = conversation('thread-remove', '2026-12-16T11:00:00Z', 'Remove me');
    useConversations.setState({ items: [record], activeId: record.id, loaded: true });
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        calls.push(`${method} ${url}`);
        if (url.endsWith(`/api/studio/conversations/${record.id}`)) {
          return json({ deleted: true });
        }
        return json({ deleted: 1 });
      }),
    );

    useConversations.getState().remove(record.id);
    await vi.waitFor(() =>
      expect(calls).toContain(
        `DELETE http://127.0.0.1:8765/api/studio/conversations/${record.id}`,
      ),
    );
    expect(persistenceApi.deleteConversation).toHaveBeenCalledWith(record.id);

    await useConversations.getState().clearAll();
    expect(calls).toContain('DELETE http://127.0.0.1:8765/api/studio/conversations');
    expect(persistenceApi.clearConversations).toHaveBeenCalledTimes(1);
  });

  it('syncs local history to both stores when enabled', async () => {
    const first = conversation('thread-sync-1', '2026-12-16T11:00:00Z', 'First');
    const second = conversation('thread-sync-2', '2026-12-16T12:00:00Z', 'Second');
    useConversations.setState({ items: [first, second], activeId: second.id, loaded: true });
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        calls.push(String(input));
        return json({});
      }),
    );

    await useConversations.getState().syncLocalHistory(true);

    expect(calls).toHaveLength(2);
    expect(persistenceApi.writeConversation).toHaveBeenCalledTimes(2);
    expect(useConversations.getState().storageError).toBeNull();
  });
});
