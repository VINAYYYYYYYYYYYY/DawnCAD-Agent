import { describe, expect, it } from 'vitest';

import type { DesignResult, JournalEvent } from '../../api/types';
import { deriveBuildRows } from '../../state/journal';
import { formatTimestamp } from '../../lib/format';
import {
  artifactDigestsForDesign,
  buildChecksText,
  buildDurationMs,
  buildLabelOf,
  buildProviderOf,
  buildProviderVersionOf,
  buildRowsToCsv,
  buildStatusEvidence,
  buildStatusOptions,
  buildArtifactsOf,
  deriveBuildKpis,
  filterBuildRows,
  isBuildFilterActive,
  seenBuildProviders,
} from './buildFilters';

const DESIGN_A = 'a'.repeat(64);
const DESIGN_B = 'b'.repeat(64);
const DESIGN_C = 'c'.repeat(64);

function event(
  sequence: number,
  eventType: string,
  designId: string,
  payload: Record<string, unknown> = {},
  occurredAt = '2026-11-03T14:32:00.000Z',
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

const DESIGN: DesignResult = {
  design_id: DESIGN_A,
  label: 'L-bracket 03',
  provider: 'freecad',
  provider_version: '1.1.4',
  measured_by: 'FreeCAD',
  script: {},
  measured: {
    volume_mm3: 84120,
    surface_area_mm2: 18450,
    centroid_mm: [20, 20, 10],
    bounds: { min: [0, 0, 0], max: [60, 45, 40] },
    size_mm: [60, 45, 40],
    valid: true,
    solid_count: 1,
    mass_g: null,
  },
  checks: [
    {
      id: 'volume',
      label: 'Volume',
      expected: [83000, 85000],
      measured: 84120,
      tolerance: 10,
      unit: 'mm3',
      passed: true,
      status: 'passed',
    },
  ],
  verified: true,
  view: {
    positions: [],
    normals: [],
    indices: [],
    vertex_count: 0,
    triangle_count: 0,
    deflection_mm: 0,
    engine: 'ocp',
    bounds: { min: [0, 0, 0], max: [60, 45, 40] },
    solids: 1,
    warnings: [],
  },
  artifacts: {
    script_sha256: 'b'.repeat(64),
    step_sha256: 'c'.repeat(64),
    native_sha256: 'e'.repeat(64),
    native_kind: 'FCStd',
  },
  journal_head: 'd'.repeat(64),
  material: null,
  tolerances: [],
  declared_envelope: null,
  cached: false,
  warnings: [],
  component_count: 1,
  fused: false,
};

describe('build rows presentation', () => {
  it('falls back to the chat turn cad_provider and build version', () => {
    const rows = deriveBuildRows([
      event(1, 'chat.turn', DESIGN_A, { cad_provider: 'freecad', design_requested: true }),
      event(2, 'provider.build.completed', DESIGN_A, {
        provider: 'freecad',
        provider_version: '1.2.0',
      }),
    ]);
    const row = rows[0];
    expect(row).toBeDefined();
    if (!row) return;
    expect(buildProviderOf(row)).toBe('freecad');
    expect(buildProviderVersionOf(row)).toBe('1.2.0');
  });

  it('renders checks as passed/total, failed of total, or an em dash', () => {
    const rows = deriveBuildRows([
      event(1, 'design.checked', DESIGN_A, {
        verified: true,
        checks: [{ status: 'passed' }, { status: 'passed' }],
      }),
      event(2, 'design.checked', DESIGN_B, {
        verified: false,
        checks: [{ status: 'failed' }, { status: 'failed' }, { status: 'not_reported' }],
      }),
      event(3, 'design.intent', DESIGN_C),
    ]);
    const byId = new Map(rows.map((row) => [row.designId, row]));
    expect(buildChecksText(byId.get(DESIGN_A)!)).toBe('2/2');
    expect(buildChecksText(byId.get(DESIGN_B)!)).toBe('2 failed of 3');
    expect(buildChecksText(byId.get(DESIGN_C)!)).toBe('—');
  });

  it('computes duration only when a start and a terminal event exist', () => {
    const rows = deriveBuildRows([
      event(1, 'provider.build.requested', DESIGN_A, {}, '2026-11-03T14:32:00.000Z'),
      event(2, 'design.checked', DESIGN_A, { verified: true, checks: [] }, '2026-11-03T14:32:02.400Z'),
      event(3, 'provider.build.requested', DESIGN_B, {}, '2026-11-03T14:35:00.000Z'),
    ]);
    const byId = new Map(rows.map((row) => [row.designId, row]));
    expect(buildDurationMs(byId.get(DESIGN_A)!)).toBe(2400);
    expect(buildDurationMs(byId.get(DESIGN_B)!)).toBeNull();
  });

  it('derives KPIs and mean duration from real rows', () => {
    const rows = deriveBuildRows([
      event(1, 'provider.build.requested', DESIGN_A, {}, '2026-11-03T14:32:00.000Z'),
      event(2, 'design.checked', DESIGN_A, { verified: true, checks: [{ status: 'passed' }] }, '2026-11-03T14:32:01.000Z'),
      event(3, 'provider.build.requested', DESIGN_B, {}, '2026-11-03T14:33:00.000Z'),
      event(4, 'design.checked', DESIGN_B, { verified: false, checks: [{ status: 'failed' }] }, '2026-11-03T14:33:03.000Z'),
      event(5, 'provider.build.requested', DESIGN_C, {}, '2026-11-03T14:34:00.000Z'),
    ]);
    const kpis = deriveBuildKpis(rows);
    expect(kpis.total).toBe(3);
    expect(kpis.verified).toBe(1);
    expect(kpis.checksFailed).toBe(1);
    expect(kpis.failed).toBe(1);
    expect(kpis.running).toBe(1);
    expect(kpis.durationSamples).toBe(2);
    expect(kpis.meanDurationMs).toBe(2000);
  });

  it('composes status, provider, date and label/id search filters', () => {
    const now = new Date('2026-11-03T15:00:00.000Z').getTime();
    const events = [
      event(1, 'provider.build.requested', DESIGN_A, { provider: 'freecad' }, '2026-11-03T14:32:00.000Z'),
      event(2, 'design.checked', DESIGN_A, { verified: true, checks: [] }, '2026-11-03T14:32:01.000Z'),
      event(3, 'provider.build.requested', DESIGN_B, { provider: 'freecad' }, '2026-10-20T10:00:00.000Z'),
      event(4, 'design.checked', DESIGN_B, { verified: false, checks: [{ status: 'failed' }] }, '2026-10-20T10:00:04.000Z'),
      event(5, 'provider.build.requested', DESIGN_C, { provider: 'opencascade' }, '2026-11-03T14:40:00.000Z'),
    ];
    const rows = deriveBuildRows(events, {
      [DESIGN_A]: DESIGN,
    });
    const filtered = filterBuildRows(
      rows,
      {
        query: 'bracket',
        statuses: ['verified'],
        providers: ['freecad'],
        range: '7d',
      },
      now,
    );
    expect(filtered.map((row) => row.designId)).toEqual([DESIGN_A]);
    expect(isBuildFilterActive({ query: '', statuses: [], providers: [], range: 'all' })).toBe(false);
  });

  it('lists only providers that actually appear and all eight status counts', () => {
    const rows = deriveBuildRows([
      event(1, 'provider.build.requested', DESIGN_A, { provider: 'freecad' }),
      event(2, 'provider.build.requested', DESIGN_B, { provider: 'opencascade' }),
      event(3, 'provider.build.requested', DESIGN_C, { provider: 'freecad' }),
    ]);
    const providers = seenBuildProviders(rows);
    expect(providers).toEqual([
      { value: 'freecad', label: 'freecad', count: 2 },
      { value: 'opencascade', label: 'opencascade', count: 1 },
    ]);
    const statuses = buildStatusOptions(rows);
    expect(statuses.map((option) => option.value)).toEqual([
      'building',
      'verified',
      'checks_failed',
      'unverified',
      'rejected',
      'build_failed',
      'cancelled',
      'unknown',
    ]);
    expect(statuses.find((option) => option.value === 'building')?.count).toBe(3);
  });

  it('writes the visible rows as CSV, quoting prose and using the em dash', () => {
    const rows = deriveBuildRows(
      [
        event(1, 'provider.build.requested', DESIGN_A, { provider: 'freecad', provider_version: '1.1.4' }, '2026-11-03T14:32:00.000Z'),
        event(2, 'design.checked', DESIGN_A, { verified: true, checks: [{ status: 'passed' }] }, '2026-11-03T14:32:01.200Z'),
      ],
      { [DESIGN_A]: DESIGN },
    );
    const csv = buildRowsToCsv(rows);
    expect(csv.split('\n')[0]).toBe(
      'time,design,design_id,status,provider,provider_version,checks_passed,checks_total,duration',
    );
    expect(csv).toContain(
      `${formatTimestamp(rows[0]?.startedAt)},L-bracket 03,${DESIGN_A},verified,freecad,1.1.4,1,1,1.2 s`,
    );
    const row = rows[0];
    expect(row).toBeDefined();
    if (row) {
      const quoted = buildRowsToCsv([{ ...row, label: 'Bracket, rev "2"' }]);
      expect(quoted).toContain('"Bracket, rev ""2"""');
    }
  });

  it('falls back to the journalled design intent label', () => {
    const rows = deriveBuildRows([
      event(1, 'design.intent', DESIGN_A, { label: 'Journal label', provider: 'freecad' }),
      event(2, 'provider.build.requested', DESIGN_A, { provider: 'freecad' }),
    ]);
    const row = rows[0];
    expect(row).toBeDefined();
    if (!row) return;
    expect(row.label).toBeNull();
    expect(buildLabelOf(row)).toBe('Journal label');
  });

  it('reads real artifact kinds, digests and sizes from artifact.stored', () => {
    const rows = deriveBuildRows([
      event(1, 'provider.build.requested', DESIGN_A, { provider: 'freecad' }),
      event(2, 'artifact.stored', DESIGN_A, {
        kind: 'script',
        size_bytes: 647,
        sha256: '1'.repeat(64),
      }),
      event(3, 'artifact.stored', DESIGN_A, {
        kind: 'step',
        size_bytes: 33991,
        sha256: '2'.repeat(64),
      }),
      event(4, 'artifact.stored', DESIGN_A, {
        kind: 'not-a-kind',
        size_bytes: 10,
        sha256: '3'.repeat(64),
      }),
    ]);
    const row = rows[0];
    expect(row).toBeDefined();
    if (!row) return;
    expect(buildArtifactsOf(row)).toEqual([
      { kind: 'script', digest: '1'.repeat(64), sizeBytes: 647 },
      { kind: 'step', digest: '2'.repeat(64), sizeBytes: 33991 },
    ]);
  });

  it('does not invent a native artifact download for an unknown kind', () => {
    const withNative = artifactDigestsForDesign(DESIGN.artifacts);
    expect(withNative.map((item) => item.kind)).toEqual(['script', 'step', 'fcstd']);
    const unknown = artifactDigestsForDesign({
      ...DESIGN.artifacts,
      native_kind: 'brep',
    });
    expect(unknown.map((item) => item.kind)).toEqual(['script', 'step']);
  });

  it('names the missing evidence for an unknown status', () => {
    const rows = deriveBuildRows([event(1, 'artifact.stored', DESIGN_A, { kind: 'step' })]);
    const row = rows[0];
    expect(row).toBeDefined();
    if (!row) return;
    expect(row.status).toBe('unknown');
    expect(buildStatusEvidence(row)).toMatch(/do not settle a status/);
  });
});

describe('CSV matches the visible journal-only row', () => {
  it('uses the design.intent label and build provider when no DesignResult is stored', () => {
    const rows = deriveBuildRows([
      event(1, 'design.intent', DESIGN_B, {
        label: 'Journal-only bracket',
        provider: 'freecad',
      }),
      event(2, 'provider.build.requested', DESIGN_B, {
        provider: 'freecad',
        provider_version: '1.1.4',
      }),
      event(3, 'design.measured', DESIGN_B, { volume_mm3: 10 }),
    ]);
    const row = rows.find((entry) => entry.designId === DESIGN_B);
    expect(row).toBeDefined();
    if (!row) return;
    expect(row.label).toBeNull();
    expect(buildLabelOf(row)).toBe('Journal-only bracket');
    const csv = buildRowsToCsv([row]);
    expect(csv).toContain('Journal-only bracket');
    expect(csv).toContain('freecad');
    expect(csv).toContain('1.1.4');
    expect(`${buildLabelOf(row)}`).not.toBe('—');
  });
});
