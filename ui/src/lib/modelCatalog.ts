/**
 * Which provider model catalogues need explicit egress consent.
 *
 * The local providers (the built-in helper, Ollama, LM Studio) stay on this
 * machine. Every API-key provider fetches its catalogue over the network, so
 * the composer asks for `allow_remote` before requesting one.
 */

import { isLocalProviderId } from './providerNames';

/** Whether this provider's catalogue is gated on `allow_remote`. */
export function modelCatalogNeedsConsent(providerId: string | null | undefined): boolean {
  if (providerId === null || providerId === undefined) return false;
  return !isLocalProviderId(providerId);
}

/** Whether the catalogue may be requested with the current consent state. */
export function canLoadModelCatalog(
  providerId: string | null | undefined,
  consentGranted: boolean,
): boolean {
  if (providerId === null || providerId === undefined) return false;
  return consentGranted || !modelCatalogNeedsConsent(providerId);
}
