import { describe, expect, it } from 'vitest';

import {
  ARTIFACT_KINDS,
  CHAT_PROVIDER_IDS,
  DESIGN_ID_PATTERN,
  isArtifactKind,
  isCadProviderId,
  isChatProviderId,
  isDesignId,
  isExportFormat,
  isLegacyChatProviderId,
  isSectionPlane,
  newId,
  shortId,
} from './ids';

const DESIGN_ID = 'a'.repeat(64);

describe('design ids', () => {
  it('accepts exactly 64 lowercase hex characters', () => {
    expect(isDesignId(DESIGN_ID)).toBe(true);
    expect(isDesignId('A'.repeat(64))).toBe(false);
    expect(isDesignId('a'.repeat(63))).toBe(false);
    expect(isDesignId(`${'a'.repeat(63)}g`)).toBe(false);
    expect(isDesignId(null)).toBe(false);
    expect(DESIGN_ID_PATTERN.test(DESIGN_ID)).toBe(true);
  });

  it('shortens a digest to eight characters', () => {
    expect(shortId(DESIGN_ID)).toBe('aaaaaaaa');
    expect(shortId('abc')).toBe('abc');
    expect(shortId(null)).toBe('—');
  });
});

describe('closed provider sets', () => {
  it('lists only the API-key and local registry ids', () => {
    expect(CHAT_PROVIDER_IDS).toEqual(
      expect.arrayContaining(['opencode_go', 'opencode_zen', 'anthropic', 'bedrock', 'ollama']),
    );
    expect(isChatProviderId('opencode_go')).toBe(true);
    expect(isChatProviderId('ollama')).toBe(true);
    expect(isChatProviderId('codex_cli')).toBe(false);
    expect(isChatProviderId('claude_code')).toBe(false);
  });

  it('recognises the removed CLI ids as legacy values', () => {
    for (const id of ['codex', 'codex_cli', 'claude_code', 'opencode_cli', 'dsh']) {
      expect(isLegacyChatProviderId(id)).toBe(true);
      expect(isChatProviderId(id)).toBe(false);
    }
    expect(isLegacyChatProviderId('anthropic')).toBe(false);
  });

  it('accepts only the ADR-0011 CAD providers', () => {
    expect(isCadProviderId('opencascade')).toBe(true);
    expect(isCadProviderId('freecad')).toBe(true);
    expect(isCadProviderId('solidedge')).toBe(true);
    expect(isCadProviderId('fusion')).toBe(false);
  });

  it('accepts only the fixed planes, views, kinds and formats', () => {
    expect(isSectionPlane('XY')).toBe(true);
    expect(isSectionPlane('xz')).toBe(false);
    expect(ARTIFACT_KINDS).toEqual(['script', 'step', 'fcstd', 'stl']);
    expect(isArtifactKind('step')).toBe(true);
    expect(isArtifactKind('drawing')).toBe(false);
    expect(isExportFormat('step')).toBe(true);
    expect(isExportFormat('fcstd')).toBe(false);
  });
});

describe('newId', () => {
  it('creates a UUID v4 shaped id', () => {
    const value = newId();
    expect(value).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newId()).not.toBe(value);
  });
});
