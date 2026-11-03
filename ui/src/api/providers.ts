import { BUDGETS, apiRequest, queryString } from './client';
import { assertChatProvider, parseCadProviders, parseModelCatalog, parseProviders } from './validators';
import type { CadProviderRecord, ModelCatalog, ProviderRecord } from './types';

/**
 * Fold the historical `codex` route into `codex_cli` so the same route is
 * never listed twice (SPEC §10.5). Both ids are accepted by the backend.
 */
export function foldProviderRecords(records: readonly ProviderRecord[]): ProviderRecord[] {
  const hasCodexCli = records.some((record) => record.id === 'codex_cli');
  const folded: ProviderRecord[] = [];
  for (const record of records) {
    if (record.id === 'codex') {
      if (!hasCodexCli) folded.push({ ...record, id: 'codex_cli' });
      continue;
    }
    folded.push(record);
  }
  return folded;
}

/** `GET /providers`, the chat provider registry. */
export async function listProviders(
  signal?: AbortSignal | undefined,
): Promise<ProviderRecord[]> {
  const records = await apiRequest('/api/studio/providers', {
    timeoutMs: BUDGETS.boot,
    parse: parseProviders,
    signal,
  });
  return foldProviderRecords(records);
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
