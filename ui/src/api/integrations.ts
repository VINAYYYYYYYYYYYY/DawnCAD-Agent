import { BUDGETS, apiRequest } from './client';
import { parseIntegrations } from './validators';
import type { IntegrationRecord } from './types';

/** `GET /integrations`, the noun list the hand-off dialog needs. */
export async function listIntegrations(
  signal?: AbortSignal | undefined,
): Promise<IntegrationRecord[]> {
  return apiRequest('/api/studio/integrations', {
    timeoutMs: BUDGETS.boot,
    parse: parseIntegrations,
    signal,
  });
}
