import { describe, expect, it } from 'vitest';

import { foldProviderRecords } from './providers';
import type { ProviderRecord } from './types';

function provider(id: string, name: string): ProviderRecord {
  return {
    id,
    name,
    configured: false,
    notes: '',
    available: null,
    reason: null,
    source: null,
  };
}

describe('provider folding', () => {
  it('drops the historical codex row when codex_cli exists', () => {
    const folded = foldProviderRecords([
      provider('codex', 'Codex CLI'),
      provider('codex_cli', 'Codex CLI'),
      provider('local', 'Local helper'),
    ]);
    expect(folded.map((record) => record.id)).toEqual(['codex_cli', 'local']);
  });

  it('renames an alone codex row so the same route is addressable', () => {
    const folded = foldProviderRecords([provider('codex', 'Codex CLI')]);
    expect(folded).toHaveLength(1);
    expect(folded[0]?.id).toBe('codex_cli');
    expect(folded[0]?.name).toBe('Codex CLI');
  });
});
