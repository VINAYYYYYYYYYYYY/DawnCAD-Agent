import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { listModels } from '../api/providers';
import { useModelsQuery } from './queries';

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

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

afterEach(() => {
  listModelsMock.mockClear();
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
});
