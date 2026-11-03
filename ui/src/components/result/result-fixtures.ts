/**
 * Shared fixtures for the result-panel tests. Not imported by the product.
 * The geometry is a plain box; no production value is copied into the UI.
 */

import type {
  DesignResult,
  DrawingPolyline,
  DrawingResponse,
  JournalEvent,
  SectionResponse,
} from '../../api/types';

export const DESIGN_ID = 'a'.repeat(64);
export const DESIGN_ID_TWO = 'b'.repeat(64);
export const DESIGN_ID_THREE = 'c'.repeat(64);

const BOX_POSITIONS = [
  0, 0, 0, 60, 0, 0, 60, 45, 0, 0, 45, 0, 0, 0, 40, 60, 0, 40, 60, 45, 40, 0, 45, 40,
];

const BOX_INDICES = [
  0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3,
  0, 4, 3, 4, 7,
];

export const BOUNDS = {
  min: [0, 0, 0] as [number, number, number],
  max: [60, 45, 40] as [number, number, number],
};

export function makeDesign(overrides: Partial<DesignResult> = {}): DesignResult {
  return {
    design_id: DESIGN_ID,
    label: 'L-bracket 03',
    provider: 'freecad',
    provider_version: '1.1.4',
    measured_by: 'FreeCAD',
    script: {},
    measured: {
      volume_mm3: 84_120,
      surface_area_mm2: 18_450,
      centroid_mm: [30, 22.5, 20],
      bounds: BOUNDS,
      size_mm: [60, 45, 40],
      valid: true,
      solid_count: 1,
      mass_g: 227.1,
    },
    checks: [
      {
        id: 'volume',
        label: 'Volume',
        expected: [83_000, 85_000],
        measured: 84_120,
        tolerance: 10,
        unit: 'mm3',
        passed: true,
        status: 'passed',
      },
    ],
    verified: true,
    view: {
      positions: BOX_POSITIONS,
      normals: [],
      indices: BOX_INDICES,
      vertex_count: 8,
      triangle_count: 12,
      deflection_mm: 0.1,
      engine: 'ocp',
      bounds: BOUNDS,
      solids: 1,
      warnings: [],
    },
    artifacts: {
      script_sha256: 'd'.repeat(64),
      step_sha256: 'e'.repeat(64),
      native_sha256: null,
      native_kind: null,
    },
    journal_head: 'f'.repeat(64),
    material: 'Al 6061-T6',
    tolerances: ['H11 clearance', '±0.10 mm'],
    declared_envelope: null,
    cached: false,
    warnings: [],
    component_count: 1,
    fused: false,
    ...overrides,
  };
}

function rectangle(
  points: [number, number][],
  closed = true,
): DrawingPolyline {
  return { points, closed, point_count: points.length };
}

export function makeDrawing(): DrawingResponse {
  return {
    design_id: DESIGN_ID,
    views: [
      {
        name: 'front',
        visible: [
          rectangle([
            [0, 0],
            [60, 0],
            [60, 40],
            [0, 40],
          ]),
        ],
        hidden: [
          rectangle(
            [
              [15, 0],
              [15, 40],
            ],
            false,
          ),
        ],
        truncated: false,
        point_count: 6,
        polyline_count: 2,
      },
      {
        name: 'top',
        visible: [
          rectangle([
            [0, 0],
            [60, 0],
            [60, 45],
            [0, 45],
          ]),
        ],
        hidden: [],
        truncated: false,
        point_count: 4,
        polyline_count: 1,
      },
      {
        name: 'right',
        visible: [
          rectangle([
            [0, 0],
            [45, 0],
            [45, 40],
            [0, 40],
          ]),
        ],
        hidden: [],
        truncated: true,
        point_count: 4,
        polyline_count: 1,
      },
      {
        name: 'iso',
        visible: [
          rectangle([
            [0, 0],
            [60, 0],
            [75, 25],
            [15, 40],
            [0, 40],
          ]),
        ],
        hidden: [],
        truncated: false,
        point_count: 5,
        polyline_count: 1,
      },
    ],
    chord_tolerance_mm: 0.05,
    max_points: 20_000,
    point_count: 19,
  };
}

export function makeSection(): SectionResponse {
  return {
    design_id: DESIGN_ID,
    plane: 'XZ',
    offset_mm: 22.5,
    loops: [
      {
        points: [
          [0, 0],
          [40, 0],
          [40, 30],
          [0, 30],
        ],
        area_mm2: 1200,
        area_exact: true,
        outer: true,
        bounds: {
          min_u: 0,
          min_v: 0,
          max_u: 40,
          max_v: 30,
          width: 40,
          height: 30,
          center_u: 20,
          center_v: 15,
        },
        centroid: [20, 15],
        point_count: 4,
      },
      {
        points: [
          [15, 10],
          [25, 10],
          [25, 20],
          [15, 20],
        ],
        area_mm2: 100,
        area_exact: true,
        outer: false,
        bounds: {
          min_u: 15,
          min_v: 10,
          max_u: 25,
          max_v: 20,
          width: 10,
          height: 10,
          center_u: 20,
          center_v: 15,
        },
        centroid: [20, 15],
        point_count: 4,
      },
    ],
    area_mm2: 1100,
    area_exact: true,
    chord_tolerance_mm: 0.01,
    truncated: false,
    outer_loop_count: 1,
    inner_loop_count: 1,
    point_count: 8,
  };
}

export function makeEvent(
  sequence: number,
  eventType: string,
  designId: string | null,
  payload: Record<string, unknown> = {},
  occurredAt = '2026-11-03T14:32:00Z',
): JournalEvent {
  return {
    sequence,
    event_type: eventType,
    aggregate_id: 'studio',
    payload: designId ? { design_id: designId, ...payload } : payload,
    digest: 'a'.repeat(64),
    occurred_at: occurredAt,
    previous_event_digest: 'b'.repeat(64),
    event_digest: 'c'.repeat(64),
  };
}
