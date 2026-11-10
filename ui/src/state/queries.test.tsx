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
    id: 'anthropic',
    name: 'Anthropic',
    kind: 'api_key',
    configured: true,
    notes: '',
    available: null,
    reason: null,
    source: 'stored',
    key_env: 'ANTHROPIC_API_KEY',
    key_url: null,
    options: [],
    default_model: null,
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

  it('always allows the built-in local helper, which has no egress', async () => {
    const { result } = renderHook(() => useModelsQuery('local', false, true), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(listModelsMock).toHaveBeenCalledWith('local', false, expect.anything());
  });

  it('loads Ollama and LM Studio catalogues without remote consent', async () => {
    for (const id of ['ollama', 'lmstudio']) {
      listModelsMock.mockClear();
      const { result } = renderHook(() => useModelsQuery(id, false, true), { wrapper });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(listModelsMock).toHaveBeenCalledWith(id, false, expect.anything());
    }
  });

  it('keeps every API-key catalogue behind consent', async () => {
    const { result } = renderHook(() => useModelsQuery('opencode_go', false, true), {
      wrapper,
    });
    await waitFor(() => expect(result.current.fetchStatus).toBe('idle'));
    expect(listModelsMock).not.toHaveBeenCalled();
  });
});

describe('useProvidersQuery', () => {
  it('loads the registry and refreshes it explicitly', async () => {
    listProvidersMock.mockResolvedValue([provider()]);
    const { result } = renderHook(() => useProvidersQuery(true), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.[0]?.id).toBe('anthropic');
    expect(listProvidersMock).toHaveBeenCalledTimes(1);

    await result.current.refreshProviders();
    expect(listProvidersMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
