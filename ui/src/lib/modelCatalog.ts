/**
 * Which provider model catalogues need explicit egress consent.
 *
 * The backend serves the local helper and the two signed-in CLI catalogues
 * without opening a connection: `local` is a static row, `claude_code` is the
 * documented alias list and `codex_cli` reads the installed CLI's bundled
 * metadata. Asking for those without consent is safe, and blocking them made
 * the composer show "no models" for a subscription that was already set up.
 *
 * The API-key routes (`openai`, `openrouter`) and `opencode_cli` really do
 * open a network connection or run a CLI listing that the backend gates; they
 * keep the consent requirement.
 */

import { foldChatProviderId } from './ids';

const CONSENT_FREE_CATALOGUES: ReadonlySet<string> = new Set([
  'local',
  'claude_code',
  'codex_cli',
]);

/** Whether this provider's catalogue is gated on `allow_remote`. */
export function modelCatalogNeedsConsent(providerId: string | null | undefined): boolean {
  if (providerId === null || providerId === undefined) return false;
  return !CONSENT_FREE_CATALOGUES.has(foldChatProviderId(providerId));
}

/** Whether the catalogue may be requested with the current consent state. */
export function canLoadModelCatalog(
  providerId: string | null | undefined,
  consentGranted: boolean,
): boolean {
  if (providerId === null || providerId === undefined) return false;
  return consentGranted || !modelCatalogNeedsConsent(providerId);
}
