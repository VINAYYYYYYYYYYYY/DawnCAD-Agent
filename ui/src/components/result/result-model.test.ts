import { describe, expect, it } from 'vitest';

import {
  DESIGN_ID,
  DESIGN_ID_THREE,
  DESIGN_ID_TWO,
  makeDesign,
  makeEvent,
} from './result-fixtures';
import {
  buildArtifactRows,
  buildDesignSwitcherEntries,
  buildRevisionEntries,
  collectJournalFacts,
  entryName,
} from './result-model';

const events = [
  makeEvent(1, 'design.intent', DESIGN_ID, { label: 'L-bracket 03', provider: 'freecad' }),
  makeEvent(2, 'provider.build.completed', DESIGN_ID, {
    provider: 'freecad',
    provider_version: '1.1.4',
    measured_by: 'FreeCAD',
  }),
  makeEvent(3, 'design.checked', DESIGN_ID, { verified: true }),
  makeEvent(4, 'artifact.stored', DESIGN_ID, {
    kind: 'step',
    sha256: 'e'.repeat(64),
    size_bytes: 14_820,
  }),
  makeEvent(5, 'chat.turn', DESIGN_ID, {
    provider: 'claude_code',
    model: 'sonnet',
  }),
  makeEvent(6, 'chat.turn', DESIGN_ID_TWO, {
    provider: 'local',
    model: null,
    base_design_id: DESIGN_ID,
  }),
  makeEvent(7, 'export.completed', DESIGN_ID_TWO, {
    format: 'stl',
    sha256: 'f'.repeat(64),
    size_bytes: 2_048,
  }),
];

describe('journal facts', () => {
  it('mines only events that name the design', () => {
    const facts = collectJournalFacts(events);
    const first = facts.byDesign[DESIGN_ID];
    expect(first?.label).toBe('L-bracket 03');
    expect(first?.providerVersion).toBe('1.1.4');
    expect(first?.verified).toBe(true);
    expect(first?.lastSequence).toBe(5);
    expect(first?.turn?.provider).toBe('claude_code');
    expect(facts.artifacts[DESIGN_ID]?.['step']?.sizeBytes).toBe(14_820);
    expect(facts.artifacts[DESIGN_ID_TWO]?.['stl']?.digest).toBe('f'.repeat(64));
    expect(facts.byDesign['not-a-design']).toBeUndefined();
  });

  it('builds newest-first switcher entries with honest missing markers', () => {
    const design = makeDesign();
    const facts = collectJournalFacts(events);
    const entries = buildDesignSwitcherEntries(
      [DESIGN_ID, DESIGN_ID_TWO, DESIGN_ID_THREE],
      { [DESIGN_ID]: design },
      facts,
      null,
    );
    expect(entries.map((entry) => entry.designId)).toEqual([
      DESIGN_ID_THREE,
      DESIGN_ID_TWO,
      DESIGN_ID,
    ]);
    expect(entries[2]?.label).toBe('L-bracket 03');
    expect(entries[2]?.missing).toBe(false);
    expect(entries[1]?.missing).toBe(true);
    expect(entries[1]?.label).toBeNull();
  });

  it('marks Base only from the active design turn journal record', () => {
    const design = makeDesign();
    const second = makeDesign({ design_id: DESIGN_ID_TWO, label: 'L-bracket 04' });
    const facts = collectJournalFacts(events);
    const revisions = buildRevisionEntries(
      [DESIGN_ID, DESIGN_ID_TWO],
      DESIGN_ID_TWO,
      { [DESIGN_ID]: design, [DESIGN_ID_TWO]: second },
      facts,
      null,
    );
    expect(revisions.map((entry) => entry.designId)).toEqual([DESIGN_ID, DESIGN_ID_TWO]);
    expect(revisions[0]?.base).toBe(true);
    expect(revisions[1]?.current).toBe(true);
    expect(revisions[1]?.base).toBe(false);
  });

  it('never invents a parent when the journal has no chat.turn record', () => {
    const facts = collectJournalFacts([
      makeEvent(1, 'design.measured', DESIGN_ID, {}),
      makeEvent(2, 'design.measured', DESIGN_ID_TWO, {}),
    ]);
    const revisions = buildRevisionEntries(
      [DESIGN_ID, DESIGN_ID_TWO],
      DESIGN_ID_TWO,
      {},
      facts,
      null,
    );
    expect(revisions.every((entry) => !entry.base)).toBe(true);
  });
});

describe('artifact rows', () => {
  it('lists the declared script and STEP, plus a native kind when present', () => {
    const design = makeDesign();
    const rows = buildArtifactRows(design, {
      script: { digest: 'd'.repeat(64), sizeBytes: 120, filename: null, source: null },
      step: { digest: 'e'.repeat(64), sizeBytes: 14_820, filename: null, source: null },
    });
    expect(rows.map((row) => row.kind)).toEqual(['script', 'step']);
    expect(rows[1]?.sizeBytes).toBe(14_820);
    const native = makeDesign({
      artifacts: {
        script_sha256: 'd'.repeat(64),
        step_sha256: 'e'.repeat(64),
        native_sha256: 'a'.repeat(64),
        native_kind: 'fcstd',
      },
    });
    const nativeRows = buildArtifactRows(native, {
      fcstd: { digest: 'a'.repeat(64), sizeBytes: 9_000, filename: null, source: null },
    });
    expect(nativeRows.some((row) => row.kind === 'fcstd')).toBe(true);
  });

  it('shows an STL row only when an STL artifact was really stored', () => {
    const design = makeDesign();
    expect(buildArtifactRows(design, {}).some((row) => row.kind === 'stl')).toBe(false);
    const withStl = buildArtifactRows(design, {
      stl: { digest: '1'.repeat(64), sizeBytes: 2048, filename: null, source: null },
    });
    expect(withStl.some((row) => row.kind === 'stl')).toBe(true);
  });

  it('falls back to the short id rather than a sample part name', () => {
    expect(entryName({ label: null, designId: DESIGN_ID })).toBe('Design aaaaaaaa');
  });
});
