/**
 * TanStack Query hooks for the request state that is not polled by hand:
 * the provider registries, the CAD probe and the model catalog.
 */

import { useQuery } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';

import { listCadProviders, listModels, listProviders } from '../api/providers';
import { listIntegrations } from '../api/integrations';
import { getSettings } from '../api/settings';
import type {
  CadProviderRecord,
  ModelCatalog,
  ProviderRecord,
  SettingsResponse,
} from '../api/types';
import {
  PROVIDER_PROBE_POLL_MS,
  PROVIDER_PROBE_WINDOW_MS,
  hasCheckingProvider,
} from '../lib/providerReadiness';
import { canLoadModelCatalog } from '../lib/modelCatalog';

export const queryKeys = {
  providers: ['providers'] as const,
  cadProviders: ['providers', 'cad'] as const,
  settings: ['settings'] as const,
  integrations: ['integrations'] as const,
  models: (providerId: string, allowRemote: boolean) =>
    ['providers', providerId, 'models', allowRemote] as const,
};

export type ProvidersQueryResult = UseQueryResult<ProviderRecord[]> & {
  /** A probing row is present and the bounded refresh window is still open. */
  probePending: boolean;
  /** The bounded window elapsed while the backend still reports a probe. */
  probeTimedOut: boolean;
  /** Restart the bounded probe window and refetch the registry once. */
  refreshProviders(): Promise<void>;
};

/**
 * Testable timing for the bounded first-probe window. Production callers use
 * the defaults.
 */
export interface ProvidersQueryOptions {
  pollMs?: number;
  windowMs?: number;
}

/**
 * `GET /providers`. While any subscription row is still being probed, refresh
 * at a short interval until the backend returns a final verdict. The wait is
 * bounded: after `PROVIDER_PROBE_WINDOW_MS` the UI stops polling and says so
 * instead of blocking Send forever on an initial "checking" row.
 */
export function useProvidersQuery(
  enabled = true,
  options: ProvidersQueryOptions = {},
): ProvidersQueryResult {
  const pollMs = options.pollMs ?? PROVIDER_PROBE_POLL_MS;
  const windowMs = options.windowMs ?? PROVIDER_PROBE_WINDOW_MS;
  const [probeStartedAt, setProbeStartedAt] = useState<number | null>(null);
  const [probeTimedOut, setProbeTimedOut] = useState(false);
  const [pollNonce, setPollNonce] = useState(0);

  const query = useQuery({
    queryKey: queryKeys.providers,
    queryFn: ({ signal }) => listProviders(signal),
    enabled,
    staleTime: 30_000,
    retry: false,
  });

  const pending = enabled && hasCheckingProvider(query.data ?? []);

  useEffect(() => {
    if (!pending) {
      setProbeStartedAt(null);
      setProbeTimedOut(false);
    } else {
      setProbeStartedAt((current) => current ?? Date.now());
    }
  }, [pending]);

  useEffect(() => {
    if (!pending || probeStartedAt === null || probeTimedOut) return;
    let cancelled = false;
    const deadline = probeStartedAt + windowMs;
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      setProbeTimedOut(true);
      return;
    }
    const timer = setTimeout(() => {
      if (cancelled) return;
      if (Date.now() >= deadline) {
        setProbeTimedOut(true);
        return;
      }
      void query.refetch().finally(() => {
        if (!cancelled) setPollNonce((current) => current + 1);
      });
    }, Math.min(pollMs, remaining));
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pending, probeStartedAt, probeTimedOut, pollNonce, pollMs, windowMs, query.refetch]);

  const refreshProviders = useCallback(async (): Promise<void> => {
    setProbeStartedAt(Date.now());
    setProbeTimedOut(false);
    setPollNonce((current) => current + 1);
    await query.refetch();
  }, [query.refetch]);

  return {
    ...query,
    probePending: pending && !probeTimedOut,
    probeTimedOut: pending && probeTimedOut,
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

/**
 * The provider catalogue. Subscription CLIs and the local helper publish their
 * catalogue without egress, so their models appear as soon as a provider is
 * selected; the API-key and OpenCode routes still wait for explicit consent
 * because their listing opens a connection or runs a gated CLI command.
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
