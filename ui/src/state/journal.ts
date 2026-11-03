/**
 * The Studio journal: ONE poller and one cursor, shared by the sidebar build
 * dots, the conversation stage lines, Builds and Logs (SPEC §10.8).
 *
 * Cadence: 1 s while a turn is in flight, 5 s idle, paused while the document
 * is hidden, failure backoff 1/2/4/8/16/30 s. The chain is verified after a
 * new design and every 30 s while idle.
 */

import { create } from 'zustand';

import { formatApiError } from '../api/errors';
import { getJournalPage, verifyJournal } from '../api/journal';
import type { DesignResult, JournalEvent, JournalVerify } from '../api/types';
import { isDesignId } from '../lib/ids';
import { useSession } from './session';

export const JOURNAL_PAGE_LIMIT = 200;
export const JOURNAL_MAX_PAGES_PER_DRAIN = 20;
export const JOURNAL_VERIFY_INTERVAL_MS = 30_000;
const POLL_IN_FLIGHT_MS = 1_000;
const POLL_IDLE_MS = 5_000;
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;

export interface JournalState {
  events: JournalEvent[];
  /** The highest sequence received; also the cursor after a clear. */
  head: number;
  cursor: number;
  hasMore: boolean;
  verification: JournalVerify | null;
  verifiedAt: number | null;
  verifying: boolean;
  error: string | null;
  verifyError: string | null;
  polling: boolean;
  lastPollAt: number | null;
  pollNow(): Promise<void>;
  verifyNow(): Promise<void>;
  clearLoaded(): void;
  reset(): void;
}

export const useJournal = create<JournalState>()((set) => ({
  events: [],
  head: 0,
  cursor: 0,
  hasMore: false,
  verification: null,
  verifiedAt: null,
  verifying: false,
  error: null,
  verifyError: null,
  polling: false,
  lastPollAt: null,

  pollNow: async () => {
    await pollOnce();
  },

  verifyNow: async () => {
    await verifyOnce();
  },

  clearLoaded: () => {
    set((state) => ({ events: [], cursor: state.head, hasMore: false, error: null }));
  },

  reset: () =>
    set({
      events: [],
      head: 0,
      cursor: 0,
      hasMore: false,
      verification: null,
      verifiedAt: null,
      verifying: false,
      error: null,
      verifyError: null,
      polling: false,
      lastPollAt: null,
    }),
}));

function appendEvents(incoming: readonly JournalEvent[]): void {
  if (incoming.length === 0) return;
  const state = useJournal.getState();
  const known = new Set(state.events.map((event) => event.sequence));
  const fresh = incoming.filter((event) => !known.has(event.sequence));
  if (fresh.length === 0) return;
  const events = [...state.events, ...fresh].sort((left, right) => left.sequence - right.sequence);
  useJournal.setState({
    events,
    head: Math.max(state.head, ...fresh.map((event) => event.sequence)),
    lastPollAt: Date.now(),
  });
}

async function verifyOnce(): Promise<void> {
  if (useJournal.getState().verifying) return;
  useJournal.setState({ verifying: true });
  try {
    const verification = await verifyJournal();
    useJournal.setState({
      verification,
      verifiedAt: Date.now(),
      verifyError: null,
      verifying: false,
    });
  } catch (error) {
    useJournal.setState({
      verification: null,
      verifyError: formatApiError(error),
      verifying: false,
    });
  }
}

async function pollOnce(): Promise<void> {
  const journal = useJournal.getState();
  if (journal.polling) {
    scheduleNext(POLL_IN_FLIGHT_MS);
    return;
  }
  const session = useSession.getState();
  if (!session.health?.design_available) {
    scheduleNext(POLL_IDLE_MS);
    return;
  }
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    scheduleNext(POLL_IDLE_MS);
    return;
  }
  useJournal.setState({ polling: true });
  let after = journal.cursor;
  let pages = 0;
  let sawDesign = false;
  try {
    for (;;) {
      const page = await getJournalPage(after, JOURNAL_PAGE_LIMIT);
      pages += 1;
      appendEvents(page.events);
      after = page.next_after;
      if (
        page.events.some(
          (event) =>
            event.event_type === 'design.compiled' ||
            event.event_type === 'design.checked' ||
            event.event_type === 'design.measured',
        )
      ) {
        sawDesign = true;
      }
      useJournal.setState({ cursor: after, hasMore: page.has_more, error: null });
      if (!page.has_more || pages >= JOURNAL_MAX_PAGES_PER_DRAIN) break;
    }
    const verifiedAt = useJournal.getState().verifiedAt;
    if (sawDesign || verifiedAt === null || Date.now() - verifiedAt > JOURNAL_VERIFY_INTERVAL_MS) {
      await verifyOnce();
    }
    failureCount = 0;
    scheduleNext(
      useSession.getState().inFlight > 0 ? POLL_IN_FLIGHT_MS : POLL_IDLE_MS,
    );
  } catch (error) {
    useJournal.setState({ error: formatApiError(error) });
    const delayMs = BACKOFF_MS[Math.min(failureCount, BACKOFF_MS.length - 1)] ?? 30_000;
    failureCount += 1;
    scheduleNext(delayMs);
  } finally {
    useJournal.setState({ polling: false });
  }
}

