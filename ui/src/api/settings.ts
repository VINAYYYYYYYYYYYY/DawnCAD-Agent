import { BUDGETS, apiRequest } from './client';
import { parseSettings } from './validators';
import type { SettingsResponse } from './types';

/** The two providers whose API keys the backend can store. */
export type CredentialProvider = 'openai' | 'openrouter';

/** `GET /settings`. Never contains a key. */
export async function getSettings(
  signal?: AbortSignal | undefined,
): Promise<SettingsResponse> {
  return apiRequest('/api/studio/settings', {
    timeoutMs: BUDGETS.boot,
    parse: parseSettings,
    signal,
  });
}

/**
 * `POST /settings`: the key goes one way. `apiKey: null` clears the stored key.
 * The response is the same settings shape, so the caller can re-render status
 * without ever reading the key back (SPEC §1 rule 5).
 */
export async function saveProviderKey(
  provider: CredentialProvider,
  apiKey: string | null,
  signal?: AbortSignal | undefined,
): Promise<SettingsResponse> {
  return apiRequest('/api/studio/settings', {
    method: 'POST',
    body: { provider, api_key: apiKey },
    timeoutMs: BUDGETS.boot,
    parse: parseSettings,
    signal,
  });
}
