/**
 * TanStack Query hooks for the request state that is not polled by hand:
 * the provider registries, the CAD probe and the model catalog.
 */

import { useQuery } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';
import { useCallback } from 'react';

import { listAnalysisSolvers } from '../api/analysis';
import type { AnalysisSolverRecord } from '../api/analysis';
import { listCadProviders, listModels, listProviders } from '../api/providers';
import { listIntegrations } from '../api/integrations';
import { getSettings } from '../api/settings';
import type {
  CadProviderRecord,
  ModelCatalog,
  ProviderRecord,
  SettingsResponse,
} from '../api/types';
import { canLoadModelCatalog } from '../lib/modelCatalog';

export const queryKeys = {
  providers: ['providers'] as const,
  cadProviders: ['providers', 'cad'] as const,
  analysisSolvers: ['providers', 'analysis'] as const,
  settings: ['settings'] as const,
  integrations: ['integrations'] as const,
  models: (providerId: string, allowRemote: boolean) =>
    ['providers', providerId, 'models', allowRemote] as const,
};

export type ProvidersQueryResult = UseQueryResult<ProviderRecord[]> & {
  /** Refetch the registry after a key or option changed. */
  refreshProviders(): Promise<void>;
};

/**
 * `GET /providers`. The registry is fetched once and refreshed explicitly
 * after a key or option is saved; there is no probe loop any more.
 */
export function useProvidersQuery(enabled = true): ProvidersQueryResult {
  const query = useQuery({
    queryKey: queryKeys.providers,
    queryFn: ({ signal }) => listProviders(signal),
    enabled,
    staleTime: 30_000,
    retry: false,
  });

  const refreshProviders = useCallback(async (): Promise<void> => {
    await query.refetch();
  }, [query.refetch]);

  return {
    ...query,
    refreshProviders,
  };
}

/**
 * The live CAD probe. It fails with 503 `geometry_worker_unavailable` when the
 * pipeline is down; the caller renders that state instead of inventing
 * availability.
 */
export function useCadProvidersQuery(enabled = true): UseQueryResult<CadProviderRecord[]> {
  return useQuery({
    queryKey: queryKeys.cadProviders,
    queryFn: ({ signal }) => listCadProviders(signal),
    enabled,
    staleTime: 0,
    retry: false,
  });
}

export function useSettingsQuery(enabled = true): UseQueryResult<SettingsResponse> {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: ({ signal }) => getSettings(signal),
    enabled,
    staleTime: 10_000,
    retry: false,
  });
}

export function useIntegrationsQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.integrations,
    queryFn: ({ signal }) => listIntegrations(signal),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/** Live probe of local FEA solvers (`GET /api/studio/providers/analysis`). */
export function useAnalysisSolversQuery(
  enabled = true,
): UseQueryResult<AnalysisSolverRecord[]> {
  return useQuery({
    queryKey: queryKeys.analysisSolvers,
    queryFn: ({ signal }) => listAnalysisSolvers(signal),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}

/**
 * The provider catalogue. Local providers publish their catalogue without
 * leaving the machine; every API-key route waits for the user's `allow_remote`
 * consent because its listing opens a network connection.
 */
export function useModelsQuery(
  providerId: string | null,
  allowRemote: boolean,
  enabled = true,
): UseQueryResult<ModelCatalog> {
  const permitted = canLoadModelCatalog(providerId, allowRemote);
  return useQuery({
    queryKey: queryKeys.models(providerId ?? '', allowRemote),
    queryFn: ({ signal }) => listModels(providerId ?? '', allowRemote, signal),
    enabled: enabled && permitted,
    staleTime: 60_000,
    retry: false,
  });
}
