import { beforeEach, describe, expect, it } from 'vitest';

import {
  groupConversations,
  newConversationRecord,
  searchConversations,
  transcriptMarkdown,
  useConversations,
} from './conversations';
import type { ConversationRecord } from './conversations';
import { usePreferences } from './preferences';
import { newId } from '../lib/ids';

const NOW = new Date(2026, 10, 3, 14, 32);

function conversation(overrides: Partial<ConversationRecord> = {}): ConversationRecord {
  const base = newConversationRecord();
  return {
    ...base,
    title: 'L-bracket',
    updatedAt: new Date(2026, 10, 3, 12, 0).toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  usePreferences.setState({ localHistory: false });
  useConversations.setState({
    items: [],
    activeId: null,
    loaded: true,
    loading: false,
    storageError: null,
  });
});

describe('the conversation store', () => {
  it('creates an empty conversation and focuses it', () => {
    const created = useConversations.getState().create();
    const state = useConversations.getState();
    expect(state.items).toHaveLength(1);
    expect(state.activeId).toBe(created.id);
    expect(created.title).toBe('');
    expect(created.messages).toEqual([]);
    expect(created.panelOpen).toBe(false);
  });

  it('refuses an empty rename and caps a long one at 120 characters', () => {
    const created = useConversations.getState().create();
    expect(useConversations.getState().rename(created.id, '   ')).toBe(false);
    expect(useConversations.getState().rename(created.id, 'x'.repeat(200))).toBe(true);
    expect(useConversations.getState().items[0]?.title).toHaveLength(120);
  });

  it('seeds the title from the first user message only', () => {
    const created = useConversations.getState().create();
    useConversations.getState().addMessage(created.id, {
      role: 'assistant',
      text: 'hello',
      provider: 'local',
    });
    expect(useConversations.getState().items[0]?.title).toBe('');
    useConversations
      .getState()
      .addMessage(created.id, { role: 'user', text: 'size an L-bracket for 200 N downward load' });
    const title = useConversations.getState().items[0]?.title ?? '';
    expect(title.length).toBeLessThanOrEqual(60);
    expect(title.startsWith('size an L-bracket')).toBe(true);
  });

  it('records the provider of the last turn and the design lineage', () => {
    const created = useConversations.getState().create();
    useConversations.getState().addMessage(created.id, {
      role: 'assistant',
      text: 'built',
      provider: 'freecad',
      model: 'freecad',
    });
    expect(useConversations.getState().items[0]?.provider).toBe('freecad');
    const design = {
      design_id: 'a'.repeat(64),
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
      checks: [
        { id: 'c', label: 'c', expected: 1, measured: 1, tolerance: 0, unit: 'mm', passed: true, status: 'passed' as const },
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
        bounds: { min: [0, 0, 0] as [number, number, number], max: [0, 0, 0] as [number, number, number] },
        solids: 0,
        warnings: [],
      },
      artifacts: {
        script_sha256: 'b'.repeat(64),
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
      component_count: 1,
      fused: false,
    };
    useConversations.getState().appendDesign(created.id, design);
    const stored = useConversations.getState().items[0];
    expect(stored?.designIds).toEqual([design.design_id]);
    expect(stored?.panelOpen).toBe(true);
    expect(stored?.latestDesign?.verified).toBe(true);
  });

  it('deletes a conversation locally and selects the next one', () => {
    useConversations.getState().create();
    const second = useConversations.getState().create();
    useConversations.getState().remove(second.id);
    expect(useConversations.getState().items).toHaveLength(1);
    expect(useConversations.getState().activeId).not.toBe(second.id);
  });
});

describe('grouping', () => {
  it('puts pinned first and groups the rest by local day', () => {
    const today = conversation({ id: newId(), title: 'today' });
    const yesterday = conversation({
      id: newId(),
      title: 'yesterday',
      updatedAt: new Date(2026, 10, 2, 18, 0).toISOString(),
    });
    const pinned = conversation({ id: newId(), title: 'pinned', pinned: true });
    const groups = groupConversations([today, yesterday, pinned], NOW);
    expect(groups.map((group) => group.key)).toEqual(['pinned', 'today', 'yesterday']);
    expect(groups[0]?.items[0]?.title).toBe('pinned');
    expect(groups[1]?.items[0]?.title).toBe('today');
  });
});

describe('search', () => {
  it('matches title, last message and design label case-insensitively', () => {
    const item = conversation({
      title: 'Housing envelope',
      latestDesign: { id: 'a'.repeat(64), label: 'L-bracket 03', verified: true, failedChecks: 0 },
    });
    item.messages = [
      {
        id: newId(),
        role: 'user',
        text: 'size a stepped shaft',
        createdAt: item.createdAt,
        provider: null,
        model: null,
        usage: null,
        designId: null,
        elapsedMs: null,
        cancelled: false,
      },
    ];
    expect(searchConversations([item], 'HOUSING')).toHaveLength(1);
    expect(searchConversations([item], 'stepped')).toHaveLength(1);
    expect(searchConversations([item], 'bracket')).toHaveLength(1);
    expect(searchConversations([item], 'motor')).toHaveLength(0);
    expect(searchConversations([item], '  ')).toHaveLength(1);
  });
});

describe('transcript', () => {
  it('writes the real conversation as Markdown', () => {
    const item = conversation({
      title: 'Bracket',
      messages: [
        {
          id: newId(),
          role: 'user',
          text: 'size a bracket',
          createdAt: '2026-11-03T14:32:00Z',
          provider: null,
          model: null,
          usage: null,
          designId: null,
          elapsedMs: null,
          cancelled: false,
        },
        {
          id: newId(),
          role: 'assistant',
          text: 'Here it is.',
          createdAt: '2026-11-03T14:32:01Z',
          provider: 'local',
          model: null,
          usage: { input_tokens: 12, output_tokens: 3 },
          designId: null,
          elapsedMs: 1200,
          cancelled: false,
        },
      ],
    });
    const markdown = transcriptMarkdown(item);
    expect(markdown).toContain('# Bracket');
    expect(markdown).toContain('## You');
    expect(markdown).toContain('## Dawn CAD · ');
    expect(markdown).toContain('local · 12 in · 3 out');
    expect(markdown).toContain('Here it is.');
  });
});
