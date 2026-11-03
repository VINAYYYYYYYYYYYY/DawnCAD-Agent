import { describe, expect, it } from 'vitest';

import type { DesignResult, JournalEvent } from '../api/types';
import { ApiError } from '../api/errors';
import {
  expectedArtifactDigest,
  expectedExportDigest,
  verifyBytesDigest,
} from './artifact-integrity';
import { sha256Hex } from './sha256';

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function event(
  sequence: number,
  eventType: string,
  payload: Record<string, unknown> | null,
): JournalEvent {
  return {
    sequence,
    event_type: eventType,
    aggregate_id: 'x',
    payload,
    digest: 'd'.repeat(64),
    occurred_at: '2026-11-03T12:00:00Z',
    previous_event_digest: 'p'.repeat(64),
    event_digest: 'e'.repeat(64),
  };
}

function design(overrides: Partial<DesignResult> = {}): DesignResult {
  return {
    design_id: 'a'.repeat(64),
    label: 'Bracket',
    provider: 'FreeCAD',
    provider_version: '1.1.4',
    measured_by: 'FreeCAD',
    script: {},
    measured: {
      volume_mm3: 1,
      surface_area_mm2: null,
      centroid_mm: null,
      bounds: null,
      size_mm: null,
      valid: true,
      solid_count: 1,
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
      deflection_mm: 0.1,
      engine: 'opencascade',
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
      solids: 1,
      warnings: [],
    },
    artifacts: {
      script_sha256: '1'.repeat(64),
      step_sha256: '2'.repeat(64),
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
    ...overrides,
  };
}

describe('expectedArtifactDigest', () => {
  it('uses the design fields for script, step and native artifacts', () => {
    const value = design({
      artifacts: {
        script_sha256: '1'.repeat(64),
        step_sha256: '2'.repeat(64),
        native_sha256: '3'.repeat(64),
        native_kind: 'fcstd',
      },
    });
    expect(expectedArtifactDigest(value, [], 'script')).toBe('1'.repeat(64));
    expect(expectedArtifactDigest(value, [], 'step')).toBe('2'.repeat(64));
    expect(expectedArtifactDigest(value, [], 'fcstd')).toBe('3'.repeat(64));
  });

  it('uses the journalled artifact.stored digest for a generated STL', () => {
    const events = [
      event(1, 'artifact.stored', { kind: 'stl', sha256: 'f'.repeat(64), design_id: 'a'.repeat(64) }),
    ];
    expect(expectedArtifactDigest(design(), events, 'stl')).toBe('f'.repeat(64));
  });

  it('does not use a view-only import aggregate as a design artifact', () => {
    const events = [event(1, 'artifact.stored', { kind: 'step', sha256: 'f'.repeat(64) })];
    expect(expectedArtifactDigest(null, events, 'step')).toBe('f'.repeat(64));
    expect(expectedExportDigest(null, 'step')).toBeNull();
  });
});

describe('verifyBytesDigest', () => {
  const bytesValue = bytes('provider bytes');

  it('accepts bytes that match both the header and the reported digest', () => {
    const digest = sha256Hex(bytesValue);
    const result = verifyBytesDigest({
      bytes: bytesValue,
      headerDigest: digest,
      expectedDigest: digest.toUpperCase(),
      label: 'STEP artifact',
    });
    expect(result.computed).toBe(digest);
  });

  it('refuses a header mismatch before saving', () => {
    expect(() =>
      verifyBytesDigest({
        bytes: bytesValue,
        headerDigest: '0'.repeat(64),
        expectedDigest: null,
        label: 'STEP artifact',
      }),
    ).toThrowError(ApiError);
    try {
      verifyBytesDigest({
        bytes: bytesValue,
        headerDigest: '0'.repeat(64),
        expectedDigest: null,
        label: 'STEP artifact',
      });
    } catch (error) {
      expect(error).toMatchObject({ code: 'digest_mismatch' });
      expect((error as ApiError).details.join(' ')).toContain(sha256Hex(bytesValue));
    }
  });

  it('refuses a journalled design mismatch even when the header matches the bytes', () => {
    const digest = sha256Hex(bytesValue);
    expect(() =>
      verifyBytesDigest({
        bytes: bytesValue,
        headerDigest: digest,
        expectedDigest: '9'.repeat(64),
        label: 'script artifact',
      }),
    ).toThrow(/design or journal/);
  });
});
