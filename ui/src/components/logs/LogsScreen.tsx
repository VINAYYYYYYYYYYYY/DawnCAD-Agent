import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  Download,
  Pause,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';

import type { JournalEvent, JournalVerify } from '../../api/types';
import { downloadText } from '../../lib/download';
import { EM_DASH, formatCount, formatDigest, pluralize } from '../../lib/format';
import { shortId } from '../../lib/ids';
import { useJournal } from '../../state/journal';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { Confirm } from '../shared/Confirm';
import { EmptyState } from '../shared/EmptyState';
import { IconButton } from '../shared/IconButton';
import { Input } from '../shared/Input';
import { Select } from '../shared/Select';
import { Tabs } from '../shared/Tabs';
import { Toggle } from '../shared/Toggle';
import { toastSuccess } from '../shared/Toast';
import { MultiSelectMenu } from '../builds/MultiSelectMenu';
import { copyReportedText } from '../builds/clipboard';
import { highlightText } from './Highlight';
import { JsonPayload } from './JsonPayload';
import {
  chainBadgeState,
  chainCellState,
  filterJournalEvents,
  formatEpochTime,
  formatEventTime,
  formatEventTimestamp,
  isLogFilterActive,
  journalEventsToJsonl,
  logDesignIdOf,
  seenEventTypes,
  summariseEvent,
} from './logFilters';
import type { LogFilterState, LogOrder, LogRange } from './logFilters';
import '../../styles/logs.css';
import { EngineeringLog } from './EngineeringLog';

export interface LogsScreenProps {
  /** The view the screen opens on: the engineering log unless a caller asks. */
  initialView?: 'engineering' | 'journal' | 'backend';
  events: readonly JournalEvent[];
  verification: JournalVerify | null;
  verifying: boolean;
  verifyError: string | null;
  pollError: string | null;
  polling: boolean;
  designAvailable: boolean | null;
  backendLogAvailable: boolean;
  backendLogTail: readonly string[] | null;
  onVerify(): void;
  onRefresh(): void;
  onExportJsonl(): void;
  onClearLoaded(): void;
}

const RANGE_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: '5m', label: 'Last 5 min' },
  { value: '1h', label: 'Last hour' },
  { value: '24h', label: 'Last 24 h' },
];

const ORDER_OPTIONS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
];

const BADGE_TONE = {
  ok: 'success',
  broken: 'danger',
  unverified: 'warning',
  unknown: 'neutral',
} as const;

const BADGE_ICON = {
  ok: ShieldCheck,
  broken: ShieldAlert,
  unverified: ShieldQuestion,
  unknown: ShieldQuestion,
} as const;

interface FrozenLogView {
  events: readonly JournalEvent[];
  at: number;
}

function chainTitle(
  chain: 'ok' | 'broken' | null,
  verification: JournalVerify | null,
): string {
  if (chain === 'ok') return 'This row is within the verified range of the journal chain.';
  if (chain === 'broken') return 'This row is at or after the first bad sequence.';
  if (verification) return 'This row is outside the last verified range.';
  return 'The chain has not been verified in this view.';
}

interface BackendLogPanelProps {
  tail: readonly string[] | null;
}

