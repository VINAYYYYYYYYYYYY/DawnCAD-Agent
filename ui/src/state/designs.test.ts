import { beforeEach, describe, expect, it } from 'vitest';

import { DESIGN_CACHE_LIMIT, conversationDesignIds, isDesignMissing, useDesigns } from './designs';
import type { DesignResult } from '../api/types';

function design(suffix: string): DesignResult {
  return {
    design_id: suffix.repeat(64).slice(0, 64).replace(/[^0-9a-f]/g, 'a'),
    label: `Part ${suffix}`,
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
  };
}

beforeEach(() => {
  useDesigns.setState({ byId: {}, lru: [], index: {}, gone: {}, sessionDesignCount: 0 });
});

describe('the design store', () => {
  it('keeps the index and the lineage per conversation', () => {
    const first = design('1');
    const second = design('2');
    useDesigns.getState().put(first, 'conversation-1');
    useDesigns.getState().put(second, 'conversation-1');
    expect(conversationDesignIds(useDesigns.getState(), 'conversation-1')).toEqual([
      first.design_id,
      second.design_id,
    ]);
    expect(useDesigns.getState().sessionDesignCount).toBe(2);
  });

  it('never repeats a design id in the lineage', () => {
    const first = design('3');
    useDesigns.getState().put(first, 'conversation-1');
    useDesigns.getState().put(first, 'conversation-1');
    expect(conversationDesignIds(useDesigns.getState(), 'conversation-1')).toEqual([
      first.design_id,
    ]);
    expect(useDesigns.getState().sessionDesignCount).toBe(1);
  });

  it('evicts the least recently used design above 32', () => {
    const ids: string[] = [];
    for (let index = 0; index < DESIGN_CACHE_LIMIT + 1; index += 1) {
      const hex = index.toString(16).padStart(2, '0');
      const value = design(hex);
      ids.push(value.design_id);
      useDesigns.getState().put(value, 'conversation-1');
    }
    const state = useDesigns.getState();
    expect(state.lru).toHaveLength(DESIGN_CACHE_LIMIT);
    expect(state.byId[ids[0] ?? '']).toBeUndefined();
    expect(state.byId[ids[DESIGN_CACHE_LIMIT] ?? '']).toBeDefined();
    expect(state.index['conversation-1']).toHaveLength(DESIGN_CACHE_LIMIT + 1);
  });

  it('touches a design to keep it in the cache', () => {
    const first = design('4');
    useDesigns.getState().put(first, 'c');
    useDesigns.getState().touch(first.design_id);
    expect(useDesigns.getState().lru.at(-1)).toBe(first.design_id);
  });

  it('marks a design gone and reports it as missing', () => {
    const first = design('5');
    useDesigns.getState().put(first, 'c');
    useDesigns.getState().markGone(first.design_id);
    expect(isDesignMissing(useDesigns.getState(), first.design_id)).toBe(true);
  });
});
