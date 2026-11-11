import { Check, CircleDashed, FileBox, MessageSquare, TriangleAlert, X } from 'lucide-react';
import { useMemo, useState } from 'react';

import type { JournalEvent } from '../../api/types';
import { providerDisplayName } from '../../lib/providerNames';
import { Badge } from '../shared/Badge';
import type { BadgeTone } from '../shared/Badge';
import { EmptyState } from '../shared/EmptyState';
import { Toggle } from '../shared/Toggle';
import type { BuildEntry, BuildResult, ChatEntry, EngineeringEntry } from './engineeringLog';
import {
  deriveEngineeringLog,
  formatBytes,
  formatCheckValue,
  formatDuration,
  formatMm,
} from './engineeringLog';
import { formatEventTime, formatEventTimestamp } from './logFilters';

const RESULT: Record<BuildResult, { label: string; tone: BadgeTone }> = {
  verified: { label: 'Verified', tone: 'success' },
  not_verified: { label: 'Not verified', tone: 'warning' },
  refused: { label: 'Refused', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  running: { label: 'Building', tone: 'info' },
};

const FILE_LABELS: Record<string, string> = {
  step: 'STEP',
  fcstd: 'FCStd',
  par: 'Solid Edge PAR',
  stl: 'STL',
  script: 'Script',
};

function engineName(engine: string | null, version: string | null): string {
  const name =
    engine === 'freecad'
      ? 'FreeCAD'
      : engine === 'opencascade'
        ? 'OpenCascade'
        : engine === 'solidedge'
          ? 'Solid Edge'
          : (engine ?? 'No CAD engine');
  return version ? `${name} ${version}` : name;
}

function BuildCard({ entry }: { entry: BuildEntry }) {
  const result = RESULT[entry.result];
  const failed = entry.checks.filter((check) => check.status === 'failed').length;
  const passed = entry.checks.filter((check) => check.status === 'passed').length;
  const [w, d, h] = entry.sizeMm ?? [null, null, null];
  return (
    <article className="eng-entry eng-entry--build" data-result={entry.result} aria-label={`Build of ${entry.label}`}>
      <header className="eng-entry__head">
        <time className="eng-entry__time" dateTime={entry.startedAt} title={formatEventTimestamp(entry.startedAt)}>
          {formatEventTime(entry.startedAt)}
        </time>
        <span className="eng-entry__title">{entry.label}</span>
        <Badge tone={result.tone}>{result.label}</Badge>
        <span className="eng-entry__meta">
          {engineName(entry.engine, entry.engineVersion)}
          {entry.durationMs !== null ? ` · ${formatDuration(entry.durationMs)}` : ''}
          {entry.cacheHit ? ' · from cache' : ''}
        </span>
      </header>

      {entry.reason ? <p className="eng-entry__reason">{entry.reason}</p> : null}

      {entry.volumeMm3 !== null || entry.sizeMm !== null ? (
        <dl className="eng-facts">
          <div>
            <dt>Volume</dt>
            <dd>
              {formatMm(entry.volumeMm3)} mm³
              {entry.volumeMm3 !== null ? (
                <span className="eng-facts__alt"> {formatMm(entry.volumeMm3 / 1000, 2)} cm³</span>
              ) : null}
            </dd>
          </div>
          <div>
            <dt>Surface area</dt>
            <dd>{formatMm(entry.areaMm2)} mm²</dd>
          </div>
          <div>
            <dt>Envelope W × D × H</dt>
            <dd>{entry.sizeMm ? `${formatMm(w)} × ${formatMm(d)} × ${formatMm(h)} mm` : 'not reported'}</dd>
          </div>
          <div>
            <dt>Solids</dt>
            <dd>{entry.solids ?? 'not reported'}</dd>
          </div>
          {entry.massG !== null ? (
            <div>
              <dt>Mass</dt>
              <dd>{formatMm(entry.massG)} g{entry.material ? ` · ${entry.material}` : ''}</dd>
            </div>
          ) : entry.material ? (
            <div>
              <dt>Material</dt>
              <dd>{entry.material}</dd>
            </div>
          ) : null}
          {entry.measuredBy ? (
            <div>
              <dt>Measured by</dt>
              <dd>{entry.measuredBy}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      {entry.checks.length > 0 ? (
        <details className="eng-checks" open={failed > 0}>
          <summary>
            Checks: {passed} of {entry.checks.length} passed
            {failed > 0 ? `, ${failed} failed` : ''}
          </summary>
          <table className="eng-checks__table">
            <thead>
              <tr>
                <th scope="col">Check</th>
                <th scope="col">Expected</th>
                <th scope="col">Measured</th>
                <th scope="col">Tolerance</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {entry.checks.map((check) => (
                <tr key={check.id} data-status={check.status}>
                  <th scope="row">{check.label}</th>
                  <td>{formatCheckValue(check.expected, check.unit)}</td>
                  <td>{formatCheckValue(check.measured, check.unit)}</td>
                  <td>{check.tolerance ? `± ${formatMm(check.tolerance, 3)}` : '—'}</td>
                  <td className="eng-checks__result">
                    {check.status === 'passed' ? (
                      <>
                        <Check size={13} aria-hidden="true" /> Pass
                      </>
                    ) : check.status === 'failed' ? (
                      <>
                        <X size={13} aria-hidden="true" /> Fail
                      </>
                    ) : (
                      <>
                        <CircleDashed size={13} aria-hidden="true" /> Not run
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : null}

      {entry.warnings.length > 0 ? (
        <ul className="eng-warnings">
          {entry.warnings.map((warning, index) => (
            <li key={index}>
              <TriangleAlert size={13} aria-hidden="true" />
              {warning}
            </li>
          ))}
        </ul>
      ) : null}

      {entry.suggestions.length > 0 ? <div><strong>Suggested changes</strong><ul>{entry.suggestions.map((suggestion, index) => <li key={index}>{suggestion.part}: {suggestion.change} — {suggestion.reason}</li>)}</ul></div> : null}

      {entry.files.length > 0 ? (
        <p className="eng-files">
          <FileBox size={13} aria-hidden="true" />
          {entry.files.map((file) => `${FILE_LABELS[file.kind] ?? file.kind} ${formatBytes(file.sizeBytes)}`).join(' · ')}
        </p>
      ) : null}
    </article>
  );
}

function ChatRow({ entry }: { entry: ChatEntry }) {
  const tokens =
    entry.inputTokens !== null || entry.outputTokens !== null
      ? `${entry.inputTokens ?? '?'} in / ${entry.outputTokens ?? '?'} out tokens`
      : null;
  const what = entry.failure
    ? `failed: ${entry.failure}`
    : entry.editOf
      ? 'edit of an existing part'
      : entry.designRequested
        ? entry.designId
          ? 'design built'
          : 'design asked for, nothing built'
        : 'conversation';
  return (
    <article className="eng-entry eng-entry--chat" aria-label="Chat turn">
      <header className="eng-entry__head">
        <time className="eng-entry__time" dateTime={entry.startedAt} title={formatEventTimestamp(entry.startedAt)}>
          {formatEventTime(entry.startedAt)}
        </time>
        <MessageSquare className="eng-entry__icon" size={13} aria-hidden="true" />
        <span className="eng-entry__meta">
          {[entry.provider ? providerDisplayName(entry.provider) : null, entry.model, tokens, what]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </header>
      {entry.calls.length > 0 ? (
        <ul aria-label="Provider calls">
          {entry.calls.map((call) => (
            <li key={call.sequence}>
              {call.purpose.replaceAll('_', ' ')} · {call.seconds === null ? 'time not reported' : formatDuration(call.seconds * 1000)} · {call.inputTokens ?? '?'} in / {call.outputTokens ?? '?'} out tokens{call.reasoningTokens !== null ? ` · ${call.reasoningTokens} reasoning` : ''}{call.result && call.result !== 'ok' ? ` · ${call.result}` : ''}
            </li>
          ))}
        </ul>
      ) : null}
      {entry.seconds !== null ? <p>Total: {formatDuration(entry.seconds * 1000)}</p> : null}
    </article>
  );
}

/** The journal as a build record: one entry per build and per chat turn. */
export function EngineeringLog({ events }: { events: readonly JournalEvent[] }) {
  const [showChat, setShowChat] = useState(false);
  const entries = useMemo(() => deriveEngineeringLog(events), [events]);
  const visible: EngineeringEntry[] = showChat ? entries : entries.filter((entry) => entry.kind === 'build');
  const builds = entries.filter((entry): entry is BuildEntry => entry.kind === 'build');
  const verified = builds.filter((entry) => entry.result === 'verified').length;
  return (
    <div className="eng-log">
      <div className="eng-log__toolbar">
        <span className="eng-log__summary">
          {builds.length} {builds.length === 1 ? 'build' : 'builds'} · {verified} verified
        </span>
        <span className="logs-toolbar__spacer" />
        <Toggle checked={showChat} onCheckedChange={setShowChat} label="Show chat turns" />
      </div>
      {visible.length === 0 ? (
        <EmptyState
          title="No builds yet"
          description="Every build is recorded here with its geometry, checks, warnings and files."
        />
      ) : (
        <div className="eng-log__list">
          {visible.map((entry) =>
            entry.kind === 'build' ? <BuildCard key={entry.key} entry={entry} /> : <ChatRow key={entry.key} entry={entry} />,
          )}
        </div>
      )}
    </div>
  );
}
