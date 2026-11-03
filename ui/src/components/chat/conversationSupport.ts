/**
 * Pure helpers for the conversation view. Every visible fact comes from the
 * backend DTO or the local conversation record; a missing value is `—`.
 */

import { useEffect, useMemo, useState } from 'react';

import type { DesignCheck, DesignResult, JournalEvent } from '../../api/types';
import { EM_DASH, failedCheckCount, notReportedCheckCount } from '../../lib/format';
import { useJournal } from '../../state/journal';

/** The summary the design card shows: `5/5 checks` or `2 failed · 1 not reported of 7`. */
export function formatDesignChecksSummary(checks: readonly DesignCheck[] | null | undefined): string {
  if (!checks || checks.length === 0) return EM_DASH;
  const failed = failedCheckCount(checks);
  const notReported = notReportedCheckCount(checks);
  if (failed === 0 && notReported === 0) {
    const passed = checks.filter((check) => check.status === 'passed').length;
    return `${passed}/${checks.length} checks`;
  }
  const parts: string[] = [];
  if (failed > 0) parts.push(`${failed} failed`);
  if (notReported > 0) parts.push(`${notReported} not reported`);
  return `${parts.join(' · ')} of ${checks.length}`;
}

/** `✓` verified, `!` failed checks, `–` unverified. */
export function designCardMark(design: DesignResult): string {
  if (design.verified) return '✓';
  return failedCheckCount(design.checks) > 0 ? '!' : '–';
}

export function designHasFailedChecks(design: DesignResult): boolean {
  return failedCheckCount(design.checks) > 0;
}

/** The real journal events that describe a build in flight (SPEC §5.3 CV-24). */
export const STAGE_EVENT_TYPES: ReadonlySet<string> = new Set([
  'chat.turn',
  'design.intent',
  'provider.build.requested',
  'provider.build.completed',
  'view.imported',
  'artifact.stored',
  'design.compiled',
  'design.measured',
  'design.checked',
  'design.cancelled',
  'design.rejected',
  'provider.build.failed',
]);

function payloadString(payload: Record<string, unknown> | null, key: string): string | null {
  const value = payload?.[key];
  return typeof value === 'string' ? value : null;
}

function payloadNumber(payload: Record<string, unknown> | null, key: string): number | null {
  const value = payload?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * A human-readable line for one real journal event. Nothing is added when the
 * payload does not carry it; unknown event types return null.
 */
export function describeStageEvent(event: JournalEvent): string | null {
  switch (event.event_type) {
    case 'view.imported': {
      // The native geometry service journals `triangles`; older fixtures used
      // `triangle_count`, so read the real key first and keep the fallback.
      const triangles =
        payloadNumber(event.payload, 'triangles') ??
        payloadNumber(event.payload, 'triangle_count');
      return `${event.event_type}${triangles === null ? '' : ` — ${triangles.toLocaleString('en-US')} triangles`}`;
    }
    case 'provider.build.requested':
    case 'provider.build.completed':
    case 'provider.build.failed': {
      const provider = payloadString(event.payload, 'provider');
      return provider ? `${event.event_type} — ${provider}` : event.event_type;
    }
    case 'artifact.stored': {
      const kind = payloadString(event.payload, 'kind');
      return kind ? `${event.event_type} — ${kind}` : event.event_type;
    }
    case 'design.checked': {
      const verified = event.payload?.['verified'];
      const checks = event.payload?.['checks'];
      if (Array.isArray(checks)) {
        const passed = checks.filter(
          (entry) =>
            typeof entry === 'object' &&
            entry !== null &&
            (entry as Record<string, unknown>)['status'] === 'passed',
        ).length;
        return `${event.event_type} — ${passed}/${checks.length} checks${verified === true ? ' · verified' : ''}`;
      }
      return event.event_type;
    }
    case 'chat.turn': {
      const provider = payloadString(event.payload, 'provider');
      return provider ? `${event.event_type} — ${provider}` : event.event_type;
    }
    default:
      return STAGE_EVENT_TYPES.has(event.event_type) ? event.event_type : null;
  }
}

/**
 * The last three real journal lines produced since this turn started. The
 * start cursor is the journal head observed when `sending` flipped true, so a
 * previous conversation's events are never shown as this turn's progress.
 */
export function usePendingStageLines(
  sending: boolean,
  explicit: readonly string[] | undefined,
): string[] {
  const events = useJournal((state) => state.events);
  const [startSequence, setStartSequence] = useState<number | null>(null);

  useEffect(() => {
    if (!sending) {
      setStartSequence(null);
      return;
    }
    setStartSequence((current) => current ?? useJournal.getState().head);
  }, [sending]);

  return useMemo(() => {
    if (explicit !== undefined) return [...explicit].slice(-3);
    if (startSequence === null) return [];
    const lines: string[] = [];
    for (const event of events) {
      if (event.sequence <= startSequence) continue;
      const text = describeStageEvent(event);
      if (text !== null) lines.push(text);
    }
    return lines.slice(-3);
  }, [events, explicit, startSequence]);
}

/**
 * Elapsed wall time for the pending row. `provided` is the parent's clock when
 * it has one; otherwise the window times the turn itself (never a model
 * latency and never an estimate).
 */
export function useTurnElapsedMs(
  sending: boolean,
  provided: number | null | undefined,
): number | null {
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const external = provided !== undefined && provided !== null;

  useEffect(() => {
    if (!sending || external) {
      setStartedAt(null);
      return;
    }
    setStartedAt((current) => current ?? Date.now());
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [external, sending]);

  if (provided !== undefined && provided !== null) return provided;
  if (!sending) return null;
  if (startedAt === null) return 0;
  return Math.max(0, now - startedAt);
}
