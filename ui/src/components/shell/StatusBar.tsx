import { Lock } from 'lucide-react';

import type { AnalysisSolverRecord } from '../../api/analysis';
import type { HealthResponse, IntegrationRecord } from '../../api/types';
import { useAnalysisOverlay } from '../../state/analysisOverlay';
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
  onOpenCadTools?: (() => void) | undefined;
  onRetry?(): void;
  engine?: string | null;
  analysisSolvers?: readonly AnalysisSolverRecord[] | undefined;
  integrations?: readonly IntegrationRecord[] | undefined;
  workspace?: { revision: number; units: string; proposal: { status: string } | null } | undefined;
  selectionCount?: number;
  turnActive?: boolean;
}
const CONNECTION_WORDS: Record<ConnectionStatus, string> = {
  connected: 'Connected', connecting: 'Connecting', disconnected: 'Disconnected', reconnecting: 'Reconnecting',
};

export function StatusBar({
  status,
  health,
  runningBuildCount,
  designCount,
  appVersion,
  onOpenConnection,
  onOpenCadTools,
  onRetry,
  engine,
  analysisSolvers,
  integrations,
  workspace,
  selectionCount = 0,
  turnActive = false,
}: StatusBarProps) {
  const activeAnalysisRun = useAnalysisOverlay((state) => state.activeRun);
  const cadReady = health?.design_available ?? health?.geometry_worker?.design_available;
  const availableSolvers = analysisSolvers?.filter((solver) => solver.available) ?? [];
  const hasSolverProbe = analysisSolvers !== undefined && analysisSolvers.length > 0;
  const feaReady = availableSolvers.length > 0;
  const feaTooltip = hasSolverProbe
    ? analysisSolvers
        .map((solver) =>
          solver.available
            ? `${solver.name}${solver.version ? ` ${solver.version}` : ''} ready`
            : `${solver.name} unavailable`,
        )
        .join(' · ')
    : '';
  const connectorList = integrations ?? [];
  const cadConnectors = connectorList.filter((item) => item.category === 'cad').length;
  const caeConnectors = connectorList.filter((item) => item.category === 'analysis').length;
  const connectorTooltip =
    connectorList.length > 0
      ? `${cadConnectors} CAD · ${caeConnectors} CAE connectors: ${connectorList.map((item) => item.name).join(', ')}`
      : '';
  const details = [
    `Dawn CAD ${appVersion}`, `Backend ${health?.version ?? '—'}`,
    health?.geometry_worker ? `CAD engine ${health.geometry_worker.state} ${health.geometry_worker.version ?? ''}`.trim() : '',
    health ? `STEP export ${health.step_available ? 'available' : 'unavailable'}` : '',
  ].filter(Boolean).join(' · ');
  return (
    <footer className="statusbar" aria-label="Status">
      <span className="statusbar__segment"><button type="button" className="statusbar__connection" onClick={onOpenConnection}
        aria-label={`${CONNECTION_WORDS[status]}. Open connection settings`}>
        <span className="statusbar__dot" data-state={status} aria-hidden="true" />
        <span className="statusbar__word">{CONNECTION_WORDS[status]}</span>
      </button></span>
      {status === 'disconnected' && onRetry ? <button type="button" className="statusbar__connection" onClick={onRetry}>Retry</button> : null}
      {engine ? <span className="statusbar__segment">{engine}</span> : null}
      {workspace && (workspace.revision > 0 || workspace.proposal?.status === 'pending') ? (
        <span className="statusbar__segment">
          {workspace.units} · Rev {workspace.revision}
          {workspace.proposal?.status === 'pending' ? ' · proposal awaiting approval' : ''}
        </span>
      ) : null}
      {selectionCount > 0 ? <span className="statusbar__segment">{selectionCount} selected</span> : null}
      {cadReady !== undefined ? <Tooltip label={details}><span className="statusbar__segment" tabIndex={0}
        aria-label={`Backend details. ${cadReady ? 'CAD ready' : 'CAD unavailable'}`}>
        {cadReady ? 'CAD ready' : 'CAD unavailable'}
      </span></Tooltip> : null}
      {hasSolverProbe ? (
        <span className="statusbar__segment">
          <Tooltip label={feaTooltip}>
            <button
              type="button"
              className="statusbar__connection"
              onClick={onOpenCadTools ?? onOpenConnection}
              aria-label={`Analysis solver status. ${feaReady ? 'FEA ready' : 'FEA unavailable'}`}
            >
              <span>{feaReady ? 'FEA ready' : 'FEA unavailable'}</span>
            </button>
          </Tooltip>
        </span>
      ) : null}
      {connectorList.length > 0 ? (
        <span className="statusbar__segment">
          <Tooltip label={connectorTooltip}>
            <button
              type="button"
              className="statusbar__connection"
              onClick={onOpenCadTools ?? onOpenConnection}
              aria-label={`${connectorList.length} CAD and CAE connectors configured. Open CAD & Analysis settings`}
            >
              <span>{`${formatCount(connectorList.length)} connectors`}</span>
            </button>
          </Tooltip>
        </span>
      ) : null}
      <span className="statusbar__spacer" />
      <span className="statusbar__segment statusbar__builds">
        {activeAnalysisRun ? `Solving ${activeAnalysisRun.label}…` : null}
        {activeAnalysisRun && (turnActive || runningBuildCount > 0 || designCount > 0) ? ' · ' : null}
        {turnActive ? 'Agent turn active' : null}
        {turnActive && runningBuildCount > 0 ? ' · ' : null}
        {runningBuildCount > 0 ? `${formatCount(runningBuildCount)} ${runningBuildCount === 1 ? 'build' : 'builds'} running` : null}
        {runningBuildCount > 0 && designCount > 0 ? ' · ' : null}
        {designCount > 0 ? `${formatCount(designCount)} ${designCount === 1 ? 'design' : 'designs'} loaded` : null}
      </span>
      <Tooltip label="No telemetry. Messages leave this device only with your permission.">
        <span className="statusbar__lock" tabIndex={0} aria-label="No telemetry"><Lock size={12} strokeWidth={1.5} aria-hidden="true" /></span>
      </Tooltip>
    </footer>
  );
}
