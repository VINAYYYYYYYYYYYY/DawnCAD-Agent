/**
 * Provider readiness derived only from backend facts. A `null` availability
 * means "not probed or still checking", never "available"; only a terminal
 * backend verdict may block a send. A pending subscription probe is surfaced
 * honestly and does not permanently disable Send.
 */

import type { ProviderRecord } from '../api/types';

/** How often the provider registry is refreshed while a probe is running. */
export const PROVIDER_PROBE_POLL_MS = 800;
/** The bounded window for first-probe polling; the backend caps each CLI. */
export const PROVIDER_PROBE_WINDOW_MS = 15_000;

export type ProviderReadinessKind =
  | 'ready'
  | 'pending'
  | 'pending-timeout'
  | 'missing-binary'
  | 'signed-out'
  | 'auth-unclear'
  | 'timeout'
  | 'unavailable'
  | 'unconfigured'
  | 'unprobed';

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
  /** A probing row is honest about not knowing; it never blocks a send. */
  pending: boolean;
  /** Only a terminal verdict blocks the composer. */
  blocked: boolean;
}

interface CliHint {
  name: string;
  binary: string;
  envVar: string;
  /** The CLI's own explicit sign-in command, never a guess. */
  loginCommand: string;
}

const CLI_HINTS: Readonly<Record<string, CliHint>> = {
  codex_cli: {
    name: 'Codex CLI',
    binary: 'codex',
    envVar: 'DAWN_CAD_STUDIO_CODEX_CLI_PATH',
    loginCommand: 'codex login',
  },
  claude_code: {
    name: 'Claude Code CLI',
    binary: 'claude',
    envVar: 'DAWN_CAD_STUDIO_CLAUDE_CLI_PATH',
    loginCommand: 'claude auth login',
  },
  opencode_cli: {
    name: 'OpenCode CLI',
    binary: 'opencode',
    envVar: 'DAWN_CAD_STUDIO_OPENCODE_CLI_PATH',
    loginCommand: 'opencode auth login',
  },
};

const ENVIRONMENT_RE =
  /private working directory|could not be created|temporary directory|tmpdir|permission denied/i;
const BINARY_RE =
  /not found|not be started|could not be started|not executable|no such file|command not found|\bpath\b/i;
const VERSION_RE = /usable version|version check|--version/i;
const AUTH_RE = /not signed in|sign[ -]?in|logged in|login|authenticat|credential/i;
const AUTH_UNCLEAR_RE =
  /did not report a clear (?:sign[ -]?in|login) state|sign[ -]?in status could not be checked|could not be checked/i;
const TIMEOUT_RE = /did not finish|did not answer|timed out|timeout|exceeded|seconds/i;

export interface ProviderReadinessOptions {
  /** The bounded client probe window elapsed while the backend still checks. */
  probeTimedOut?: boolean;
}

function reasonOf(provider: ProviderRecord): string {
  return (provider.reason ?? '').trim();
}

function isSubscriptionProvider(provider: ProviderRecord): boolean {
  return (provider.source ?? '').toLowerCase().includes('subscription');
}

export function isProviderProbeChecking(provider: ProviderRecord): boolean {
  if (provider.id === 'local' || provider.available !== null) return false;
  const reason = reasonOf(provider).toLowerCase();
  if (reason.startsWith('checking')) return true;
  // A subscription row without a verdict or reason is still being probed; a
  // remote API row with `null` simply does not have a probe.
  return isSubscriptionProvider(provider) && !provider.configured && reason.length === 0;
}

export function hasCheckingProvider(providers: readonly ProviderRecord[]): boolean {
  return providers.some(isProviderProbeChecking);
}

function cliHint(provider: ProviderRecord): CliHint {
  return (
    CLI_HINTS[provider.id] ?? {
      name: provider.name,
      binary: provider.id,
      envVar: 'PATH',
      loginCommand: `${provider.id} login`,
    }
  );
}

function pendingReadiness(
  provider: ProviderRecord,
  probeTimedOut: boolean,
): ProviderReadiness {
  if (probeTimedOut) {
    return {
      kind: 'pending-timeout',
      label: 'check is taking longer',
      badgeLabel: 'Check is taking longer',
      tone: 'info',
      reason: reasonOf(provider) || null,
      guidance:
        'The backend probe has not finished. Choose Check again in Settings → AI providers, or send anyway; the backend reports the real failure if the route is not ready.',
      pending: true,
      blocked: false,
    };
  }
  return {
    kind: 'pending',
    label: 'checking…',
    badgeLabel: 'Checking…',
    tone: 'info',
    reason: reasonOf(provider) || null,
    guidance:
      'The backend is probing this CLI automatically. You can send while it checks; it is never marked available before the probe answers.',
    pending: true,
    blocked: false,
  };
}

