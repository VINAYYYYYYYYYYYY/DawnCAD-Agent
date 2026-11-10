import { BUDGETS, apiRequest } from './client';
import { parseSettings } from './validators';
import type { CredentialStatus, ProviderRecord, SettingsResponse } from './types';

/** A provider id from the backend registry. */
export type CredentialProvider = string;

/** One `POST /settings` option map: `null` clears the stored option. */
export type ProviderOptionValues = Record<string, string | null>;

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
 * `POST /settings`: a key goes one way. `apiKey: null` clears the stored key;
 * `apiKey: undefined` leaves it untouched while saving options. The response
 * is the same settings shape, so the caller can re-render status without ever
 * reading the key back (SPEC §1 rule 5).
 */
export async function saveProviderSettings(
  provider: string,
  apiKey: string | null | undefined,
  options?: ProviderOptionValues | undefined,
  signal?: AbortSignal | undefined,
): Promise<SettingsResponse> {
  const body: Record<string, unknown> = { provider };
  if (apiKey !== undefined) body['api_key'] = apiKey;
  if (options !== undefined) body['options'] = options;
  return apiRequest('/api/studio/settings', {
    method: 'POST',
    body,
    timeoutMs: BUDGETS.boot,
    parse: parseSettings,
    signal,
  });
}

/** Save (or, with `null`, clear) one provider key. */
export async function saveProviderKey(
  provider: string,
  apiKey: string | null,
  signal?: AbortSignal | undefined,
): Promise<SettingsResponse> {
  return saveProviderSettings(provider, apiKey, undefined, signal);
}

/** Save one provider's options (region, resource, base URL) through `/settings`. */
export async function saveProviderOptions(
  provider: string,
  options: ProviderOptionValues,
  signal?: AbortSignal | undefined,
): Promise<SettingsResponse> {
  return saveProviderSettings(provider, undefined, options, signal);
}

/** The credential row of a provider, when `/settings` reports one. */
export function credentialForProvider(
  credentials: readonly CredentialStatus[],
  providerId: string,
): CredentialStatus | null {
  return credentials.find((entry) => entry.provider === providerId) ?? null;
}

/** The registry record of a provider id. */
export function providerRecordFor(
  providers: readonly ProviderRecord[],
  providerId: string,
): ProviderRecord | null {
  return providers.find((entry) => entry.id === providerId) ?? null;
}
