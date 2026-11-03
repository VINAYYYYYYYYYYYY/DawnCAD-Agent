/**
 * Artifact integrity before a download or export is saved.
 *
 * The backend already refuses to serve a stored object whose content digest
 * does not match the journal. The client repeats the check over the bytes it
 * actually received, so a proxy, a stale cache or a substituted response
 * cannot be saved while the UI claims the digest matched. A reported digest is
 * compared when the design or journal provides one; otherwise the response
 * header is still compared with the bytes.
 */

import { ApiError } from '../api/errors';
import type { DesignResult, JournalEvent } from '../api/types';
import type { ArtifactKind } from './ids';
import { sha256Hex } from './sha256';

function payloadRecord(event: JournalEvent): Record<string, unknown> | null {
  const payload = event.payload;
  return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : null;
}

function payloadText(event: JournalEvent, key: string): string | null {
  const payload = payloadRecord(event);
  const value = payload?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * The digest the design or journal reported for one artifact kind, or null
 * when the backend never reported one (a generated STL before its export).
 */
export function expectedArtifactDigest(
  design: DesignResult | null,
  events: readonly JournalEvent[],
  kind: ArtifactKind,
): string | null {
  if (design) {
    if (kind === 'script') return design.artifacts.script_sha256 || null;
    if (kind === 'step') return design.artifacts.step_sha256 || null;
    if (design.artifacts.native_kind === kind) return design.artifacts.native_sha256 || null;
  }
  let expected: string | null = null;
  for (const event of events) {
    if (event.event_type !== 'artifact.stored') continue;
    if (payloadText(event, 'kind') !== kind) continue;
    const designId = payloadText(event, 'design_id');
    if (design && designId && designId !== design.design_id) continue;
    const digest = payloadText(event, 'sha256');
    if (digest) expected = digest;
  }
  return expected;
}

/** The provider-authored STEP digest, or null for a generated STL. */
export function expectedExportDigest(
  design: DesignResult | null,
  format: 'step' | 'stl',
): string | null {
  if (format !== 'step' || !design) return null;
  return design.artifacts.step_sha256 || null;
}

function normalise(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(trimmed) ? trimmed : null;
}

export interface DigestVerification {
  computed: string;
  header: string | null;
  expected: string | null;
}

/**
 * Verify `bytes` against the response header and the reported digest.
 *
 * Throws a `digest_mismatch` ApiError before the caller saves anything when
 * either reported value disagrees with the bytes.
 */
export function verifyBytesDigest({
  bytes,
  headerDigest,
  expectedDigest,
  label,
}: {
  bytes: Uint8Array;
  headerDigest: string | null | undefined;
  expectedDigest: string | null | undefined;
  label: string;
}): DigestVerification {
  const computed = sha256Hex(bytes);
  const header = normalise(headerDigest);
  const expected = normalise(expectedDigest);
  if (header && header !== computed) {
    throw new ApiError({
      kind: 'http',
      code: 'digest_mismatch',
      message: `the ${label} bytes do not match the digest the backend reported`,
      details: [`reported ${header}`, `received ${computed}`],
    });
  }
  if (expected && expected !== computed) {
    throw new ApiError({
      kind: 'http',
      code: 'digest_mismatch',
      message: `the ${label} bytes do not match the digest the design or journal reported`,
      details: [`reported ${expected}`, `received ${computed}`],
    });
  }
  return { computed, header, expected };
}