function unavailableReadiness(provider: ProviderRecord, reason: string): ProviderReadiness {
  const hint = cliHint(provider);
  if (ENVIRONMENT_RE.test(reason)) {
    return {
      kind: 'unavailable',
      label: 'check failed',
      badgeLabel: 'Check failed',
      tone: 'warning',
      reason: reason || null,
      guidance:
        'The backend could not create a private temporary directory for the CLI check. Check TMPDIR and file permissions for the backend, then choose Check again.',
      pending: false,
      blocked: true,
    };
  }
  if (TIMEOUT_RE.test(reason)) {
    return {
      kind: 'timeout',
      label: 'check timed out',
      badgeLabel: 'Check timed out',
      tone: 'warning',
      reason: reason || null,
      guidance: `Run \`${hint.binary} --version\` in a terminal to check the ${hint.name}, then choose Check again. You can retry the send once the CLI answers.`,
      pending: false,
      blocked: true,
    };
  }
  if (VERSION_RE.test(reason)) {
    return {
      kind: 'unavailable',
      label: 'version check failed',
      badgeLabel: 'Version check failed',
      tone: 'warning',
      reason: reason || null,
      guidance: `The ${hint.name} is installed but its version check failed. Run \`${hint.binary} --version\` in a terminal, fix what it reports, then choose Check again.`,
      pending: false,
      blocked: true,
    };
  }
  if (BINARY_RE.test(reason)) {
    return {
      kind: 'missing-binary',
      label: 'CLI not found',
      badgeLabel: 'CLI not found',
      tone: 'danger',
      reason: reason || null,
      guidance: `Install the ${hint.name} and make sure its executable is on PATH, or point ${hint.envVar} at the executable. Then choose Check again.`,
      pending: false,
      blocked: true,
    };
  }
  if (AUTH_UNCLEAR_RE.test(reason)) {
    return {
      kind: 'auth-unclear',
      label: 'sign-in state unclear',
      badgeLabel: 'Sign-in state unclear',
      tone: 'warning',
      reason: reason || null,
      guidance: `Run the ${hint.name}'s own sign-in status command in a terminal, then choose Check again. Dawn CAD could not tell whether it is signed in and does not guess.`,
      pending: false,
      blocked: true,
    };
  }
  if (AUTH_RE.test(reason)) {
    return {
      kind: 'signed-out',
      label: 'sign-in required',
      badgeLabel: 'Sign-in required',
      tone: 'warning',
      reason: reason || null,
      guidance: `Sign in with the ${hint.name} in a terminal (\`${hint.loginCommand}\`), then choose Check again. Dawn CAD never sees or stores the CLI sign-in.`,
      pending: false,
      blocked: true,
    };
  }
  return {
    kind: 'unavailable',
    label: 'unavailable',
    badgeLabel: 'Unavailable',
    tone: 'danger',
    reason: reason || null,
    guidance:
      'Check the provider in Settings → AI providers, then choose Check again.',
    pending: false,
    blocked: true,
  };
}

export function providerReadiness(
  provider: ProviderRecord,
  options: ProviderReadinessOptions = {},
): ProviderReadiness {
  if (provider.id === 'local') {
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
  if (isProviderProbeChecking(provider)) {
    return pendingReadiness(provider, options.probeTimedOut === true);
  }
  const reason = reasonOf(provider);
  if (provider.available === false || (isSubscriptionProvider(provider) && !provider.configured)) {
    return unavailableReadiness(provider, reason);
  }
  if (!provider.configured) {
    return {
      kind: 'unconfigured',
      label: 'not configured',
      badgeLabel: 'Not configured',
      tone: 'neutral',
      reason: reason || null,
      guidance:
        provider.id === 'openai' || provider.id === 'openrouter'
          ? 'Save an API key in Settings → AI providers.'
          : 'Configure the provider in Settings → AI providers.',
      pending: false,
      blocked: true,
    };
  }
  if (provider.available === null) {
    return {
      kind: 'unprobed',
      label: 'not probed',
      badgeLabel: 'Not probed',
      tone: 'neutral',
      reason: reason || null,
      guidance:
        'Availability has not been probed. This is not a claim that the provider is available.',
      pending: false,
      blocked: false,
    };
  }
  return {
    kind: 'ready',
    label: 'configured',
    badgeLabel: 'Configured',
    tone: 'success',
    reason: reason || null,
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
 * usage or rate limit gets limit guidance, not "the CLI could not run".
 */
export function providerFailureGuidance(code: string, text = ''): string | null {
  if (code.toLowerCase().startsWith('provider_') && USAGE_LIMIT.test(text)) {
    return 'The provider ran but its usage limit is reached. Pick another model or provider in the composer, or wait for the limit to reset, then retry.';
  }
  switch (code.toLowerCase()) {
    case 'provider_unavailable':
      return 'Open Settings → AI providers to check the CLI binary, sign-in and probe result, then retry.';
    case 'provider_not_configured':
    case 'missing_api_key':
      return 'Open Settings → AI providers to configure this provider, then retry.';
    case 'provider_timeout':
      return 'The provider did not answer in time. Check the CLI or network, then retry.';
    case 'provider_subprocess_error':
      return 'The CLI could not run. Check its executable path and sign-in, then retry.';
    case 'provider_network_error':
      return 'The provider could not be reached. Check the connection, then retry.';
    default:
      return null;
  }
}
