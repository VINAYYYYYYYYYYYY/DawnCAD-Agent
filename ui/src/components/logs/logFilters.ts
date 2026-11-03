/**
 * Pure Logs derivations and journal formatting. Only fields the backend writes
 * are rendered; an absent field is the em dash and never an invented value.
 */

import type { JournalEvent, JournalVerify } from '../../api/types';
import {
  EM_DASH,
  formatCount,
  formatNumber,
  formatUsage,
  pluralize,
} from '../../lib/format';
import { isDesignId, shortId } from '../../lib/ids';
import { parseIso } from '../../lib/time';

export const JOURNAL_EVENT_TYPES: readonly string[] = [
  'chat.turn',
  'provider.call',
  'settings.changed',
  'design.intent',
  'provider.build.requested',
  'provider.build.completed',
  'provider.build.failed',
  'design.rejected',
  'view.imported',
  'artifact.stored',
  'design.compiled',
  'design.measured',
  'design.checked',
  'design.cancelled',
  'export.completed',
];

export type LogRange = 'all' | '5m' | '1h' | '24h';
export type LogOrder = 'newest' | 'oldest';

export interface LogFilterState {
  query: string;
  types: readonly string[];
  range: LogRange;
  order: LogOrder;
}

export const EMPTY_LOG_FILTER: LogFilterState = {
  query: '',
  types: [],
  range: 'all',
  order: 'newest',
};

export function isLogFilterActive(filter: LogFilterState): boolean {
  return (
    filter.query.trim().length > 0 ||
    filter.types.length > 0 ||
    filter.range !== 'all' ||
    filter.order !== 'newest'
  );
}

