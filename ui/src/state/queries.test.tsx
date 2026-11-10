import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { listModels, listProviders } from '../api/providers';
import type { ProviderRecord } from '../api/types';
import { useModelsQuery, useProvidersQuery } from './queries';

vi.mock('../api/providers', () => ({
  listProviders: vi.fn(async () => []),
  listCadProviders: vi.fn(async () => []),
  listModels: vi.fn(async (providerId: string) => ({
    provider: providerId,
    source: 'static',
    models: [],
  })),
}));

const listModelsMock = vi.mocked(listModels);
const listProvidersMock = vi.mocked(listProviders);

function provider(overrides: Partial<ProviderRecord> = {}): ProviderRecord {
  return {
    id: 'codex_cli',
    name: 'Codex CLI',
    configured: false,
    notes: '',
    available: null,
    reason: 'checking...',
    source: 'subscription (CLI)',
    ...overrides,
  };
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

afterEach(() => {
  listModelsMock.mockClear();
  listProvidersMock.mockReset();
  listProvidersMock.mockResolvedValue([]);
});

describe('useModelsQuery consent gate', () => {
  it('does not ask a remote provider for its catalog before consent', async () => {
    const { result } = renderHook(() => useModelsQuery('openai', false, true), { wrapper });
    await waitFor(() => expect(result.current.fetchStatus).toBe('idle'));
    expect(listModelsMock).not.toHaveBeenCalled();
  });

  it('asks once the user grants consent for that provider', async () => {
    const { result } = renderHook(() => useModelsQuery('openai', true, true), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(listModelsMock).toHaveBeenCalledWith('openai', true, expect.anything());
  });

  it('always allows the local provider, which has no egress', async () => {
    const { result } = renderHook(() => useModelsQuery('local', false, true), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(listModelsMock).toHaveBeenCalledWith('local', false, expect.anything());
  });

  it('loads the signed-in CLI catalogues without egress consent', async () => {
    const { result } = renderHook(() => useModelsQuery('claude_code', false, true), {
      wrapper,
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(listModelsMock).toHaveBeenCalledWith('claude_code', false, expect.anything());
  });

  it('shows the Codex CLI catalogue without egress consent', async () => {
    const { result } = renderHook(() => useModelsQuery('codex_cli', false, true), {
      wrapper,
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(listModelsMock).toHaveBeenCalledWith('codex_cli', false, expect.anything());
  });

  it('keeps the gated OpenCode catalogue behind consent', async () => {
    const { result } = renderHook(() => useModelsQuery('opencode_cli', false, true), {
      wrapper,
    });
    await waitFor(() => expect(result.current.fetchStatus).toBe('idle'));
    expect(listModelsMock).not.toHaveBeenCalled();
  });
});

describe('useProvidersQuery probe refresh', () => {
  it('refreshes a checking row until the backend returns a final verdict', async () => {
    listProvidersMock
      .mockResolvedValueOnce([provider()])
      .mockResolvedValueOnce([provider({ reason: 'checking...' })])
      .mockResolvedValue([
        provider({
          configured: true,
          available: true,
          reason: 'Codex CLI 1.0 is installed and signed in',
        }),
      ]);
    const { result } = renderHook(
      () => useProvidersQuery(true, { pollMs: 200, windowMs: 2_000 }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.probePending).toBe(true);
    await waitFor(() => expect(result.current.data?.[0]?.available).toBe(true), {
      timeout: 2_000,
    });
    expect(result.current.probePending).toBe(false);
    expect(result.current.probeTimedOut).toBe(false);
    expect(listProvidersMock.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('stops at the bounded window and reports the timeout without claiming availability', async () => {
    listProvidersMock.mockResolvedValue([provider({ reason: 'checking...' })]);
    const { result } = renderHook(
      () => useProvidersQuery(true, { pollMs: 10, windowMs: 60 }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.probeTimedOut).toBe(true), {
      timeout: 2_000,
    });
    expect(result.current.probePending).toBe(false);
    expect(result.current.data?.[0]).toMatchObject({
      configured: false,
      available: null,
      reason: 'checking...',
    });
    const callsAtTimeout = listProvidersMock.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(listProvidersMock.mock.calls.length).toBe(callsAtTimeout);

    await result.current.refreshProviders();
    await waitFor(() => expect(result.current.probeTimedOut).toBe(false));
    expect(listProvidersMock.mock.calls.length).toBeGreaterThan(callsAtTimeout);
  });
});
