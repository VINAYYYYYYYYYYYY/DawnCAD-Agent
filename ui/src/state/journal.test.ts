import { describe, expect, it } from 'vitest';

import {
  buildStatusMap,
  deriveBuildRows,
  runningBuildCount,
} from './journal';
import type { JournalEvent } from '../api/types';

const DESIGN_A = 'a'.repeat(64);
const DESIGN_B = 'b'.repeat(64);
const DESIGN_C = 'c'.repeat(64);

function event(
  sequence: number,
  eventType: string,
  designId: string,
  payload: Record<string, unknown> = {},
  occurredAt = '2026-11-03T14:32:00Z',
): JournalEvent {
  return {
    sequence,
    event_type: eventType,
    aggregate_id: designId,
    payload: { design_id: designId, ...payload },
    digest: 'd'.repeat(64),
    occurred_at: occurredAt,
    previous_event_digest: 'e'.repeat(64),
    event_digest: 'f'.repeat(64),
  };
}

describe('build rows', () => {
  it('derives a verified row from the checked event', () => {
    const rows = deriveBuildRows([
      event(1, 'design.intent', DESIGN_A, { family: 'bracket' }),
      event(2, 'provider.build.requested', DESIGN_A, { provider: 'freecad' }),
      event(3, 'design.checked', DESIGN_A, {
        verified: true,
        checks: [
          { status: 'passed' },
          { status: 'passed' },
          { status: 'not_reported' },
        ],
      }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('verified');
    expect(rows[0]?.checksPassed).toBe(2);
    expect(rows[0]?.checksTotal).toBe(3);
    expect(rows[0]?.provider).toBe('freecad');
  });

  it('distinguishes checks failed, unverified and not_reported', () => {
    const rows = deriveBuildRows([
      event(1, 'design.checked', DESIGN_A, {
        verified: false,
        checks: [{ status: 'failed' }, { status: 'not_reported' }],
      }),
      event(2, 'design.checked', DESIGN_B, {
        verified: false,
        checks: [{ status: 'not_reported' }],
      }),
    ]);
    const byId = new Map(rows.map((row) => [row.designId, row]));
    expect(byId.get(DESIGN_A)?.status).toBe('checks_failed');
    expect(byId.get(DESIGN_B)?.status).toBe('unverified');
  });

  it('marks a started build without a terminal event as building', () => {
    expect(runningBuildCount([event(1, 'provider.build.requested', DESIGN_A)])).toBe(1);
    const rows = deriveBuildRows([
      event(1, 'design.intent', DESIGN_A),
      event(2, 'design.cancelled', DESIGN_B),
    ]);
    const byId = new Map(rows.map((row) => [row.designId, row]));
    expect(byId.get(DESIGN_A)?.status).toBe('building');
    expect(byId.get(DESIGN_B)?.status).toBe('cancelled');
    expect(runningBuildCount(rows.flatMap((row) => row.events))).toBe(1);
  });

  it('uses the last terminal event', () => {
    const rows = deriveBuildRows([
      event(1, 'provider.build.failed', DESIGN_C),
      event(2, 'design.rejected', DESIGN_C, { reason: 'refused' }),
    ]);
    expect(rows[0]?.status).toBe('rejected');
  });

  it('uses the client design for a label and the check counts', () => {
    const rows = deriveBuildRows(
      [event(1, 'provider.build.requested', DESIGN_A)],
      {
        [DESIGN_A]: {
          design_id: DESIGN_A,
          label: 'L-bracket 03',
          provider: 'freecad',
          provider_version: '1.1.4',
          measured_by: 'FreeCAD',
          script: {},
          measured: {
            volume_mm3: null,
            surface_area_mm2: null,
            centroid_mm: null,
            bounds: null,
            size_mm: null,
            valid: null,
            solid_count: null,
            mass_g: null,
          },
          checks: [],
          verified: false,
          view: {
            positions: [],
            normals: [],
            indices: [],
            vertex_count: 0,
            triangle_count: 0,
            deflection_mm: 0,
            engine: 'ocp',
            bounds: { min: [0, 0, 0], max: [0, 0, 0] },
            solids: 0,
            warnings: [],
          },
          artifacts: {
            script_sha256: 'a'.repeat(64),
            step_sha256: null,
            native_sha256: null,
            native_kind: null,
          },
          journal_head: null,
          material: null,
          tolerances: [],
          declared_envelope: null,
          cached: false,
          warnings: [],
          component_count: 0,
          fused: false,
        },
      },
    );
    expect(rows[0]?.label).toBe('L-bracket 03');
    expect(rows[0]?.providerVersion).toBe('1.1.4');
  });

  it('never turns a STEP-import artifact digest into a fabricated build row', () => {
    const importEvent: JournalEvent = {
      sequence: 1,
      event_type: 'view.imported',
      aggregate_id: DESIGN_C,
      payload: { role: 'view-only', solids: 1 },
      digest: 'd'.repeat(64),
      occurred_at: '2026-11-03T14:32:00Z',
      previous_event_digest: 'e'.repeat(64),
      event_digest: 'f'.repeat(64),
    };
    const storedEvent: JournalEvent = {
      ...importEvent,
      sequence: 2,
      event_type: 'artifact.stored',
      payload: { kind: 'step', size_bytes: 14_190 },
    };
    expect(deriveBuildRows([importEvent, storedEvent])).toHaveLength(0);
    expect(deriveBuildRows([importEvent, event(3, 'design.intent', DESIGN_A)])).toHaveLength(1);
  });

  it('exposes a status map for tests and the screens', () => {
    const states = buildStatusMap([
      event(1, 'design.checked', DESIGN_A, {
        verified: true,
        checks: [{ status: 'passed' }],
      }),
    ]);
    expect(states.get(DESIGN_A)).toBe('verified');
  });
});
