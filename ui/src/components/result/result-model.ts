/**
 * Pure derivations for the result panel.
 *
 * A design's label, provider, verification and revision parent are only taken
 * from the design payload or from journal events that name that design. The
 * backend's `DesignResult` has no `base_design_id`; the only parent this model
 * ever shows is the `chat.turn` event's `base_design_id` (SPEC §11 gap 11).
 */

import type { DesignResult, JournalEvent } from '../../api/types';
import { isArtifactKind, isDesignId, shortId } from '../../lib/ids';
import type { ArtifactKind } from '../../lib/ids';

export interface DesignTurnFacts {
  sequence: number;
  occurredAt: string | null;
  provider: string | null;
  model: string | null;
  baseDesignId: string | null;
}

export interface DesignFacts {
  label: string | null;
  provider: string | null;
  providerVersion: string | null;
  measuredBy: string | null;
  verified: boolean | null;
  turn: DesignTurnFacts | null;
  lastSequence: number | null;
  lastOccurredAt: string | null;
}

export interface ArtifactFacts {
  digest: string | null;
  sizeBytes: number | null;
  filename: string | null;
  source: string | null;
}

export interface JournalFacts {
  byDesign: Record<string, DesignFacts>;
  artifacts: Record<string, Record<string, ArtifactFacts>>;
}

export interface DesignSwitcherEntry {
  designId: string;
  label: string | null;
  verified: boolean | null;
  timeIso: string | null;
  missing: boolean;
  provider: string | null;
  providerVersion: string | null;
}

export interface RevisionEntry extends DesignSwitcherEntry {
  measuredBy: string | null;
  turn: DesignTurnFacts | null;
  lastSequence: number | null;
  current: boolean;
  base: boolean;
  artifacts: Record<string, ArtifactFacts>;
}