function BackendLogPanel({ tail }: BackendLogPanelProps) {
  const [follow, setFollow] = useState(true);
  const preRef = useRef<HTMLPreElement>(null);
  const text = tail ? tail.join('\n') : '';

  useEffect(() => {
    if (!follow || !preRef.current) return;
    preRef.current.scrollTop = preRef.current.scrollHeight;
  }, [follow, tail]);

  const copy = (): void => {
    if (!tail || tail.length === 0) return;
    void copyReportedText(text, 'the backend log tail');
  };

  const exportLog = (): void => {
    if (!tail || tail.length === 0) return;
    downloadText(text, 'dawn-cad-studio-backend.log', 'text/plain;charset=utf-8');
    toastSuccess(
      `Saved dawn-cad-studio-backend.log · ${formatCount(tail.length)} ${pluralize(
        tail.length,
        'line',
        'lines',
      )}`,
    );
  };

  return (
    <div className="logs-backend" role="region" aria-label="Backend log">
      <div className="logs-backend__bar">
        <div className="logs-backend__title">
          <Terminal size={15} strokeWidth={1.5} aria-hidden="true" />
          <span>Backend log</span>
          <span className="mono-small">
            {tail === null
              ? 'not supplied'
              : `${formatCount(tail.length)} ${pluralize(tail.length, 'line', 'lines')}`}
          </span>
        </div>
        <div className="logs-backend__actions">
          <Toggle
            checked={follow}
            onCheckedChange={setFollow}
            label="Follow"
            disabled={!tail || tail.length === 0}
          />
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={<Copy size={14} strokeWidth={1.5} />}
            disabled={!tail || tail.length === 0}
            onClick={copy}
          >
            Copy
          </Button>
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={<Download size={14} strokeWidth={1.5} />}
            disabled={!tail || tail.length === 0}
            onClick={exportLog}
          >
            Export
          </Button>
        </div>
      </div>
      {tail === null ? (
        <EmptyState
          title="No backend log lines"
          description="The shell reports a captured backend log, but the bridge did not supply any lines."
        />
      ) : tail.length === 0 ? (
        <EmptyState title="The captured backend log is empty" />
      ) : (
        <pre className="log-tail logs-backend__tail" ref={preRef} aria-label="Backend log tail">
          {text}
        </pre>
      )}
    </div>
  );
}

