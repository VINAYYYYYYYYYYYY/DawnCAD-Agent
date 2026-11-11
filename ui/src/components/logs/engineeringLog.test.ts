import { describe, expect, it } from 'vitest';

import type { JournalEvent } from '../../api/types';
import { deriveEngineeringLog, formatCheckValue, formatMm } from './engineeringLog';

let sequence = 0;
function event(event_type: string, payload: Record<string, unknown>, at: string): JournalEvent {
  sequence += 1;
  return {
    sequence,
    event_type,
    aggregate_id: 'studio',
    payload,
    digest: 'd',
    occurred_at: at,
    previous_event_digest: 'p',
    event_digest: 'e',
  };
}

describe('deriveEngineeringLog', () => {
  it('folds one build into one entry with its geometry, checks and files', () => {
    const id = 'a'.repeat(64);
    const entries = deriveEngineeringLog([
      event('design.intent', { design_id: id, label: 'Flange', provider: 'freecad' }, '2026-11-11T10:00:00.000Z'),
      event('provider.build.requested', { design_id: id, provider: 'freecad', provider_version: '1.1.4' }, '2026-11-11T10:00:00.100Z'),
      event('provider.build.completed', { design_id: id, measured_by: 'FreeCAD', warnings: ['pocket at step 3 removed no material'] }, '2026-11-11T10:00:00.700Z'),
      event('artifact.stored', { design_id: id, kind: 'step', size_bytes: 6366 }, '2026-11-11T10:00:00.710Z'),
      event('design.measured', { design_id: id, volume_mm3: 133831.8, surface_area_mm2: 27583.2, solid_count: 1, bounds: { min: [-60, -60, 0], max: [60, 60, 12] } }, '2026-11-11T10:00:00.720Z'),
      event('design.checked', { design_id: id, verified: false, checks: [
        { id: 'brep_valid', label: 'B-Rep valid', status: 'passed', expected: true, measured: true },
        { id: 'cuts_effective', label: 'Cuts remove material', status: 'failed', expected: true, measured: false },
      ] }, '2026-11-11T10:00:00.730Z'),
      event('chat.turn', { provider: 'opencode_go', model: 'deepseek', design_requested: true, design_id: id, usage: { input_tokens: 100, output_tokens: 20 } }, '2026-11-11T10:00:01.000Z'),
    ]);
    expect(entries).toHaveLength(2);
    expect(entries[0]?.kind).toBe('chat');
    const build = entries[1];
    if (build?.kind !== 'build') throw new Error('expected a build');
    expect(build.label).toBe('Flange');
    expect(build.engineVersion).toBe('1.1.4');
    expect(build.durationMs).toBe(600);
    expect(build.sizeMm).toEqual([120, 120, 12]);
    expect(build.result).toBe('not_verified');
    expect(build.checks.map((check) => check.status)).toEqual(['passed', 'failed']);
    expect(build.warnings).toEqual(['pocket at step 3 removed no material']);
    expect(build.files).toEqual([{ kind: 'step', sizeBytes: 6366 }]);
  });

  it('groups measured calls with their turn even when events interleave', () => {
    const at = '2026-11-11T10:00:00.000Z';
    const entries = deriveEngineeringLog([
      event('provider.call', { turn_id: 'a', purpose: 'part', seconds: 1.2, input_tokens: 10, output_tokens: 4, reasoning_tokens: 2, result: 'ok' }, at),
      event('provider.call', { turn_id: 'b', purpose: 'chat', seconds: 2, result: 'cancelled' }, at),
      event('chat.turn', { turn_id: 'a', seconds: 3 }, at),
      event('chat.turn', { turn_id: 'b', seconds: 4 }, at),
    ]);
    const [b, a] = entries;
    if (a?.kind !== 'chat' || b?.kind !== 'chat') throw new Error('expected chats');
    expect(a.seconds).toBe(3);
    expect(a.calls).toMatchObject([{ purpose: 'part', seconds: 1.2, inputTokens: 10, outputTokens: 4, reasoningTokens: 2 }]);
    expect(b.calls).toMatchObject([{ purpose: 'chat', result: 'cancelled', inputTokens: null }]);
  });

  it('formats values the way a drawing prints them', () => {
    expect(formatMm(133831.8)).toBe('133 832');
    expect(formatMm(12.345, 2)).toBe('12.35');
    expect(formatMm(null)).toBe('not reported');
    expect(formatCheckValue([-30, 30], 'mm')).toBe('-30.000 … 30.000 mm');
    expect(formatCheckValue(true, 'bool')).toBe('yes');
  });
});
