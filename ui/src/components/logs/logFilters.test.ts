import { describe, expect, it } from 'vitest';

import type { JournalEvent, JournalVerify } from '../../api/types';
import {
  chainBadgeState,
  chainCellState,
  filterJournalEvents,
  formatEventTime,
  formatEventTimestamp,
  journalEventsToJsonl,
  logDesignIdOf,
  seenEventTypes,
  summariseEvent,
} from './logFilters';

const DESIGN_A = 'a'.repeat(64);

function event(
  sequence: number,
  eventType: string,
  payload: Record<string, unknown> | null = {},
  occurredAt = '2026-11-03T14:32:58.204Z',
  aggregateId = 'chat',
): JournalEvent {
  return {
    sequence,
    event_type: eventType,
    aggregate_id: aggregateId,
    payload: payload === null ? null : { design_id: DESIGN_A, ...payload },
    digest: 'd'.repeat(64),
    occurred_at: occurredAt,
    previous_event_digest: 'e'.repeat(64),
    event_digest: 'f'.repeat(64),
  };
}

const VERIFIED: JournalVerify = {
  ok: true,
  event_count: 412,
  head_digest: '9'.repeat(64),
  first_bad_sequence: null,
};

describe('journal event summaries', () => {
  it('summarises chat turns with usage, revisions and failures', () => {
    expect(
      summariseEvent(
        event(1, 'chat.turn', {
          provider: 'local',
          model: null,
          usage: { input_tokens: 1284, output_tokens: 96 },
        }),
      ),
    ).toBe('local · 1,284 in · 96 out');
    expect(
      summariseEvent(
        event(2, 'chat.turn', {
          provider: 'local',
          model: 'helper',
          prompt_chars: 42,
          base_design_id: DESIGN_A,
          failure: 'timeout',
        }),
      ),
    ).toBe('local · helper · 42 chars · edit of aaaaaaaa · failed: timeout');
  });

  it('summarises design, build and export events from their real fields', () => {
    expect(summariseEvent(event(1, 'design.intent', { provider: 'freecad' }))).toBe(
      'design requested · freecad',
    );
    expect(summariseEvent(event(2, 'design.intent', { provider: null }))).toBe(
      'design requested · no CAD provider',
    );
    expect(
      summariseEvent(
        event(3, 'provider.build.completed', { provider: 'freecad', provider_version: '1.1.4' }),
      ),
    ).toBe('freecad · 1.1.4');
    expect(
      summariseEvent(
        event(4, 'provider.build.failed', {
          provider: 'freecad',
          provider_version: '1.1.4',
          reason: 'refused',
        }),
      ),
    ).toBe('freecad · 1.1.4 · refused');
    expect(
      summariseEvent(event(5, 'design.measured', { volume_mm3: 84120.45, surface_area_mm2: null })),
    ).toBe('volume 84120.45 mm³ · area — mm²');
    expect(
      summariseEvent(
        event(6, 'design.checked', {
          verified: true,
          checks: [{ status: 'passed' }, { status: 'passed' }],
        }),
      ),
    ).toBe('verified · 2/2 checks');
    expect(
      summariseEvent(
        event(7, 'design.checked', {
          verified: false,
          checks: [{ status: 'failed' }, { status: 'not_reported' }],
        }),
      ),
    ).toBe('1 failed · 1 not reported of 2 checks');
    expect(summariseEvent(event(8, 'design.rejected', { reason: 'bad profile' }))).toBe(
      'bad profile',
    );
    expect(
      summariseEvent(
        event(9, 'artifact.stored', {
          kind: 'step',
          size_bytes: 14820,
          sha256: '9f2c1a80'.padEnd(64, '0'),
        }),
      ),
    ).toBe('step · 14,820 bytes · 9f2c1a80');
    expect(
      summariseEvent(
        event(10, 'export.completed', {
          format: 'step',
          filename: 'dawncad.step',
          size_bytes: 1024,
        }),
      ),
    ).toBe('step · dawncad.step · 1,024 bytes');
    expect(
      summariseEvent(event(11, 'view.imported', { solids: 1, triangles: 1842 })),
    ).toBe('OpenCascade import · 1 solids · 1,842 triangles');
    expect(summariseEvent(event(12, 'future.event', { note: 'first string' }))).toBe(
      'first string',
    );
    expect(summariseEvent(event(13, 'future.event', { count: 2 }))).toBe('future.event');
  });
});