/* ------------------------------------------------------------- poller loop */

let timer: ReturnType<typeof setTimeout> | null = null;
let started = false;
let failureCount = 0;
let visibilityInstalled = false;

function scheduleNext(delayMs: number): void {
  if (!started) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    void tick();
  }, delayMs);
}

async function tick(): Promise<void> {
  const session = useSession.getState();
  if (session.status === 'disconnected' || !session.connection) {
    scheduleNext(POLL_IDLE_MS);
    return;
  }
  const journal = useJournal.getState();
  if (journal.polling) {
    scheduleNext(POLL_IN_FLIGHT_MS);
    return;
  }
  await pollOnce();
}

/** Start the one journal poller (idempotent). */
export function startJournalPoller(): void {
  if (started) return;
  started = true;
  if (!visibilityInstalled && typeof document !== 'undefined') {
    visibilityInstalled = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') wakeJournal();
    });
  }
  scheduleNext(500);
}

export function stopJournalPoller(): void {
  started = false;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

/** Wake the poller immediately (a new design, a sent turn, a screen opening). */
export function wakeJournal(): void {
  failureCount = 0;
  if (!started) return;
  scheduleNext(0);
}

/* -------------------------------------------------------- derived build rows */

export type BuildStatus =
  | 'building'
  | 'verified'
  | 'checks_failed'
  | 'unverified'
  | 'rejected'
  | 'build_failed'
  | 'cancelled'
  | 'unknown';

export interface BuildRow {
  designId: string;
  label: string | null;
  status: BuildStatus;
  provider: string | null;
  providerVersion: string | null;
  checksPassed: number | null;
  checksTotal: number | null;
  failedChecks: number | null;
  startedAt: string | null;
  endedAt: string | null;
  firstSequence: number;
  lastSequence: number;
  events: JournalEvent[];
}

export const BUILD_STATUS_LABELS: Record<BuildStatus, string> = {
  building: 'Building',
  verified: 'Verified',
  checks_failed: 'Checks failed',
  unverified: 'Unverified',
  rejected: 'Rejected',
  build_failed: 'Build failed',
  cancelled: 'Cancelled',
  unknown: 'Unknown',
};

function payloadText(payload: Record<string, unknown> | null, key: string): string | null {
  if (!payload) return null;
  const value = payload[key];
  return typeof value === 'string' ? value : null;
}

function designIdOf(event: JournalEvent): string | null {
  const fromPayload = payloadText(event.payload, 'design_id');
  if (fromPayload && isDesignId(fromPayload)) return fromPayload;
  // Some routes (STEP import, export receipts) use a content digest as the
  // aggregate id. Only design/build events may use that id as a fallback;
  // otherwise an imported file digest would appear as a fabricated build.
  if (!event.event_type.startsWith('design.') && !event.event_type.startsWith('provider.build.')) {
    return null;
  }
  return isDesignId(event.aggregate_id) ? event.aggregate_id : null;
}

function countChecks(payload: Record<string, unknown> | null): { passed: number; total: number } | null {
  if (!payload || !Array.isArray(payload['checks'])) return null;
  const checks = payload['checks'];
  let passed = 0;
  let total = 0;
  for (const entry of checks) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record['status'] === 'passed') passed += 1;
    total += 1;
  }
  return { total, passed };
}

const TERMINAL_EVENTS = new Set([
  'design.checked',
  'design.rejected',
  'provider.build.failed',
  'design.cancelled',
]);

