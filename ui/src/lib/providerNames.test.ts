import { describe, expect, it } from 'vitest';

import {
  OTHER_PROVIDER_GROUP,
  PROVIDER_GROUPS,
  isLocalProviderId,
  providerDisplayName,
  providerGroupId,
  providerGroupLabel,
} from './providerNames';

describe('provider names and groups', () => {
  it('groups every registry provider into the documented sections', () => {
    expect(PROVIDER_GROUPS.map((group) => group.label)).toEqual([
      'OpenCode',
      'Model labs',
      'Gateways & clouds',
      'On this machine',
    ]);
    expect(providerGroupId('opencode_go')).toBe('opencode');
    expect(providerGroupId('anthropic')).toBe('labs');
    expect(providerGroupId('azure_openai')).toBe('gateways');
    expect(providerGroupId('ollama')).toBe('local');
  });

  it('never hides an unknown provider', () => {
    expect(providerGroupId('future_provider')).toBe(OTHER_PROVIDER_GROUP.id);
    expect(providerGroupLabel('future_provider')).toBe('Other providers');
    expect(providerDisplayName('future_provider')).toBe('future_provider');
  });

  it('names the new providers and no longer names the CLI ids', () => {
    expect(providerDisplayName('opencode_go')).toBe('OpenCode Go');
    expect(providerDisplayName('bedrock')).toBe('Amazon Bedrock');
    expect(providerDisplayName('lmstudio')).toBe('LM Studio (local)');
    expect(providerDisplayName('codex_cli')).toBe('codex_cli');
  });

  it('treats only the local routes as local', () => {
    expect(isLocalProviderId('local')).toBe(true);
    expect(isLocalProviderId('ollama')).toBe(true);
    expect(isLocalProviderId('lmstudio')).toBe(true);
    expect(isLocalProviderId('openai')).toBe(false);
  });
});