function payloadText(payload: Record<string, unknown> | null, key: string): string | null {
  if (!payload) return null;
  const value = payload[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function payloadNumber(payload: Record<string, unknown> | null, key: string): number | null {
  if (!payload) return null;
  const value = payload[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function payloadObject(
  payload: Record<string, unknown> | null,
  key: string,
): Record<string, unknown> | null {
  if (!payload) return null;
  const value = payload[key];
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The design id an event names, or null.
 *
 * The aggregate id is deliberately not a design-id fallback for every event:
 * a view-only STEP import stores `artifact.stored` / `view.imported` under the
 * STEP digest, and that digest must never be shown as a design id.
 */
export function logDesignIdOf(event: JournalEvent): string | null {
  const fromPayload = payloadText(event.payload, 'design_id');
  if (fromPayload && isDesignId(fromPayload)) return fromPayload;
  const designScoped =
    event.event_type.startsWith('design.') || event.event_type.startsWith('provider.build.');
  return designScoped && isDesignId(event.aggregate_id) ? event.aggregate_id : null;
}

function joinFacts(...facts: (string | null)[]): string {
  const present = facts.filter((value): value is string => Boolean(value));
  return present.length > 0 ? present.join(' · ') : EM_DASH;
}

function usageText(payload: Record<string, unknown> | null): string | null {
  const usage = payloadObject(payload, 'usage');
  if (!usage) return null;
  const input = typeof usage['input_tokens'] === 'number' ? usage['input_tokens'] : null;
  const output = typeof usage['output_tokens'] === 'number' ? usage['output_tokens'] : null;
  return formatUsage({ input_tokens: input, output_tokens: output });
}

/**
 * The one-line message built from the event payload by type (SPEC §5.7). An
 * unknown type keeps its raw type name; the inspector always has the payload.
 */
export function summariseEvent(event: JournalEvent): string {
  const payload = event.payload;
  switch (event.event_type) {
    case 'chat.turn': {
      const provider = payloadText(payload, 'provider');
      const model = payloadText(payload, 'model');
      const usage = usageText(payload);
      const chars = payloadNumber(payload, 'prompt_chars');
      const base = payloadText(payload, 'base_design_id');
      const failure = payloadText(payload, 'failure');
      const first = usage !== null ? joinFacts(provider, model, usage) : joinFacts(provider, model);
      const withChars = usage === null && chars !== null ? `${first} · ${formatCount(chars)} chars` : first;
      const withBase = base ? `${withChars} · edit of ${shortId(base)}` : withChars;
      return failure ? `${withBase} · failed: ${failure}` : withBase;
    }
    case 'design.intent': {
      const provider = payloadText(payload, 'provider');
      return provider ? `design requested · ${provider}` : 'design requested · no CAD provider';
    }
    case 'provider.build.requested':
    case 'provider.build.completed': {
      return joinFacts(
        payloadText(payload, 'provider'),
        payloadText(payload, 'provider_version'),
      );
    }
    case 'provider.build.failed': {
      return joinFacts(
        payloadText(payload, 'provider'),
        payloadText(payload, 'provider_version'),
        payloadText(payload, 'reason') ?? payloadText(payload, 'code'),
      );
    }
    case 'design.measured': {
      const volume = payloadNumber(payload, 'volume_mm3');
      const area = payloadNumber(payload, 'surface_area_mm2');
      return `volume ${formatNumber(volume)} mm³ · area ${formatNumber(area)} mm²`;
    }
    case 'design.checked': {
      const verified = payload?.['verified'] === true;
      const checks = payload?.['checks'];
      if (!Array.isArray(checks)) return verified ? 'verified' : 'unverified';
      let failed = 0;
      let notReported = 0;
      for (const entry of checks) {
        if (typeof entry !== 'object' || entry === null) continue;
        const status = (entry as Record<string, unknown>)['status'];
        if (status === 'failed') failed += 1;
        if (status === 'not_reported') notReported += 1;
      }
      if (verified) return `verified · ${checks.length}/${checks.length} checks`;
      return `${formatCount(failed)} failed · ${formatCount(notReported)} not reported of ${formatCount(
        checks.length,
      )} ${pluralize(checks.length, 'check', 'checks')}`;
    }
    case 'design.rejected':
    case 'design.cancelled':
      return payloadText(payload, 'reason') ?? EM_DASH;
    case 'artifact.stored': {
      const size = payloadNumber(payload, 'size_bytes') ?? payloadNumber(payload, 'bytes');
      return joinFacts(
        payloadText(payload, 'kind'),
        size === null ? null : `${formatCount(size)} bytes`,
        payloadText(payload, 'sha256') ? shortId(payloadText(payload, 'sha256')) : null,
      );
    }
    case 'export.completed': {
      const size = payloadNumber(payload, 'size_bytes');
      return joinFacts(
        payloadText(payload, 'format'),
        payloadText(payload, 'filename'),
        size === null ? null : `${formatCount(size)} bytes`,
      );
    }
    case 'view.imported': {
      const solids = payloadNumber(payload, 'solids');
      const triangles = payloadNumber(payload, 'triangles');
      return `OpenCascade import · ${formatCount(solids)} solids · ${formatCount(
        triangles,
      )} triangles`;
    }
    default: {
      if (payload) {
        for (const [key, value] of Object.entries(payload)) {
          if (key === 'design_id') continue;
          if (typeof value === 'string' && value.length > 0) return value;
        }
      }
      return event.event_type;
    }
  }
}

function rangeStart(range: LogRange, now: number): number | null {
  switch (range) {
    case '5m':
      return now - 5 * 60_000;
    case '1h':
      return now - 3_600_000;
    case '24h':
      return now - 86_400_000;
    default:
      return null;
  }
}

/**
 * Client-side search over type, aggregate id, design id, the stringified
 * payload and the digests; then type, range and order. No request is made.
 */
export function filterJournalEvents(
  events: readonly JournalEvent[],
  filter: LogFilterState,
  now: number = Date.now(),
): JournalEvent[] {
  const query = filter.query.trim().toLowerCase();
  const types = new Set(filter.types);
  const start = rangeStart(filter.range, now);
  const filtered = events.filter((event) => {
    if (types.size > 0 && !types.has(event.event_type)) return false;
    if (start !== null) {
      const occurred = parseIso(event.occurred_at);
      if (!occurred || occurred.getTime() < start) return false;
    }
    if (query.length > 0) {
      const designId = logDesignIdOf(event);
      const haystack = [
        event.event_type,
        event.aggregate_id,
        designId ?? '',
        event.digest,
        event.previous_event_digest,
        event.event_digest,
        event.payload ? JSON.stringify(event.payload) : '',
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
  return filtered.sort((left, right) =>
    filter.order === 'newest' ? right.sequence - left.sequence : left.sequence - right.sequence,
  );
}

export interface EventTypeOption {
  value: string;
  label: string;
  count: number;
}

/** The 15 known types plus any type this backend has written since. */
export function seenEventTypes(events: readonly JournalEvent[]): EventTypeOption[] {
  const counts = new Map<string, number>();
  for (const type of JOURNAL_EVENT_TYPES) counts.set(type, 0);
  for (const event of events) {
    counts.set(event.event_type, (counts.get(event.event_type) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([value, count]) => count > 0 || JOURNAL_EVENT_TYPES.includes(value))
    .map(([value, count]) => ({ value, label: value, count }));
}

export type ChainCellState = 'ok' | 'broken' | null;

/**
 * A row's chain cell. The badge from GET /journal/verify stays the only
 * authoritative verdict; this is a display derivation over the loaded rows.
 */
export function chainCellState(
  event: JournalEvent,
  verification: JournalVerify | null,
): ChainCellState {
  if (!verification) return null;
  if (verification.ok) {
    return event.sequence <= verification.event_count ? 'ok' : null;
  }
  if (verification.first_bad_sequence === null) return null;
  return event.sequence < verification.first_bad_sequence ? 'ok' : 'broken';
}

export type ChainBadgeKind = 'ok' | 'broken' | 'unverified' | 'unknown';

export interface ChainBadgeState {
  kind: ChainBadgeKind;
  label: string;
  title: string;
}

/** Chain OK only on `ok: true`; broken only when the verify response names one. */
export function chainBadgeState(
  verification: JournalVerify | null,
  verifyError: string | null,
): ChainBadgeState {
  if (verification) {
    if (verification.ok) {
      return {
        kind: 'ok',
        label: 'Chain OK',
        title: 'GET /journal/verify returned ok: true for the whole journal.',
      };
    }
    if (verification.first_bad_sequence !== null) {
      return {
        kind: 'broken',
        label: `Chain broken @ ${formatCount(verification.first_bad_sequence)}`,
        title: `The verified chain first failed at event ${formatCount(
          verification.first_bad_sequence,
        )}. Treat the log as untrusted.`,
      };
    }
    return {
      kind: 'unverified',
      label: 'Chain not verified',
      title: 'GET /journal/verify returned ok: false without naming a bad event.',
    };
  }
  if (verifyError) {
    return {
      kind: 'unknown',
      label: 'Chain unknown',
      title: `Chain verification failed: ${verifyError}`,
    };
  }
  return {
    kind: 'unknown',
    label: 'Chain unknown',
    title: 'The chain has not been verified in this view.',
  };
}

/** `14:32:58`, local time. */
export function formatEventTime(iso: string | null | undefined): string {
  const date = parseIso(iso);
  if (!date) return EM_DASH;
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(
    2,
    '0',
  )}:${String(date.getSeconds()).padStart(2, '0')}`;
}

/** `2026-11-03 14:32:58`, local time. */
export function formatEventTimestamp(iso: string | null | undefined): string {
  const date = parseIso(iso);
  if (!date) return EM_DASH;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')} ${formatEventTime(iso)}`;
}

/** Local clock time of an epoch millisecond value (the verify timestamp). */
export function formatEpochTime(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return EM_DASH;
  return formatEventTime(new Date(value).toISOString());
}

/** One event per line, full payload and digests. */
export function journalEventsToJsonl(events: readonly JournalEvent[]): string {
  if (events.length === 0) return '';
  return `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;
}
