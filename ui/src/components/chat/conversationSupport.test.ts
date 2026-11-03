import { describe, expect, it } from 'vitest';

import type { JournalEvent } from '../../api/types';
import { describeStageEvent } from './conversationSupport';

function event(eventType: string, payload: Record<string, unknown> | null): JournalEvent {
  return {
    sequence: 1,
    event_type: eventType,
    aggregate_id: 'a'.repeat(64),
    payload,
    digest: 'd'.repeat(64),
    occurred_at: '2026-11-03T14:32:58.204Z',
    previous_event_digest: 'e'.repeat(64),
    event_digest: 'f'.repeat(64),
  };
}

describe('describeStageEvent', () => {
  it('reads the real view.imported triangles key', () => {
    expect(describeStageEvent(event('view.imported', { triangles: 1842 }))).toBe(
      'view.imported — 1,842 triangles',
    );
  });

  it('keeps the old triangle_count fixture working', () => {
    expect(describeStageEvent(event('view.imported', { triangle_count: 12 }))).toBe(
      'view.imported — 12 triangles',
    );
  });

  it('does not invent a triangle count when the payload has none', () => {
    expect(describeStageEvent(event('view.imported', { engine: 'opencascade' }))).toBe(
      'view.imported',
    );
  });
});