const START_EVENTS = new Set(['design.intent', 'provider.build.requested', 'design.compiled']);

/** Derive one row per design id, using the journal and the client store. */
export function deriveBuildRows(
  events: readonly JournalEvent[],
  designs: Record<string, DesignResult> = {},
): BuildRow[] {
  const byDesign = new Map<string, JournalEvent[]>();
  for (const event of [...events].sort((left, right) => left.sequence - right.sequence)) {
    const designId = designIdOf(event);
    if (!designId) continue;
    const list = byDesign.get(designId) ?? [];
    list.push(event);
    byDesign.set(designId, list);
  }
  const rows: BuildRow[] = [];
  for (const [designId, list] of byDesign) {
    const first = list[0];
    const last = list[list.length - 1];
    if (!first || !last) continue;
    const design = designs[designId];
    let status: BuildStatus = 'unknown';
    let hasStart = false;
    let terminal: JournalEvent | null = null;
    for (const event of list) {
      if (START_EVENTS.has(event.event_type)) hasStart = true;
      if (!TERMINAL_EVENTS.has(event.event_type)) continue;
      terminal = event;
      switch (event.event_type) {
        case 'design.cancelled':
          status = 'cancelled';
          break;
        case 'design.rejected':
          status = 'rejected';
          break;
        case 'provider.build.failed':
          status = 'build_failed';
          break;
        case 'design.checked': {
          const verified = event.payload?.['verified'] === true;
          const counts = countChecks(event.payload);
          const failed =
            event.payload && Array.isArray(event.payload['checks'])
              ? event.payload['checks'].filter(
                  (entry) =>
                    typeof entry === 'object' &&
                    entry !== null &&
                    (entry as Record<string, unknown>)['status'] === 'failed',
                ).length
              : 0;
          if (verified) status = 'verified';
          else if (failed > 0) status = 'checks_failed';
          else if (counts !== null) status = 'unverified';
          else status = 'unknown';
          break;
        }
        default:
          break;
      }
    }
    if (!terminal) status = hasStart ? 'building' : 'unknown';

    const requestEvent =
      list.find((event) => event.event_type === 'provider.build.requested') ??
      list.find((event) => event.event_type === 'provider.build.completed');
    const provider =
      design?.provider ??
      payloadText(requestEvent?.payload ?? null, 'provider') ??
      payloadText(terminal?.payload ?? null, 'provider');
    const providerVersion =
      design?.provider_version ??
      payloadText(requestEvent?.payload ?? null, 'provider_version') ??
      payloadText(terminal?.payload ?? null, 'provider_version');

    const journalCounts =
      terminal?.event_type === 'design.checked' ? countChecks(terminal.payload) : null;
    const designChecks = design?.checks ?? null;
    const checksTotal = designChecks ? designChecks.length : journalCounts?.total ?? null;
    const checksPassed = designChecks
      ? designChecks.filter((check) => check.status === 'passed').length
      : journalCounts?.passed ?? null;
    const failedChecks = designChecks
      ? designChecks.filter((check) => check.status === 'failed').length
      : terminal?.event_type === 'design.checked' && Array.isArray(terminal.payload?.['checks'])
        ? (terminal.payload['checks'] as unknown[]).filter(
            (entry) =>
              typeof entry === 'object' &&
              entry !== null &&
              (entry as Record<string, unknown>)['status'] === 'failed',
          ).length
        : null;

    rows.push({
      designId,
      label: design?.label ?? null,
      status,
      provider,
      providerVersion,
      checksPassed,
      checksTotal,
      failedChecks,
      startedAt: first.occurred_at,
      endedAt: terminal?.occurred_at ?? null,
      firstSequence: first.sequence,
      lastSequence: last.sequence,
      events: list,
    });
  }
  return rows.sort((left, right) => right.lastSequence - left.lastSequence);
}

/** One status per design id, for screens that need the current state alone. */
export function buildStatusMap(
  events: readonly JournalEvent[],
  designs: Record<string, DesignResult> = {},
): Map<string, BuildStatus> {
  return new Map(deriveBuildRows(events, designs).map((row) => [row.designId, row.status]));
}

/** How many builds are currently running anywhere on this backend. */
export function runningBuildCount(events: readonly JournalEvent[]): number {
  return deriveBuildRows(events).filter((row) => row.status === 'building').length;
}