/** Logs: the journal table, chain verification, inspector and honest gaps. */
export function LogsScreen(props: LogsScreenProps) {
  const {
    events,
    verification,
    verifying,
    verifyError,
    pollError,
    polling,
    designAvailable,
    backendLogAvailable,
    backendLogTail,
  } = props;
  const verifiedAt = useJournal((state) => state.verifiedAt);
  const [search, setSearch] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [range, setRange] = useState<LogRange>('all');
  const [order, setOrder] = useState<LogOrder>('newest');
  const [live, setLive] = useState(true);
  const [frozen, setFrozen] = useState<FrozenLogView | null>(null);
  const [selectedSequence, setSelectedSequence] = useState<number | null>(null);
  const [raw, setRaw] = useState(false);
  const [tab, setTab] = useState<string>(props.initialView ?? 'engineering');
  const [clearedThrough, setClearedThrough] = useState(0);
  const [confirmClear, setConfirmClear] = useState(false);
  const pendingResync = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!backendLogAvailable && tab === 'backend') setTab('engineering');
  }, [backendLogAvailable, tab]);

  // Clear view is local to this screen. The shared journal (and therefore
  // Builds, the sidebar build dots and the conversation stage lines) is never
  // emptied by this action; new events still arrive and appear again.
  const sourceEvents = live || !frozen ? events : frozen.events;
  const viewEvents = useMemo(
    () => sourceEvents.filter((event) => event.sequence > clearedThrough),
    [sourceEvents, clearedThrough],
  );
  const filter: LogFilterState = { query: debouncedQuery, types, range, order };
  const filteredRows = useMemo(
    () => filterJournalEvents(viewEvents, filter),
    // The filter object is rebuilt each render; its fields are the identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [viewEvents, debouncedQuery, types, range, order],
  );
  const typeOptions = useMemo(() => seenEventTypes(viewEvents), [viewEvents]);
  const filterActive = isLogFilterActive({ ...filter, query: search });
  const selectedEvent =
    selectedSequence === null
      ? null
      : (viewEvents.find((event) => event.sequence === selectedSequence) ?? null);
  const badge = chainBadgeState(verification, verifyError);
  const pausedAt = frozen ? formatEpochTime(frozen.at) : null;
  const headDigest = verification?.head_digest ?? null;

  useEffect(() => {
    if (!pendingResync.current) return;
    pendingResync.current = false;
    setFrozen({ events, at: Date.now() });
  }, [events]);

  useEffect(() => {
    if (!selectedEvent) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setSelectedSequence(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [selectedEvent]);

  const resetFilters = (): void => {
    setSearch('');
    setDebouncedQuery('');
    setTypes([]);
    setRange('all');
    setOrder('newest');
  };

  const toggleLive = (next: boolean): void => {
    if (next) {
      setFrozen(null);
      setLive(true);
      return;
    }
    setFrozen({ events, at: Date.now() });
    setLive(false);
  };

  const refresh = (): void => {
    if (!live) pendingResync.current = true;
    props.onRefresh();
  };

  const clearView = (): void => {
    const highest = sourceEvents.reduce(
      (sequence, event) => Math.max(sequence, event.sequence),
      clearedThrough,
    );
    setSelectedSequence(null);
    setClearedThrough(highest);
    if (!live) setFrozen({ events: [], at: Date.now() });
    setConfirmClear(false);
    props.onClearLoaded();
  };

  const requestClearView = (): void => {
    if (viewEvents.length > 100) {
      setConfirmClear(true);
      return;
    }
    clearView();
  };

  const copySelectionOrPage = (): void => {
    if (selectedEvent) {
      void copyReportedText(
        JSON.stringify(selectedEvent, null, 2),
        `event ${formatCount(selectedEvent.sequence)}`,
      );
      return;
    }
    if (filteredRows.length === 0) return;
    void copyReportedText(
      journalEventsToJsonl(filteredRows),
      `${formatCount(filteredRows.length)} ${pluralize(filteredRows.length, 'event', 'events')} as JSONL`,
    );
  };

  const exportJsonl = (): void => {
    if (filteredRows.length === 0) return;
    if (!filterActive && live) {
      props.onExportJsonl();
      return;
    }
    downloadText(
      journalEventsToJsonl(filteredRows),
      'dawn-cad-studio-journal.jsonl',
      'application/x-ndjson',
    );
    toastSuccess(
      `Saved dawn-cad-studio-journal.jsonl · ${formatCount(filteredRows.length)} ${pluralize(
        filteredRows.length,
        'event',
        'events',
      )}`,
    );
  };

  const selectEvent = (event: JournalEvent): void => {
    setSelectedSequence(event.sequence);
    setRaw(false);
  };

  const journalBody = (
    <div className="logs-journal">
      <div className="logs-toolbar">
        <div className="logs-search">
          <Search size={15} strokeWidth={1.5} aria-hidden="true" />
          <Input
            aria-label="Search events"
            type="search"
            placeholder="Search events, digests, payloads…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setSearch('');
                setDebouncedQuery('');
              }
            }}
          />
        </div>
        <MultiSelectMenu
          ariaLabel="Type filter"
          prefix="Types"
          options={typeOptions}
          selected={types}
          onChange={setTypes}
          disabled={viewEvents.length === 0}
        />
        <div className="logs-filter">
          <span className="logs-toolbar__label">Range</span>
          <Select
            value={range}
            onValueChange={(value) => setRange(value as LogRange)}
            options={RANGE_OPTIONS}
            placeholder="All"
            ariaLabel="Range filter"
          />
        </div>
        <div className="logs-filter">
          <span className="logs-toolbar__label">Order</span>
          <Select
            value={order}
            onValueChange={(value) => setOrder(value as LogOrder)}
            options={ORDER_OPTIONS}
            placeholder="Newest first"
            ariaLabel="Order"
          />
        </div>
        {filterActive ? (
          <Button variant="ghost" size="sm" onClick={resetFilters}>
            Reset filters
          </Button>
        ) : null}
        <span className="logs-result-count" aria-live="polite">
          {formatCount(filteredRows.length)} of {formatCount(viewEvents.length)}
        </span>
        <span className="logs-toolbar__spacer" />
        <div className="logs-live" title="Freezes this view only; shared journal polling continues.">
          <Toggle checked={live} onCheckedChange={toggleLive} label="Live tail" />
        </div>
        <Button
          size="sm"
          variant="ghost"
          leadingIcon={<Trash2 size={14} strokeWidth={1.5} />}
          disabled={viewEvents.length === 0}
          title="Clears the loaded rows in this view only; the shared journal and Builds are unchanged."
          onClick={requestClearView}
        >
          Clear view
        </Button>
      </div>

      {!live && pausedAt ? (
        <div className="logs-paused" role="status">
          <Pause size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>
            Live tail off — showing the view frozen at {pausedAt}. Shared journal polling continues.
            Sync refreshes this snapshot.
          </span>
        </div>
      ) : null}

      {verifyError ? (
        <div className="notice notice--error logs-notice" role="alert">
          <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>Chain verification failed: {verifyError}</span>
          <Button size="sm" onClick={props.onVerify}>
            Retry
          </Button>
        </div>
      ) : null}
      {verification && !verification.ok && verification.first_bad_sequence !== null ? (
        <div className="notice notice--error logs-notice" role="alert">
          <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>
            Journal chain broken at event {formatCount(verification.first_bad_sequence)}. Treat the
            log as untrusted.
          </span>
        </div>
      ) : null}
      {verification && !verification.ok && verification.first_bad_sequence === null ? (
        <div className="notice notice--warning logs-notice" role="alert">
          <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>The journal chain was not verified. Treat the log as untrusted.</span>
        </div>
      ) : null}
      {pollError ? (
        <div className="notice notice--warning logs-notice" role="alert">
          <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>Journal poll failed: {pollError} — the table may be stale.</span>
          <Button size="sm" onClick={refresh}>
            Retry
          </Button>
        </div>
      ) : null}
      {designAvailable === null ? (
        <div className="notice notice--info logs-notice">
          <ShieldQuestion size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>This backend does not report design availability; the journal may stay empty.</span>
        </div>
      ) : null}
      {designAvailable === false ? (
        <div className="notice notice--warning logs-notice" role="status">
          <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>This backend reports that design builds are not available right now.</span>
        </div>
      ) : null}

      {viewEvents.length === 0 ? (
        <EmptyState
          title="No events yet"
          description="Chat turns and builds are recorded here. Clear view only removes rows from this view."
        />
      ) : filteredRows.length === 0 ? (
        <EmptyState
          title="No events match these filters"
          description="Clear the search or filters to see every loaded event."
          action={
            <Button size="sm" onClick={resetFilters}>
              Reset filters
            </Button>
          }
        />
      ) : (
        <div className="logs-table-wrap">
          <table className="data-table logs-table">
            <caption className="visually-hidden">
              Journal events loaded from this backend's data directory. Select an event for its
              payload and digests.
            </caption>
            <colgroup>
              <col className="logs-col-seq" />
              <col className="logs-col-time" />
              <col className="logs-col-type" />
              <col className="logs-col-design" />
              <col />
              <col className="logs-col-chain" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Seq</th>
                <th scope="col">Time</th>
                <th scope="col">Type</th>
                <th scope="col">Design</th>
                <th scope="col">Message</th>
                <th scope="col">Chain</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((event) => {
                const designId = logDesignIdOf(event);
                const chain = chainCellState(event, verification);
                const message = summariseEvent(event);
                return (
                  <tr
                    key={event.sequence}
                    className="logs-row"
                    data-selected={selectedSequence === event.sequence ? 'true' : 'false'}
                    tabIndex={0}
                    aria-label={`Event ${event.sequence}, ${event.event_type}`}
                    onClick={() => selectEvent(event)}
                    onKeyDown={(keyEvent) => {
                      if (keyEvent.target !== keyEvent.currentTarget) return;
                      if (keyEvent.key !== 'Enter' && keyEvent.key !== ' ') return;
                      keyEvent.preventDefault();
                      selectEvent(event);
                    }}
                  >
                    <td className="mono">{event.sequence}</td>
                    <td className="mono" title={formatEventTimestamp(event.occurred_at)}>
                      {formatEventTime(event.occurred_at)}
                    </td>
                    <td>
                      <span className="logs-type" title={event.event_type}>
                        {highlightText(event.event_type, debouncedQuery)}
                      </span>
                    </td>
                    <td className="mono" title={designId ?? undefined}>
                      {designId ? shortId(designId) : EM_DASH}
                    </td>
                    <td className="logs-message" title={message}>
                      {highlightText(message, debouncedQuery)}
                    </td>
                    <td>
                      <span
                        className="logs-chain-cell"
                        data-chain={chain ?? 'unknown'}
                        title={chainTitle(chain, verification)}
                      >
                        {chain ?? EM_DASH}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {selectedEvent ? (
        <section
          className="logs-inspector"
          role="region"
          aria-label={`Event ${selectedEvent.sequence} details`}
          tabIndex={-1}
        >
          <header className="logs-inspector__header">
            <span className="logs-inspector__eyebrow">Inspector</span>
            <span className="logs-inspector__seq">Seq {selectedEvent.sequence}</span>
            <span className="logs-inspector__type">{selectedEvent.event_type}</span>
            <span className="logs-toolbar__spacer" />
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={raw}
              onClick={() => setRaw((value) => !value)}
            >
              {raw ? 'Payload' : 'Raw entry'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              leadingIcon={<Copy size={14} strokeWidth={1.5} />}
              onClick={() =>
                void copyReportedText(
                  JSON.stringify(selectedEvent, null, 2),
                  `event ${formatCount(selectedEvent.sequence)}`,
                )
              }
            >
              Copy event
            </Button>
            <IconButton
              label="Close event details"
              icon={X}
              size="sm"
              onClick={() => setSelectedSequence(null)}
            />
          </header>
          <div className="logs-inspector__body">
            {selectedEvent.payload === null && !raw ? (
              <p className="logs-inspector__empty">This event has no payload.</p>
            ) : (
              <JsonPayload value={raw ? selectedEvent : selectedEvent.payload} />
            )}
            <dl className="logs-inspector__meta">
              <div className="logs-meta-row">
                <dt>Sequence</dt>
                <dd className="mono">{selectedEvent.sequence}</dd>
              </div>
              <div className="logs-meta-row">
                <dt>Occurred at</dt>
                <dd className="mono" title={selectedEvent.occurred_at}>
                  {formatEventTimestamp(selectedEvent.occurred_at)} local
                </dd>
              </div>
              <div className="logs-meta-row">
                <dt>Aggregate id</dt>
                <dd className="mono" title={selectedEvent.aggregate_id}>
                  {shortId(selectedEvent.aggregate_id)}
                </dd>
              </div>
              <div className="logs-meta-row">
                <dt>Previous digest</dt>
                <dd>
                  <span className="mono" title={selectedEvent.previous_event_digest}>
                    {formatDigest(selectedEvent.previous_event_digest)}
                  </span>
                  <IconButton
                    label="Copy previous digest"
                    icon={Copy}
                    size="sm"
                    onClick={() =>
                      void copyReportedText(
                        selectedEvent.previous_event_digest,
                        'the previous digest',
                      )
                    }
                  />
                </dd>
              </div>
              <div className="logs-meta-row">
                <dt>Event digest</dt>
                <dd>
                  <span className="mono" title={selectedEvent.event_digest}>
                    {formatDigest(selectedEvent.event_digest)}
                  </span>
                  <IconButton
                    label="Copy event digest"
                    icon={Copy}
                    size="sm"
                    onClick={() =>
                      void copyReportedText(selectedEvent.event_digest, 'the event digest')
                    }
                  />
                </dd>
              </div>
              {selectedEvent.digest !== selectedEvent.event_digest ? (
                <div className="logs-meta-row">
                  <dt>Row digest</dt>
                  <dd>
                    <span className="mono" title={selectedEvent.digest}>
                      {formatDigest(selectedEvent.digest)}
                    </span>
                    <IconButton
                      label="Copy row digest"
                      icon={Copy}
                      size="sm"
                      onClick={() =>
                        void copyReportedText(selectedEvent.digest, 'the row digest')
                      }
                    />
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>
        </section>
      ) : null}

      {!backendLogAvailable ? (
        <div className="logs-backend-note" role="note">
          <Terminal size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>
            This build does not provide the backend log or a route for it. The studio writes to
            standard error; the desktop shell may capture it. The journal above is the in-app
            record.
          </span>
        </div>
      ) : null}

      <Confirm
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="Clear the loaded log rows?"
        paragraph={`${formatCount(viewEvents.length)} loaded ${
          viewEvents.length === 1 ? 'event is' : 'events are'
        } removed from this Logs view.`}
        consequence="The backend journal, its chain, Builds and every recorded event remain intact. New events still appear as they arrive."
        confirmLabel="Clear view"
        tone="primary"
        onConfirm={clearView}
      />
    </div>
  );

  return (
    <div className="screen logs-screen">
      <header className="screen__header logs-header">
        <div className="screen__heading">
          <h1 className="screen__title">Logs</h1>
          <div className="screen__subline logs-chainline">
            <Badge tone={BADGE_TONE[badge.kind]} icon={BADGE_ICON[badge.kind]} title={badge.title}>
              {badge.label}
            </Badge>
            {badge.kind === 'broken' ? (
              <span className="logs-chainline__note">Chain not verified</span>
            ) : null}
            <span>
              {verification
                ? `${formatCount(verification.event_count)} events`
                : `${formatCount(viewEvents.length)} loaded`}
            </span>
            {verification ? (
              <span className="mono-small">
                {verifiedAt === null
                  ? 'verification time not reported'
                  : `verified ${formatEpochTime(verifiedAt)}`}
              </span>
            ) : null}
            <span className="mono-small logs-head">
              head{' '}
              {headDigest ? (
                <button
                  type="button"
                  className="logs-head__copy"
                  title={headDigest}
                  aria-label="Copy head digest"
                  onClick={() => void copyReportedText(headDigest, 'the head digest')}
                >
                  {formatDigest(headDigest)}
                  <Copy size={11} strokeWidth={1.5} aria-hidden="true" />
                </button>
              ) : (
                EM_DASH
              )}
            </span>
            {polling ? <span className="mono-small">polling</span> : null}
          </div>
        </div>
        <div className="screen__actions">
          <Button size="sm" onClick={props.onVerify} loading={verifying}>
            Verify chain
          </Button>
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={<Copy size={14} strokeWidth={1.5} />}
            disabled={!selectedEvent && filteredRows.length === 0}
            onClick={copySelectionOrPage}
          >
            Copy
          </Button>
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={<Download size={14} strokeWidth={1.5} />}
            disabled={filteredRows.length === 0}
            onClick={exportJsonl}
          >
            Export JSONL
          </Button>
        </div>
      </header>

      <Tabs
        value={tab}
        onValueChange={setTab}
        ariaLabel="Log view"
        className="logs-tabs"
        items={[
          {
            value: 'engineering',
            label: 'Engineering log',
            content: <EngineeringLog events={viewEvents} />,
          },
          { value: 'journal', label: 'Journal', content: journalBody },
          ...(backendLogAvailable
            ? [
                {
                  value: 'backend',
                  label: 'Backend log',
                  content: <BackendLogPanel tail={backendLogTail} />,
                },
              ]
            : []),
        ]}
      />
    </div>
  );
}