describe('journal filters', () => {
  const now = new Date('2026-11-03T15:00:00.000Z').getTime();
  const events = [
    event(1, 'chat.turn', { provider: 'local' }, '2026-11-03T14:58:00.000Z'),
    event(2, 'design.checked', { verified: true }, '2026-11-03T14:20:00.000Z'),
    event(3, 'artifact.stored', { kind: 'step', size_bytes: 10 }, '2026-11-03T10:00:00.000Z'),
    event(4, 'future.event', { note: 'anvil' }, '2026-11-01T09:00:00.000Z'),
  ];

  it('searches type, design id, payload and digests', () => {
    expect(filterJournalEvents(events, {
      query: 'anvil',
      types: [],
      range: 'all',
      order: 'newest',
    }, now).map((item) => item.sequence)).toEqual([4]);
    expect(filterJournalEvents(events, {
      query: DESIGN_A,
      types: ['design.checked'],
      range: 'all',
      order: 'newest',
    }, now).map((item) => item.sequence)).toEqual([2]);
    expect(filterJournalEvents(events, {
      query: 'f'.repeat(64),
      types: [],
      range: 'all',
      order: 'newest',
    }, now)).toHaveLength(4);
  });

  it('composes type, range and order', () => {
    expect(filterJournalEvents(events, {
      query: '',
      types: ['chat.turn', 'design.checked'],
      range: '1h',
      order: 'oldest',
    }, now).map((item) => item.sequence)).toEqual([1, 2]);
    expect(filterJournalEvents(events, {
      query: '',
      types: [],
      range: '5m',
      order: 'newest',
    }, now).map((item) => item.sequence)).toEqual([1]);
  });

  it('offers the known 15 types plus a new type seen in the data', () => {
    const options = seenEventTypes(events);
    expect(options).toHaveLength(16);
    expect(options.some((option) => option.value === 'design.intent' && option.count === 0)).toBe(
      true,
    );
    expect(options.find((option) => option.value === 'future.event')?.count).toBe(1);
  });

  it('writes one full event per JSONL line', () => {
    const jsonl = journalEventsToJsonl([events[0]!]);
    expect(jsonl.endsWith('\n')).toBe(true);
    expect(JSON.parse(jsonl.trim())).toMatchObject({ sequence: 1, event_type: 'chat.turn' });
  });
});

describe('chain display rules', () => {
  it('marks rows ok only within the verified count and broken from the bad sequence', () => {
    const rows = [event(1, 'chat.turn'), event(2, 'chat.turn'), event(3, 'chat.turn')];
    expect(chainCellState(rows[0]!, VERIFIED)).toBe('ok');
    expect(chainCellState(event(413, 'chat.turn'), VERIFIED)).toBeNull();
    const broken: JournalVerify = {
      ok: false,
      event_count: 3,
      head_digest: null,
      first_bad_sequence: 2,
    };
    expect(chainCellState(rows[0]!, broken)).toBe('ok');
    expect(chainCellState(rows[1]!, broken)).toBe('broken');
    expect(chainCellState(rows[2]!, broken)).toBe('broken');
    expect(chainCellState(rows[0]!, null)).toBeNull();
  });

  it('shows Chain OK only for ok true, broken only when a sequence is named', () => {
    expect(chainBadgeState(VERIFIED, null)).toMatchObject({ kind: 'ok', label: 'Chain OK' });
    expect(
      chainBadgeState(
        { ok: false, event_count: 4, head_digest: null, first_bad_sequence: 3 },
        null,
      ),
    ).toMatchObject({ kind: 'broken', label: 'Chain broken @ 3' });
    expect(
      chainBadgeState({ ok: false, event_count: 4, head_digest: null, first_bad_sequence: null }, null),
    ).toMatchObject({ kind: 'unverified', label: 'Chain not verified' });
    expect(chainBadgeState(null, 'timeout')).toMatchObject({
      kind: 'unknown',
      label: 'Chain unknown',
    });
  });

  it('formats local event time without inventing a value', () => {
    const iso = '2026-11-03T14:32:58.204Z';
    const date = new Date(iso);
    const clock = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(
      2,
      '0',
    )}:${String(date.getSeconds()).padStart(2, '0')}`;
    expect(formatEventTime(iso)).toBe(clock);
    expect(formatEventTimestamp(iso)).toContain(clock);
    expect(formatEventTime('not-a-date')).toBe('—');
  });
});


describe('design id column', () => {
  it('does not render a view-only STEP import digest as a design id', () => {
    const digest = 'c'.repeat(64);
    const imported = event(
      7,
      'view.imported',
      { step_sha256: digest, solids: 1, design_id: undefined },
      '2026-11-03T14:33:00.000Z',
      digest,
    );
    const stored = event(
      8,
      'artifact.stored',
      { kind: 'step', sha256: digest, design_id: undefined },
      '2026-11-03T14:33:01.000Z',
      digest,
    );
    expect(logDesignIdOf(imported)).toBeNull();
    expect(logDesignIdOf(stored)).toBeNull();
  });

  it('keeps the aggregate fallback for design-scoped events', () => {
    const designId = 'd'.repeat(64);
    expect(
      logDesignIdOf(
        event(9, 'design.measured', null, '2026-11-03T14:33:02.000Z', designId),
      ),
    ).toBe(designId);
    expect(
      logDesignIdOf(
        event(10, 'provider.build.completed', null, '2026-11-03T14:33:03.000Z', designId),
      ),
    ).toBe(designId);
  });
});