export interface ArtifactRow {
  kind: ArtifactKind;
  name: string;
  typeLabel: string;
  digest: string;
  sizeBytes: number | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textField(source: Record<string, unknown> | null, key: string): string | null {
  if (!source) return null;
  const value = source[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function booleanField(source: Record<string, unknown> | null, key: string): boolean | null {
  if (!source) return null;
  const value = source[key];
  return typeof value === 'boolean' ? value : null;
}

function integerField(source: Record<string, unknown> | null, key: string): number | null {
  if (!source) return null;
  const value = source[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

function eventDesignId(event: JournalEvent): string | null {
  const payload = asRecord(event.payload);
  const fromPayload = textField(payload, 'design_id');
  if (fromPayload && isDesignId(fromPayload)) return fromPayload;
  if (isDesignId(event.aggregate_id)) return event.aggregate_id;
  return null;
}

function emptyFacts(): DesignFacts {
  return {
    label: null,
    provider: null,
    providerVersion: null,
    measuredBy: null,
    verified: null,
    turn: null,
    lastSequence: null,
    lastOccurredAt: null,
  };
}

/**
 * One pass over the journal. Events without a design id are ignored; an
 * artifact's size and digest are only used when the event named that design.
 */
export function collectJournalFacts(events: readonly JournalEvent[]): JournalFacts {
  const byDesign: Record<string, DesignFacts> = {};
  const artifacts: Record<string, Record<string, ArtifactFacts>> = {};

  for (const event of events) {
    const designId = eventDesignId(event);
    if (!designId) continue;
    const payload = asRecord(event.payload);
    const facts = byDesign[designId] ?? emptyFacts();
    byDesign[designId] = facts;
    if (facts.lastSequence === null || event.sequence >= facts.lastSequence) {
      facts.lastSequence = event.sequence;
      facts.lastOccurredAt = event.occurred_at || null;
    }

    switch (event.event_type) {
      case 'design.intent': {
        facts.label = textField(payload, 'label') ?? facts.label;
        facts.provider = textField(payload, 'provider') ?? facts.provider;
        break;
      }
      case 'provider.build.completed': {
        facts.provider = textField(payload, 'provider') ?? facts.provider;
        facts.providerVersion = textField(payload, 'provider_version') ?? facts.providerVersion;
        facts.measuredBy = textField(payload, 'measured_by') ?? facts.measuredBy;
        break;
      }
      case 'design.checked': {
        facts.verified = booleanField(payload, 'verified') ?? facts.verified;
        break;
      }
      case 'chat.turn': {
        if (textField(payload, 'design_id') === designId) {
          facts.turn = {
            sequence: event.sequence,
            occurredAt: event.occurred_at || null,
            provider: textField(payload, 'provider'),
            model: textField(payload, 'model'),
            baseDesignId: textField(payload, 'base_design_id'),
          };
        }
        break;
      }
      case 'artifact.stored':
      case 'export.completed': {
        const kind =
          event.event_type === 'artifact.stored'
            ? textField(payload, 'kind')
            : textField(payload, 'format');
        if (!kind) break;
        const perDesign = artifacts[designId] ?? {};
        artifacts[designId] = perDesign;
        perDesign[kind] = {
          digest:
            textField(payload, 'sha256') ??
            perDesign[kind]?.digest ??
            null,
          sizeBytes:
            integerField(payload, 'size_bytes') ??
            perDesign[kind]?.sizeBytes ??
            null,
          filename:
            textField(payload, 'filename') ??
            perDesign[kind]?.filename ??
            null,
          source:
            textField(payload, 'source') ??
            perDesign[kind]?.source ??
            null,
        };
        break;
      }
      default:
        break;
    }
  }

  return { byDesign, artifacts };
}

function designFor(
  designId: string,
  designs: Readonly<Record<string, DesignResult>>,
  fallbackDesign: DesignResult | null,
): DesignResult | undefined {
  return designs[designId] ?? (fallbackDesign?.design_id === designId ? fallbackDesign : undefined);
}

function mergedIds(
  designIds: readonly string[],
  fallbackDesign: DesignResult | null,
): string[] {
  const ids = [...designIds];
  if (fallbackDesign && !ids.includes(fallbackDesign.design_id)) ids.push(fallbackDesign.design_id);
  return ids;
}

/** Newest first, exactly as the panel's design menu shows them. */
export function buildDesignSwitcherEntries(
  designIds: readonly string[],
  designs: Readonly<Record<string, DesignResult>>,
  facts: JournalFacts,
  fallbackDesign: DesignResult | null,
): DesignSwitcherEntry[] {
  const ids = mergedIds(designIds, fallbackDesign);
  const seen = new Set<string>();
  const entries: DesignSwitcherEntry[] = [];
  for (let index = ids.length - 1; index >= 0; index -= 1) {
    const designId = ids[index];
    if (!designId || seen.has(designId)) continue;
    seen.add(designId);
    const design = designFor(designId, designs, fallbackDesign);
    const designFacts = facts.byDesign[designId];
    entries.push({
      designId,
      label: design?.label ?? designFacts?.label ?? null,
      verified: design ? design.verified : (designFacts?.verified ?? null),
      timeIso: designFacts?.turn?.occurredAt ?? designFacts?.lastOccurredAt ?? null,
      missing: design === undefined,
      provider: design?.provider ?? designFacts?.provider ?? null,
      providerVersion: design?.provider_version ?? designFacts?.providerVersion ?? null,
    });
  }
  return entries;
}

/** Oldest first, with Current and Base taken from the journal, never guessed. */
export function buildRevisionEntries(
  designIds: readonly string[],
  activeDesignId: string | null,
  designs: Readonly<Record<string, DesignResult>>,
  facts: JournalFacts,
  fallbackDesign: DesignResult | null,
): RevisionEntry[] {
  const ids = mergedIds(designIds, fallbackDesign);
  const seen = new Set<string>();
  const activeBase =
    activeDesignId !== null
      ? (facts.byDesign[activeDesignId]?.turn?.baseDesignId ?? null)
      : null;
  const entries: RevisionEntry[] = [];
  for (const designId of ids) {
    if (seen.has(designId)) continue;
    seen.add(designId);
    const design = designFor(designId, designs, fallbackDesign);
    const designFacts = facts.byDesign[designId];
    entries.push({
      designId,
      label: design?.label ?? designFacts?.label ?? null,
      verified: design ? design.verified : (designFacts?.verified ?? null),
      timeIso: designFacts?.turn?.occurredAt ?? designFacts?.lastOccurredAt ?? null,
      missing: design === undefined,
      provider: design?.provider ?? designFacts?.provider ?? null,
      providerVersion: design?.provider_version ?? designFacts?.providerVersion ?? null,
      measuredBy: design?.measured_by ?? designFacts?.measuredBy ?? null,
      turn: designFacts?.turn ?? null,
      lastSequence: designFacts?.lastSequence ?? null,
      current: designId === activeDesignId,
      base: activeBase !== null && designId === activeBase,
      artifacts: facts.artifacts[designId] ?? {},
    });
  }
  return entries;
}

function nativeTypeLabel(kind: string): string {
  if (kind === 'fcstd') return 'FCStd';
  if (kind === 'stl') return 'STL';
  if (kind === 'step') return 'STEP';
  if (kind === 'script') return 'Script';
  return kind.toUpperCase();
}

/**
 * The Files rows: only artifacts the design declares, plus an STL row when a
 * real STL artifact was stored by an earlier export in this journal.
 */
export function buildArtifactRows(
  design: DesignResult,
  artifactFacts: Readonly<Record<string, ArtifactFacts>>,
): ArtifactRow[] {
  const rows: ArtifactRow[] = [
    {
      kind: 'script',
      name: 'script.json',
      typeLabel: 'Script',
      digest: design.artifacts.script_sha256,
      sizeBytes: artifactFacts['script']?.sizeBytes ?? null,
    },
  ];
  if (design.artifacts.step_sha256) {
    rows.push({
      kind: 'step',
      name: 'STEP',
      typeLabel: 'STEP',
      digest: design.artifacts.step_sha256,
      sizeBytes: artifactFacts['step']?.sizeBytes ?? null,
    });
  }
  const nativeKind = design.artifacts.native_kind;
  if (nativeKind && design.artifacts.native_sha256) {
    if (isArtifactKind(nativeKind) && nativeKind !== 'script' && nativeKind !== 'step') {
      rows.push({
        kind: nativeKind,
        name: nativeTypeLabel(nativeKind),
        typeLabel: nativeTypeLabel(nativeKind),
        digest: design.artifacts.native_sha256,
        sizeBytes: artifactFacts[nativeKind]?.sizeBytes ?? null,
      });
    }
  }
  const stl = artifactFacts['stl'];
  if (stl?.digest && !rows.some((row) => row.kind === 'stl')) {
    rows.push({
      kind: 'stl',
      name: 'STL',
      typeLabel: 'STL',
      digest: stl.digest,
      sizeBytes: stl.sizeBytes,
    });
  }
  return rows;
}

/** `Front 3f2a91bc` when a label is absent: never an invented part name. */
export function entryName(entry: { label: string | null; designId: string }): string {
  return entry.label ?? `Design ${shortId(entry.designId)}`;
}
