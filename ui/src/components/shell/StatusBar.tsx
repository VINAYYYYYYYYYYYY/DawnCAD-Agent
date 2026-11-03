import { Lock } from 'lucide-react';

import type { HealthResponse } from '../../api/types';
import type { ConnectionStatus } from '../../state/session';
import { formatCount } from '../../lib/format';
import { Tooltip } from '../shared/Tooltip';

export interface StatusBarProps {
  status: ConnectionStatus;
  health: HealthResponse | null;
  runningBuildCount: number;
  designCount: number;
  appVersion: string;
  onOpenConnection(): void;
}

const CONNECTION_WORDS: Record<ConnectionStatus, string> = {
  connected: 'Connected',
  connecting: 'Connecting',
  disconnected: 'Disconnected',
  reconnecting: 'Reconnecting',
};

function workerWord(health: HealthResponse | null): string | null {
  const worker = health?.geometry_worker;
  if (!worker) return null;
  return `worker ${worker.state}`;
}

/** Only real facts (SPEC §4.4). Only the connection segment is interactive. */
export function StatusBar({
  status,
  health,
  runningBuildCount,
  designCount,
  appVersion,
  onOpenConnection,
}: StatusBarProps) {
  const version = health ? `backend v${health.version}` : 'backend v—';
  const worker = workerWord(health);
  const step = health?.step_available === true;
  return (
    <footer className="statusbar" aria-label="Status">
      <span className="statusbar__segment">
        <button
          type="button"
          className="statusbar__connection"
          onClick={onOpenConnection}
          aria-label={`${CONNECTION_WORDS[status]}. Open connection settings`}
        >
          <span className="statusbar__dot" data-state={status} aria-hidden="true" />
          <span className="statusbar__word">{CONNECTION_WORDS[status]}</span>
        </button>
      </span>
      <span className="statusbar__segment">{version}</span>
      {worker ? (
        <span className="statusbar__segment">
          {health?.geometry_worker?.version ? `${worker} ${health.geometry_worker.version}` : worker}
        </span>
      ) : null}
      {step ? <span className="statusbar__segment">STEP ✓</span> : null}
      <span className="statusbar__spacer" />
      <span className="statusbar__segment statusbar__builds">
        {runningBuildCount > 0
          ? `${formatCount(runningBuildCount)} ${runningBuildCount === 1 ? 'build' : 'builds'} running`
          : null}
        {runningBuildCount > 0 && designCount > 0 ? ' · ' : null}
        {designCount > 0
          ? `${formatCount(designCount)} ${designCount === 1 ? 'design' : 'designs'} this session`
          : null}
      </span>
      <span className="statusbar__spacer" />
      <Tooltip label="No telemetry. Nothing leaves this machine unless you allow it.">
        <span className="statusbar__lock">
          <Lock size={12} strokeWidth={1.5} aria-hidden="true" />
          <span>no telemetry</span>
        </span>
      </Tooltip>
      <span className="statusbar__segment">{appVersion}</span>
    </footer>
  );
}
