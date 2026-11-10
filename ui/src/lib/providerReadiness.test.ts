import { describe, expect, it } from 'vitest';

import type { ProviderRecord } from '../api/types';
import { providerFailureGuidance, providerReadiness } from './providerReadiness';

function provider(overrides: Partial<ProviderRecord> = {}): ProviderRecord {
  return {
    id: 'anthropic',
    name: 'Anthropic',
    kind: 'api_key',
    configured: true,
    notes: '',
    available: null,
    reason: null,
    source: 'stored',
    key_env: 'ANTHROPIC_API_KEY',
    key_url: 'https://console.anthropic.com/settings/keys',
    options: [],
    default_model: 'claude-sonnet-4-5',
    ...overrides,
  };
}

describe('provider readiness', () => {
  it('reads a configured API-key provider as ready without a CLI probe', () => {
    const readiness = providerReadiness(provider());
    expect(readiness.kind).toBe('ready');
    expect(readiness.badgeLabel).toBe('Configured');
    expect(readiness.blocked).toBe(false);
    expect(readiness.pending).toBe(false);
    expect(readiness.guidance).toBeNull();
  });

  it('keeps a configured provider ready even when no probe reported availability', () => {
    const readiness = providerReadiness(
      provider({ available: null, reason: 'usage limits apply' }),
    );
    expect(readiness.kind).toBe('ready');
    expect(readiness.reason).toBe('usage limits apply');
  });

  it('blocks an unconfigured provider and names the env var', () => {
    const readiness = providerReadiness(provider({ configured: false, source: null }));
    expect(readiness.kind).toBe('unconfigured');
    expect(readiness.blocked).toBe(true);
    expect(readiness.guidance).toMatch(/ANTHROPIC_API_KEY/);
  });

  it('treats local and built-in providers as ready without a key', () => {
    for (const [id, kind] of [
      ['local', 'builtin'],
      ['ollama', 'local'],
      ['lmstudio', 'local'],
    ] as const) {
      const readiness = providerReadiness(
        provider({ id, kind, configured: true, key_env: null, source: null }),
      );
      expect(readiness.kind).toBe('ready');
      expect(readiness.blocked).toBe(false);
    }
  });

  it('keeps the usage-limit guidance and drops CLI-only guidance', () => {
    const limit =
      '{"type":"error","error":{"type":"provider.free-limit","message":"Free usage limit reached.","status":429}}';
    expect(providerFailureGuidance('provider_rate_limit', limit)).toMatch(
      /usage limit is reached/,
    );
    expect(providerFailureGuidance('provider_unavailable')).toMatch(/AI providers/);
    expect(providerFailureGuidance('provider_timeout')).toMatch(/did not answer/);
    expect(providerFailureGuidance('provider_subprocess_error', 'exit 127')).toBeNull();
    expect(providerFailureGuidance('missing_api_key')).toMatch(/API key/);
    expect(providerFailureGuidance('something_else')).toBeNull();
    expect(providerFailureGuidance('provider_auth_failed')).toMatch(/rejected the API key/);
    expect(providerFailureGuidance('provider_model_not_found')).toMatch(/another model/);
    expect(providerFailureGuidance('provider_rate_limited')).toMatch(/usage limit is reached/);
  });
});
