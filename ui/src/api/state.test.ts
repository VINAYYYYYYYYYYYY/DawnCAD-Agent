import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearConnection, setConnection } from './connection';
import {
  clearBackendConversations,
  deleteBackendConversation,
  getBackendPreferences,
  getStorageSnapshot,
  listBackendConversations,
  pruneStorageArtifacts,
  saveBackendConversation,
  saveBackendPreferences,
} from './state';
import type { StorageSnapshot } from './state';
import { newConversationRecord } from '../state/conversations';
import type { ConversationRecord } from '../state/conversations';

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function record(id = 'thread-01'): ConversationRecord {
  return {
    ...newConversationRecord(),
    id,
    title: 'Pillow block',
    updatedAt: '2026-12-16T12:00:00Z',
  };
}

function storage(): StorageSnapshot {
  return {
    data_dir: '/tmp/dawn-cad-studio',
    total_bytes: 1_048_576,
    quota_bytes: null,
    over_quota: false,
    categories: {
      journal_bytes: 2048,
      artifacts_bytes: 1_000_000,
      artifact_count: 4,
      workspaces_bytes: 4096,
      plans_bytes: 512,
      client_state_bytes: 8192,
      settings_bytes: 1024,
    },
    designs: {
      total_recorded: 7,
      active_workspace_designs: ['a'.repeat(64)],
      default_keep_latest: 20,
      prunable_artifacts: 2,
      prunable_bytes: 524_288,
    },
    credential_store: { mode: 'auto', active_backend: 'secret_service' },
  };
}

beforeEach(() => {
  setConnection({ baseUrl: 'http://127.0.0.1:8765', token: 'x'.repeat(24) });
});

afterEach(() => {
  clearConnection();
  vi.unstubAllGlobals();
});

describe('backend state API helpers', () => {
  it('lists, upserts, deletes and clears conversations through the guarded client', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init: init ?? {} });
        if (url.endsWith('/api/studio/conversations') && (init?.method ?? 'GET') === 'GET') {
          return json({ conversations: [record()] });
        }
        if (url.endsWith('/api/studio/conversations') && init?.method === 'DELETE') {
          return json({ deleted: 1 });
        }
        if (url.endsWith('/api/studio/conversations/thread-01')) {
          if (init?.method === 'DELETE') return json({ deleted: true });
          return json(JSON.parse(String(init?.body)));
        }
        return json({ code: 'not_found', message: 'missing', details: [] }, 404);
      }),
    );

    const listed = await listBackendConversations();
    expect(listed.conversations).toHaveLength(1);
    expect(listed.conversations[0]?.title).toBe('Pillow block');

    const saved = await saveBackendConversation(record());
    expect(saved.id).toBe('thread-01');
    const putCall = calls.find((call) => call.init.method === 'PUT');
    expect(putCall?.url).toBe('http://127.0.0.1:8765/api/studio/conversations/thread-01');
    expect(JSON.parse(String(putCall?.init.body))).toMatchObject({
      id: 'thread-01',
      title: 'Pillow block',
    });
    expect(putCall?.init.cache).toBe('no-store');
    expect(putCall?.init.redirect).toBe('error');
    expect(putCall?.init.referrerPolicy).toBe('no-referrer');
    expect(putCall?.init.credentials).toBe('omit');
    expect((putCall?.init.headers as Headers).get('authorization')).toBe(`Bearer ${'x'.repeat(24)}`);
    expect((putCall?.init.headers as Headers).get('accept')).toBe('application/json');

    await expect(deleteBackendConversation('thread-01')).resolves.toEqual({ deleted: true });
    await expect(clearBackendConversations()).resolves.toEqual({ deleted: 1 });
  });

  it('rejects an invalid conversation id before sending anything', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      saveBackendConversation({ ...record(), id: '../escape' }),
    ).rejects.toMatchObject({ kind: 'invalid_request', code: 'invalid_conversation_id' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads and saves preferences, using ?replace=1 when asked', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(input), init: init ?? {} });
        return json({
          preferences: { theme: 'dark', cadProviderId: 'freecad' },
          updated_at: 1700000000,
        });
      }),
    );

    const envelope = await getBackendPreferences();
    expect(envelope).toEqual({
      preferences: { theme: 'dark', cadProviderId: 'freecad' },
      updated_at: 1700000000,
    });

    await saveBackendPreferences({ theme: 'dark' });
    await saveBackendPreferences({ theme: 'light' }, { replace: true });

    const puts = calls.filter((call) => call.init.method === 'PUT');
    expect(puts).toHaveLength(2);
    expect(puts[0]?.url).toBe('http://127.0.0.1:8765/api/studio/preferences');
    expect(JSON.parse(String(puts[0]?.init.body))).toEqual({ theme: 'dark' });
    expect(puts[1]?.url).toBe('http://127.0.0.1:8765/api/studio/preferences?replace=1');
    expect(JSON.parse(String(puts[1]?.init.body))).toEqual({ theme: 'light' });
  });

  it('reads the storage snapshot and posts a prune request', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const snapshot = storage();
    const pruneResult = {
      dry_run: true,
      keep_latest: 10,
      removed_blobs: 2,
      reclaimed_bytes: 524_288,
      protected_designs: 3,
      journal_chain_preserved: true,
      storage: snapshot,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init: init ?? {} });
        if (url.endsWith('/api/studio/storage/prune')) return json(pruneResult);
        return json(snapshot);
      }),
    );

    const read = await getStorageSnapshot();
    expect(read).toEqual(snapshot);

    const pruned = await pruneStorageArtifacts({ keep_latest: 10, dry_run: true });
    expect(pruned.removed_blobs).toBe(2);
    expect(pruned.journal_chain_preserved).toBe(true);
    const post = calls.find((call) => call.init.method === 'POST');
    expect(post?.url).toBe('http://127.0.0.1:8765/api/studio/storage/prune');
    expect(JSON.parse(String(post?.init.body))).toEqual({ keep_latest: 10, dry_run: true });
  });
});
