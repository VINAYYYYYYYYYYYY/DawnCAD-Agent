import { BUDGETS, apiRequest, queryString } from './client';
import { assertChatProvider, parseCadProviders, parseModelCatalog, parseProviders } from './validators';
import type { CadProviderRecord, ModelCatalog, ProviderRecord } from './types';

/** `GET /providers`, the chat provider registry. */
export async function listProviders(
  signal?: AbortSignal | undefined,
): Promise<ProviderRecord[]> {
  return apiRequest('/api/studio/providers', {
    timeoutMs: BUDGETS.boot,
    parse: parseProviders,
    signal,
  });
}

/**
 * `GET /providers/cad`, the live CAD probe. A 503
 * `geometry_worker_unavailable` is an error the caller renders honestly; the
 * UI never invents availability.
 */
export async function listCadProviders(
  signal?: AbortSignal | undefined,
): Promise<CadProviderRecord[]> {
  return apiRequest('/api/studio/providers/cad', {
    timeoutMs: BUDGETS.boot,
    parse: parseCadProviders,
    signal,
  });
}

/**
 * `GET /providers/{id}/models`. `allowRemote` is the user's per-provider
 * consent, not a UI default (SPEC §1 rule 6).
 */
export async function listModels(
  providerId: string,
  allowRemote: boolean,
  signal?: AbortSignal | undefined,
): Promise<ModelCatalog> {
  const provider = assertChatProvider(providerId);
  return apiRequest(
    `/api/studio/providers/${encodeURIComponent(provider)}/models${queryString({
      allow_remote: allowRemote,
    })}`,
    {
      timeoutMs: BUDGETS.catalog,
      parse: parseModelCatalog,
      signal,
    },
  );
}
