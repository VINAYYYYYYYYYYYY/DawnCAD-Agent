/**
 * TanStack Query hooks for the request state that is not polled by hand:
 * the provider registries, the CAD probe and the model catalog.
 */

import { useQuery } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';

import { listCadProviders, listModels, listProviders } from '../api/providers';
import { listIntegrations } from '../api/integrations';
import { getSettings } from '../api/settings';
import type {
  CadProviderRecord,
  ModelCatalog,
  ProviderRecord,
  SettingsResponse,
} from '../api/types';

export const queryKeys = {
  providers: ['providers'] as const,
  cadProviders: ['providers', 'cad'] as const,
  settings: ['settings'] as const,
  integrations: ['integrations'] as const,
  models: (providerId: string, allowRemote: boolean) =>
    ['providers', providerId, 'models', allowRemote] as const,
};

export function useProvidersQuery(enabled = true): UseQueryResult<ProviderRecord[]> {
  return useQuery({
    queryKey: queryKeys.providers,
    queryFn: ({ signal }) => listProviders(signal),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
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

/** The catalog is egress: the query only runs with an explicit consent. */
export function useModelsQuery(
  providerId: string | null,
  allowRemote: boolean,
  enabled = true,
): UseQueryResult<ModelCatalog> {
  const permitted = providerId === 'local' || allowRemote;
  return useQuery({
    queryKey: queryKeys.models(providerId ?? '', allowRemote),
    queryFn: ({ signal }) => listModels(providerId ?? '', allowRemote, signal),
    enabled: enabled && providerId !== null && permitted,
    staleTime: 60_000,
    retry: false,
  });
}
