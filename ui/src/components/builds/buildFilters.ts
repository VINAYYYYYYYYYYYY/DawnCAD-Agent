/**
 * Pure Builds derivations. Everything here reads the journal rows and the
 * client design store; no value is invented and a missing value stays `—`.
 */

import type { JournalEvent } from '../../api/types';
import { EM_DASH, formatCount, formatDuration, formatTimestamp } from '../../lib/format';
import { isArtifactKind, isDesignId } from '../../lib/ids';
import type { ArtifactKind } from '../../lib/ids';
import { parseIso } from '../../lib/time';
import type { BuildRow, BuildStatus } from '../../state/journal';
import { BUILD_STATUS_LABELS } from '../../state/journal';

export const BUILD_STATUS_ORDER: readonly BuildStatus[] = [
  'building',
  'verified',
  'checks_failed',
  'unverified',
  'rejected',
  'build_failed',
  'cancelled',
  'unknown',
];

export type BuildDateRange = 'all' | 'today' | '7d' | '30d';

export interface BuildFilterState {
  query: string;
  statuses: readonly BuildStatus[];
  providers: readonly string[];
  range: BuildDateRange;
}

export const EMPTY_BUILD_FILTER: BuildFilterState = {
  query: '',
  statuses: [],
  providers: [],
  range: 'all',
};

export interface BuildStatusCounts {
  total: number;
  byStatus: Record<BuildStatus, number>;
}

export interface BuildKpis extends BuildStatusCounts {
  verified: number;
  checksFailed: number;
  buildFailed: number;
  failed: number;
  running: number;
  meanDurationMs: number | null;
  /** How many rows actually reported both a start and a terminal event. */
  durationSamples: number;
}

