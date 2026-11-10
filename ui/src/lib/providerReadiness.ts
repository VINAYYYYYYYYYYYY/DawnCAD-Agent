/**
 * Provider readiness derived only from backend facts.
 *
 * There are no CLI probes any more: the backend reports a provider as
 * configured when a key (or, for local providers, the provider itself) is
 * available. A configured provider is ready; its real failure surfaces at turn
 * time with the backend's error, not as an invented pre-flight verdict.
 */

import type { ProviderRecord } from '../api/types';

export type ProviderReadinessKind = 'ready' | 'unconfigured' | 'unavailable';

export type ProviderBadgeTone = 'success' | 'warning' | 'danger' | 'neutral' | 'info';

export interface ProviderReadiness {
  kind: ProviderReadinessKind;
  /** Short state for dense picker rows. */
  label: string;
  /** Sentence-case state for a badge. */
  badgeLabel: string;
  tone: ProviderBadgeTone;
  /** The backend's exact reason, when it reported one. */
  reason: string | null;
  /** Actionable recovery text, when the user has something to do. */
  guidance: string | null;
  pending: boolean;
  /** Only a missing configuration blocks the composer. */
  blocked: boolean;
}

function reasonOf(provider: ProviderRecord): string {
  return (provider.reason ?? '').trim();
}

function isAlwaysReady(provider: ProviderRecord): boolean {
  return provider.kind === 'local' || provider.kind === 'builtin' || provider.id === 'local';
}

function keyHint(provider: ProviderRecord): string {
  return provider.key_env
    ? ` Save a key in Settings → AI providers, or set ${provider.key_env} for the backend.`
    : ' Configure the provider in Settings → AI providers.';
}

export function providerReadiness(provider: ProviderRecord): ProviderReadiness {
  if (isAlwaysReady(provider)) {
    return {
      kind: 'ready',
      label: 'ready',
      badgeLabel: 'Ready',
      tone: 'success',
      reason: reasonOf(provider) || null,
      guidance: null,
      pending: false,
      blocked: false,
    };
  }
  if (!provider.configured) {
    return {
      kind: 'unconfigured',
      label: 'not configured',
      badgeLabel: 'Not configured',
      tone: 'neutral',
      reason: reasonOf(provider) || null,
      guidance: `No API key is configured for ${provider.name}.${keyHint(provider)}`,
      pending: false,
      blocked: true,
    };
  }
  return {
    kind: 'ready',
    label: 'configured',
    badgeLabel: 'Configured',
    tone: 'success',
    reason: reasonOf(provider) || null,
    guidance: null,
    pending: false,
    blocked: false,
  };
}

const USAGE_LIMIT =
  /free[- ]usage limit|free-limit|usage limit|rate[- ]?limit|quota|"status"\s*:\s*429|\b429\b/i;

/**
 * Recovery text for a failed turn, keyed by the backend's error code. `text`
 * (the message and details) refines it. A provider that ran but refused with a
 * usage or rate limit gets limit guidance instead of a generic network hint.
 */
export function providerFailureGuidance(code: string, text = ''): string | null {
  if (code.toLowerCase().startsWith('provider_') && USAGE_LIMIT.test(text)) {
    return 'The provider ran but its usage limit is reached. Pick another model or provider in the composer, or wait for the limit to reset, then retry.';
  }
  switch (code.toLowerCase()) {
    case 'provider_unavailable':
      return 'Open Settings → AI providers to check this provider’s key and options, then retry.';
    case 'provider_not_configured':
    case 'missing_api_key':
      return 'Open Settings → AI providers to add an API key for this provider, then retry.';
    case 'provider_timeout':
      return 'The provider did not answer in time. Check the connection, then retry.';
    case 'provider_network_error':
      return 'The provider could not be reached. Check the connection, then retry.';
    case 'provider_auth_failed':
      return 'The provider rejected the API key. Check or replace it in Settings → AI providers, then retry.';
    case 'provider_model_not_found':
      return 'This provider does not offer that model. Pick another model in the composer, then retry.';
    case 'provider_rate_limited':
      return 'The provider ran but its usage limit is reached. Pick another model or provider in the composer, or wait for the limit to reset, then retry.';
    default:
      return null;
  }
}
