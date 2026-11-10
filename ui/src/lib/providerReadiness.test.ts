import { describe, expect, it } from 'vitest';

import type { ProviderRecord } from '../api/types';
import {
  hasCheckingProvider,
  isProviderProbeChecking,
  providerFailureGuidance,
  providerReadiness,
} from './providerReadiness';

function provider(overrides: Partial<ProviderRecord> = {}): ProviderRecord {
  return {
    id: 'codex_cli',
    name: 'Codex CLI',
    configured: true,
    notes: '',
    available: true,
    reason: 'Codex CLI 1.0 is installed and signed in',
    source: 'subscription (CLI)',
    ...overrides,
  };
}

describe('provider readiness', () => {
  it('reads a ready subscription only from a final backend verdict', () => {
    const readiness = providerReadiness(provider());
    expect(readiness.kind).toBe('ready');
    expect(readiness.blocked).toBe(false);
    expect(readiness.pending).toBe(false);
  });

  it('treats the initial checking row as pending and selectable', () => {
    const checking = provider({
      configured: false,
      available: null,
      reason: 'checking...',
    });
    expect(isProviderProbeChecking(checking)).toBe(true);
    expect(hasCheckingProvider([checking])).toBe(true);
    const readiness = providerReadiness(checking);
    expect(readiness.kind).toBe('pending');
    expect(readiness.blocked).toBe(false);
    expect(readiness.guidance).toMatch(/You can send while it checks/);
    expect(readiness.badgeLabel).toBe('Checking…');
  });

  it('withholds the availability claim when the bounded probe window elapsed', () => {
    const readiness = providerReadiness(
      provider({ configured: false, available: null, reason: 'checking...' }),
      { probeTimedOut: true },
    );
    expect(readiness.kind).toBe('pending-timeout');
    expect(readiness.blocked).toBe(false);
    expect(readiness.guidance).toMatch(/Choose Check again/);
    expect(readiness.badgeLabel).toBe('Check is taking longer');
  });

  it('turns a missing binary into actionable path guidance', () => {
    const readiness = providerReadiness(
      provider({
        configured: false,
        available: false,
        reason: 'the Codex CLI was not found on PATH or at DAWN_CAD_STUDIO_CODEX_CLI_PATH',
      }),
    );
    expect(readiness.kind).toBe('missing-binary');
    expect(readiness.blocked).toBe(true);
    expect(readiness.guidance).toMatch(/DAWN_CAD_STUDIO_CODEX_CLI_PATH/);
    expect(readiness.guidance).toMatch(/Check again/);
  });

  it('does not tell an installed CLI with a failing version check to install it', () => {
    const readiness = providerReadiness(
      provider({
        id: 'opencode_cli',
        name: 'OpenCode CLI',
        configured: false,
        available: false,
        reason:
          'the OpenCode CLI is installed but did not report a usable version: it exited with status 1',
      }),
    );
    expect(readiness.kind).toBe('unavailable');
    expect(readiness.badgeLabel).toBe('Version check failed');
    expect(readiness.guidance).not.toMatch(/Install the/);
    expect(readiness.guidance).toMatch(/opencode --version/);
  });

  it('turns a signed-out CLI into sign-in guidance', () => {
    const readiness = providerReadiness(
      provider({
        configured: false,
        available: false,
        reason: 'Claude Code CLI 2.1 is installed but reports that it is not signed in',
        id: 'claude_code',
        name: 'Claude Code CLI',
      }),
    );
    expect(readiness.kind).toBe('signed-out');
    expect(readiness.blocked).toBe(true);
    expect(readiness.guidance).toMatch(/Sign in with the Claude Code CLI/);
    expect(readiness.guidance).toMatch(/never sees or stores/);
  });

  it('does not call an unclear sign-in state signed out', () => {
    const unclear = providerReadiness(
      provider({
        configured: false,
        available: false,
        reason: 'the Codex CLI 0.166.0 is installed but did not report a clear sign-in state',
      }),
    );
    expect(unclear.kind).toBe('auth-unclear');
    expect(unclear.blocked).toBe(true);
    expect(unclear.badgeLabel).toBe('Sign-in state unclear');
    expect(unclear.guidance).toMatch(/could not tell/);
    expect(unclear.guidance).not.toMatch(/Sign in with/);

    const unchecked = providerReadiness(
      provider({
        configured: false,
        available: false,
        reason: 'the Claude Code CLI is installed but its sign-in status could not be checked',
      }),
    );
    expect(unchecked.kind).toBe('auth-unclear');
    expect(unchecked.blocked).toBe(true);
  });

  it('turns a probe timeout into a terminal, recoverable reason', () => {
    const readiness = providerReadiness(
      provider({
        configured: false,
        available: false,
        reason: 'the Codex CLI is installed but its availability check did not finish within 2 seconds',
      }),
    );
    expect(readiness.kind).toBe('timeout');
    expect(readiness.blocked).toBe(true);
    expect(readiness.guidance).toMatch(/codex --version/);

    const authTimeout = providerReadiness(
      provider({
        configured: false,
        available: false,
        reason: 'Claude Code CLI 2.1 is installed but its sign-in status check timed out after 5 seconds',
        id: 'claude_code',
      }),
    );
    expect(authTimeout.kind).toBe('timeout');
    expect(authTimeout.guidance).toMatch(/claude --version/);
  });

  it('names a private working-directory failure without blaming the binary', () => {
    const readiness = providerReadiness(
      provider({
        configured: false,
        available: false,
        reason:
          'the Codex CLI is installed but a private working directory for its availability check could not be created',
      }),
    );
    expect(readiness.kind).toBe('unavailable');
    expect(readiness.blocked).toBe(true);
    expect(readiness.guidance).toMatch(/TMPDIR/);
  });

  it('never marks an unprobed or unconfigured remote as available', () => {
    const unprobed = providerReadiness(
      provider({
        id: 'openai',
        name: 'OpenAI',
        source: 'stored',
        available: null,
        reason: null,
      }),
    );
    expect(unprobed.kind).toBe('unprobed');
    expect(unprobed.blocked).toBe(false);
    expect(unprobed.guidance).toMatch(/not a claim/);

    const unconfigured = providerReadiness(
      provider({
        id: 'openai',
        name: 'OpenAI',
        source: null,
        configured: false,
        available: null,
        reason: null,
      }),
    );
    expect(unconfigured.kind).toBe('unconfigured');
    expect(unconfigured.blocked).toBe(true);
    expect(unconfigured.guidance).toMatch(/Save an API key/);
  });

  it('keeps the local helper ready and names recovery for provider failures', () => {
    const local = providerReadiness(
      provider({
        id: 'local',
        name: 'Local Deterministic Helper',
        configured: true,
        available: null,
        reason: null,
        source: null,
      }),
    );
    expect(local.kind).toBe('ready');
    expect(local.blocked).toBe(false);
    expect(providerFailureGuidance('provider_unavailable')).toMatch(/AI providers/);
    expect(providerFailureGuidance('provider_timeout')).toMatch(/did not answer/);
    expect(providerFailureGuidance('something_else')).toBeNull();
    const limit =
      '{"type":"error","error":{"type":"provider.free-limit","message":"Free usage limit reached.","status":429}}';
    expect(providerFailureGuidance('provider_subprocess_error', limit)).toMatch(/usage limit is reached/);
    expect(providerFailureGuidance('provider_subprocess_error', 'exit 127')).toMatch(/could not run/);
  });
});