function payloadText(payload: Record<string, unknown> | null, key: string): string | null {
  if (!payload) return null;
  const value = payload[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** The design id of an event, only when the backend reported a valid id. */
export function buildDesignIdOf(event: JournalEvent): string | null {
  const fromPayload = payloadText(event.payload, 'design_id');
  if (fromPayload && isDesignId(fromPayload)) return fromPayload;
  return isDesignId(event.aggregate_id) ? event.aggregate_id : null;
}

/**
 * The CAD provider for a row. The design store carries the authoritative value;
 * the journal fallbacks use only fields the backend writes (`chat.turn`
 * `cad_provider`, `design.intent`/build events `provider`).
 */
export function buildProviderOf(row: BuildRow): string | null {
  if (row.provider) return row.provider;
  for (const event of row.events) {
    if (event.event_type === 'chat.turn') {
      const value = payloadText(event.payload, 'cad_provider');
      if (value) return value;
    }
  }
  for (const event of row.events) {
    if (
      event.event_type === 'design.intent' ||
      event.event_type === 'provider.build.requested' ||
      event.event_type === 'provider.build.completed' ||
      event.event_type === 'provider.build.failed'
    ) {
      const value = payloadText(event.payload, 'provider');
      if (value) return value;
    }
  }
  return null;
}

/** The provider version when a completed build or the design store reported it. */
export function buildProviderVersionOf(row: BuildRow): string | null {
  if (row.providerVersion) return row.providerVersion;
  for (const event of row.events) {
    if (
      event.event_type === 'provider.build.completed' ||
      event.event_type === 'provider.build.requested'
    ) {
      const value = payloadText(event.payload, 'provider_version');
      if (value) return value;
    }
  }
  return null;
}

export function buildProviderLine(row: BuildRow): string {
  const provider = buildProviderOf(row);
  if (!provider) return EM_DASH;
  const version = buildProviderVersionOf(row);
  return version ? `${provider} ${version}` : provider;
}

/** The design label: the client store first, then the journalled design intent. */
export function buildLabelOf(row: BuildRow): string | null {
  if (row.label) return row.label;
  for (const event of row.events) {
    if (event.event_type !== 'design.intent') continue;
    const label = payloadText(event.payload, 'label');
    if (label) return label;
  }
  return null;
}

/** `5/5`, `2 failed of 7`, or `—` when the journal/design did not report it. */
export function buildChecksText(row: BuildRow): string {
  if (row.checksTotal === null) return EM_DASH;
  if (row.failedChecks !== null && row.failedChecks > 0) {
    return `${formatCount(row.failedChecks)} failed of ${formatCount(row.checksTotal)}`;
  }
  if (row.checksPassed === null) return EM_DASH;
  return `${formatCount(row.checksPassed)}/${formatCount(row.checksTotal)}`;
}

/** Milliseconds from the first to the terminal event, or null while building. */
export function buildDurationMs(row: BuildRow): number | null {
  if (!row.startedAt || !row.endedAt) return null;
  const started = parseIso(row.startedAt);
  const ended = parseIso(row.endedAt);
  if (!started || !ended) return null;
  return Math.max(0, ended.getTime() - started.getTime());
}

export function buildDurationText(row: BuildRow): string {
  return formatDuration(buildDurationMs(row));
}

/** `HH:MM:SS` in local time, for the timeline. */
export function formatBuildEventTime(iso: string | null | undefined): string {
  const date = parseIso(iso);
  if (!date) return EM_DASH;
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
}

export function countBuildStatuses(rows: readonly BuildRow[]): BuildStatusCounts {
  const byStatus = Object.fromEntries(
    BUILD_STATUS_ORDER.map((status) => [status, 0]),
  ) as Record<BuildStatus, number>;
  for (const row of rows) byStatus[row.status] += 1;
  return { total: rows.length, byStatus };
}

/** KPI values derived only from the visible (source) rows. */
export function deriveBuildKpis(rows: readonly BuildRow[]): BuildKpis {
  const counts = countBuildStatuses(rows);
  const durations: number[] = [];
  for (const row of rows) {
    const duration = buildDurationMs(row);
    if (duration !== null) durations.push(duration);
  }
  const meanDurationMs =
    durations.length > 0
      ? durations.reduce((sum, value) => sum + value, 0) / durations.length
      : null;
  const checksFailed = counts.byStatus.checks_failed;
  const buildFailed = counts.byStatus.build_failed;
  return {
    ...counts,
    verified: counts.byStatus.verified,
    checksFailed,
    buildFailed,
    failed: checksFailed + buildFailed,
    running: counts.byStatus.building,
    meanDurationMs,
    durationSamples: durations.length,
  };
}

export function isBuildFilterActive(filter: BuildFilterState): boolean {
  return (
    filter.query.trim().length > 0 ||
    filter.statuses.length > 0 ||
    filter.providers.length > 0 ||
    filter.range !== 'all'
  );
}

function rangeStart(range: BuildDateRange, now: number): number | null {
  if (range === 'all') return null;
  if (range === 'today') {
    const date = new Date(now);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  }
  if (range === '7d') return now - 7 * 86_400_000;
  return now - 30 * 86_400_000;
}

/** Compose all Builds filters. An empty set means “all”. */
export function filterBuildRows(
  rows: readonly BuildRow[],
  filter: BuildFilterState,
  now: number = Date.now(),
): BuildRow[] {
  const query = filter.query.trim().toLowerCase();
  const statuses = new Set(filter.statuses);
  const providers = new Set(filter.providers);
  const start = rangeStart(filter.range, now);
  return rows.filter((row) => {
    if (statuses.size > 0 && !statuses.has(row.status)) return false;
    if (providers.size > 0) {
      const provider = buildProviderOf(row);
      if (!provider || !providers.has(provider)) return false;
    }
    if (start !== null) {
      const started = parseIso(row.startedAt);
      if (!started || started.getTime() < start) return false;
    }
    if (query.length > 0) {
      const haystack = `${buildLabelOf(row) ?? ''} ${row.designId}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

export interface ProviderOption {
  value: string;
  label: string;
  count: number;
}

/** Only the providers actually seen in the rows, with their row counts. */
export function seenBuildProviders(rows: readonly BuildRow[]): ProviderOption[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const provider = buildProviderOf(row);
    if (!provider) continue;
    counts.set(provider, (counts.get(provider) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([value, count]) => ({ value, label: value, count }));
}

export function buildStatusOptions(rows: readonly BuildRow[]): ProviderOption[] {
  const counts = countBuildStatuses(rows);
  return BUILD_STATUS_ORDER.map((status) => ({
    value: status,
    label: BUILD_STATUS_LABELS[status],
    count: counts.byStatus[status],
  }));
}

function terminalEvent(row: BuildRow): JournalEvent | null {
  const terminalTypes = new Set([
    'design.checked',
    'design.rejected',
    'provider.build.failed',
    'design.cancelled',
  ]);
  const events = [...row.events].reverse();
  return events.find((event) => terminalTypes.has(event.event_type)) ?? null;
}

/** The evidence behind a status, shown as the badge tooltip. */
export function buildStatusEvidence(row: BuildRow): string {
  const terminal = terminalEvent(row);
  const where = terminal ? ` at event ${formatCount(terminal.sequence)}` : '';
  const reason = payloadText(terminal?.payload ?? null, 'reason');
  const code = payloadText(terminal?.payload ?? null, 'code');
  switch (row.status) {
    case 'building':
      return 'design.intent or provider.build.requested has been journalled; no terminal event has arrived yet.';
    case 'verified':
      return `design.checked${where} reported verified: true.`;
    case 'checks_failed':
      return `design.checked${where} reported ${
        row.failedChecks === null ? 'at least one' : formatCount(row.failedChecks)
      } failed check${row.failedChecks === 1 ? '' : 's'}.`;
    case 'unverified':
      return `design.checked${where} reported verified: false and no failed checks.`;
    case 'rejected':
      return `design.rejected${where}${reason ? `: ${reason}` : ' (no reason reported)'}.`;
    case 'build_failed':
      return `provider.build.failed${where}${code ? `: ${code}` : ''}${
        reason ? ` · ${reason}` : ''
      }.`;
    case 'cancelled':
      return `design.cancelled${where}${reason ? `: ${reason}` : ' (no reason reported)'}.`;
    case 'unknown':
      return 'The loaded journal events do not settle a status; no recognised start or terminal event was found.';
    default:
      return 'No status evidence is available.';
  }
}

function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? EM_DASH : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * The Builds CSV. Columns match the frozen App exporter; every missing value is
 * the em dash and the visible (filtered) rows are what the caller supplies.
 */
export function buildRowsToCsv(rows: readonly BuildRow[]): string {
  const header = [
    'time',
    'design',
    'design_id',
    'status',
    'provider',
    'provider_version',
    'checks_passed',
    'checks_total',
    'duration',
  ];
  const lines = rows.map((row) => {
    const provider = buildProviderOf(row);
    const version = buildProviderVersionOf(row);
    return [
      formatTimestamp(row.startedAt),
      buildLabelOf(row),
      row.designId,
      row.status,
      provider,
      version,
      row.checksPassed,
      row.checksTotal,
      buildDurationText(row),
    ]
      .map(csvCell)
      .join(',');
  });
  return [header.join(','), ...lines].join('\n');
}

/**
 * Artifacts reported by the journal. `artifact.stored` is authoritative for
 * the kind, digest and byte size, so no size has to be guessed or downloaded
 * just to render the drawer.
 */
export interface ReportedArtifact {
  kind: ArtifactKind;
  digest: string;
  sizeBytes: number | null;
}

export function buildArtifactsOf(row: BuildRow): ReportedArtifact[] {
  const byKind = new Map<ArtifactKind, ReportedArtifact>();
  for (const event of row.events) {
    if (event.event_type !== 'artifact.stored') continue;
    const kind = payloadText(event.payload, 'kind');
    if (!kind || !isArtifactKind(kind)) continue;
    const digest = payloadText(event.payload, 'sha256');
    if (!digest) continue;
    const size =
      typeof event.payload?.['size_bytes'] === 'number'
        ? event.payload['size_bytes']
        : typeof event.payload?.['bytes'] === 'number'
          ? event.payload['bytes']
          : null;
    byKind.set(kind, { kind, digest, sizeBytes: size });
  }
  return [...byKind.values()];
}

/**
 * The artifact rows a design actually reports. The native kind is normalised
 * only against the API's own artifact vocabulary; an unknown kind is not
 * guessed into `fcstd` (the backend would reject the route).
 */
export function artifactDigestsForDesign(artifacts: {
  script_sha256: string;
  step_sha256: string | null;
  native_sha256: string | null;
  native_kind: string | null;
}): { kind: ArtifactKind; digest: string }[] {
  const rows: { kind: ArtifactKind; digest: string }[] = [
    { kind: 'script', digest: artifacts.script_sha256 },
  ];
  if (artifacts.step_sha256) rows.push({ kind: 'step', digest: artifacts.step_sha256 });
  const nativeKind = artifacts.native_kind?.toLowerCase();
  if (artifacts.native_sha256 && isArtifactKind(nativeKind ?? '')) {
    rows.push({ kind: nativeKind as ArtifactKind, digest: artifacts.native_sha256 });
  }
  return rows;
}
