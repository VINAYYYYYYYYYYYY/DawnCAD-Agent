import { BUDGETS, apiRequest, publicRequest } from './client';
import { parseHealth } from './validators';
import type { HealthResponse } from './types';

const PATH = '/api/studio/health';

/** `GET /health` on the in-memory connection (5 s boot budget). */
export function getHealth(signal?: AbortSignal | undefined): Promise<HealthResponse> {
  return apiRequest(PATH, { timeoutMs: BUDGETS.boot, parse: parseHealth, signal });
}

/**
 * `GET /health` on an explicit loopback base URL without a token. Used by the
 * boot card only, to report whether the backend is reachable before a token
 * has been pasted.
 */
export function probeHealth(
  baseUrl: string,
  signal?: AbortSignal | undefined,
): Promise<HealthResponse> {
  return publicRequest(baseUrl, PATH, {
    timeoutMs: BUDGETS.boot,
    parse: parseHealth,
    signal,
  });
}
