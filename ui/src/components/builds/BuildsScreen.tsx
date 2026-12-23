import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Box,
  Download,
  Pause,
  Plug,
  RefreshCw,
  Search,
  ShieldQuestion,
} from 'lucide-react';

import type { AnalysisSolverRecord } from '../../api/analysis';
import type { DesignResult, IntegrationRecord, JournalEvent } from '../../api/types';
import { downloadText } from '../../lib/download';
import {
  EM_DASH,
  formatCount,
  formatDimensions,
  formatNumber,
  formatTimestamp,
  pluralize,
} from '../../lib/format';
import { shortId } from '../../lib/ids';
import type { ExportFormat } from '../../lib/ids';
import { BUILD_STATUS_LABELS, deriveBuildRows } from '../../state/journal';
import type { BuildRow, BuildStatus } from '../../state/journal';
import { AnimatedNumber } from '../shared/AnimatedNumber';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import { Input } from '../shared/Input';
import { Select } from '../shared/Select';
import { Skeleton } from '../shared/Skeleton';
import { Toggle } from '../shared/Toggle';
import { toastSuccess } from '../shared/Toast';
import { BuildDetailDrawer } from './BuildDetailDrawer';
import { MultiSelectMenu } from './MultiSelectMenu';
import {
  BUILD_STATUS_ORDER,
  buildChecksText,
  buildLabelOf,
  buildProviderLine,
  buildStatusEvidence,
  buildStatusOptions,
  buildRowsToCsv,
  deriveBuildKpis,
  filterBuildRows,
  formatBuildEventTime,
  isBuildFilterActive,
  seenBuildProviders,
} from './buildFilters';
import type { BuildDateRange, BuildFilterState } from './buildFilters';
import { copyReportedText } from './clipboard';
import '../../styles/builds.css';

export interface BuildsScreenProps {
  events: readonly JournalEvent[];
  designs: Record<string, DesignResult>;
  /** Design ids that belong to a conversation held in the local store. */
  linkedDesignIds: readonly string[];
  loading: boolean;
  error: string | null;
  pollError: string | null;
  /** Null with `design_available` absent on an older backend. */
  designAvailable: boolean | null;
  analysisSolvers?: readonly AnalysisSolverRecord[] | undefined;
  integrations?: readonly IntegrationRecord[] | undefined;
  onOpenPanel(designId: string): void;
  onOpenConversation(designId: string): void;
  onAnalyzeDesign?: ((designId: string) => void) | undefined;
  onOpenDrawing?: ((designId: string) => void) | undefined;
  onExportDesign?: ((designId: string, format: ExportFormat) => void) | undefined;
  onOpenCadSettings?: (() => void) | undefined;
  onOpenLogs(): void;
  onRefresh(): void;
  onExportCsv(): void;
}

const STATUS_TONE: Record<BuildStatus, 'success' | 'danger' | 'warning' | 'info' | 'neutral'> = {
  building: 'info',
  verified: 'success',
  checks_failed: 'danger',
  unverified: 'warning',
  rejected: 'warning',
  build_failed: 'danger',
  cancelled: 'neutral',
  unknown: 'neutral',
};

const DATE_OPTIONS = [
  { value: 'all', label: 'All dates' },
  { value: 'today', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
];

function statusWord(status: BuildStatus): string {
  return status === 'building' ? 'running' : BUILD_STATUS_LABELS[status].toLowerCase();
}

function summaryText(kpis: ReturnType<typeof deriveBuildKpis>): string {
  const parts = [`${formatCount(kpis.total)} ${pluralize(kpis.total, 'build', 'builds')}`];
  for (const status of BUILD_STATUS_ORDER) {
    const count = kpis.byStatus[status];
    if (count > 0) parts.push(`${formatCount(count)} ${statusWord(status)}`);
  }
  return parts.join(' · ');
}

function checksTone(row: BuildRow): 'success' | 'danger' | 'neutral' {
  if (row.failedChecks !== null && row.failedChecks > 0) return 'danger';
  if (row.checksTotal !== null && row.checksTotal > 0 && row.checksPassed === row.checksTotal) {
    return 'success';
  }
  return 'neutral';
}

interface FrozenBuildView {
  events: readonly JournalEvent[];
  designs: Record<string, DesignResult>;
  at: number;
}

function partSpecsSummary(design: DesignResult | undefined): string | null {
  if (!design) return null;
  const parts: string[] = [];
  if (design.measured.size_mm) {
    const envelope = formatDimensions(design.measured.size_mm);
    if (envelope !== EM_DASH) parts.push(envelope);
  }
  if (design.component_count > 1) {
    parts.push(`${formatCount(design.component_count)} parts`);
  }
  if (design.measured.mass_g !== null) {
    parts.push(`${formatNumber(design.measured.mass_g)} g`);
  } else if (design.measured.volume_mm3 !== null) {
    parts.push(`${formatNumber(design.measured.volume_mm3 / 1000)} cm³`);
  }
  if (design.material) parts.push(design.material);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** The Builds & Parts workbench screen. Rows derive from journal events and the client store. */
export function BuildsScreen(props: BuildsScreenProps) {
  const {
    events,
    designs,
    linkedDesignIds,
    loading,
    error,
    pollError,
    designAvailable,
    analysisSolvers = [],
    integrations = [],
  } = props;
  const [query, setQuery] = useState('');
  const [statuses, setStatuses] = useState<BuildStatus[]>([]);
  const [providers, setProviders] = useState<string[]>([]);
  const [range, setRange] = useState<BuildDateRange>('all');
  const [live, setLive] = useState(true);
  const [frozen, setFrozen] = useState<FrozenBuildView | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const pendingResync = useRef(false);

  const viewEvents = live || !frozen ? events : frozen.events;
  const viewDesigns = live || !frozen ? designs : frozen.designs;
  const rows = useMemo(() => deriveBuildRows(viewEvents, viewDesigns), [viewEvents, viewDesigns]);
  const filter: BuildFilterState = { query, statuses, providers, range };
  const filteredRows = filterBuildRows(rows, filter);
  const kpis = useMemo(() => deriveBuildKpis(rows), [rows]);
  const providerOptions = useMemo(() => seenBuildProviders(rows), [rows]);
  const statusOptions = useMemo(() => buildStatusOptions(rows), [rows]);
  const filterActive = isBuildFilterActive(filter);
  const linked = new Set(linkedDesignIds);
  const selectedRow = rows.find((row) => row.designId === selectedId) ?? null;
  const initialLoading = loading && rows.length === 0;
  const pausedAt = frozen ? formatBuildEventTime(new Date(frozen.at).toISOString()) : null;
  const availableSolvers = analysisSolvers.filter((solver) => solver.available);
  const cadConnectorCount = integrations.filter((item) => item.category === 'cad').length;
  const caeConnectorCount = integrations.filter((item) => item.category === 'analysis').length;

  useEffect(() => {
    if (!selectedId) return;
    if (rows.some((row) => row.designId === selectedId)) return;
    setSelectedId(null);
  }, [rows, selectedId]);

  useEffect(() => {
    if (!pendingResync.current) return;
    pendingResync.current = false;
    setFrozen({ events, designs, at: Date.now() });
  }, [events, designs]);

  const resetFilters = (): void => {
    setQuery('');
    setStatuses([]);
    setProviders([]);
    setRange('all');
  };

  const toggleLive = (next: boolean): void => {
    if (next) {
      setFrozen(null);
      setLive(true);
      return;
    }
    setFrozen({ events, designs, at: Date.now() });
    setLive(false);
  };

  const refresh = (): void => {
    if (!live) pendingResync.current = true;
    props.onRefresh();
  };

  const exportCsv = (): void => {
    if (filteredRows.length === 0) return;
    if (!filterActive && live) {
      props.onExportCsv();
      return;
    }
    downloadText(buildRowsToCsv(filteredRows), 'dawn-cad-studio-builds.csv', 'text/csv;charset=utf-8');
    toastSuccess(
      `Saved dawn-cad-studio-builds.csv · ${formatCount(filteredRows.length)} ${pluralize(
        filteredRows.length,
        'row',
        'rows',
      )}`,
    );
  };

  return (
    <div className="screen builds-screen">
      <header className="screen__header builds-header">
        <div className="screen__heading">
          <h1 className="screen__title">Builds</h1>
          <div className="screen__subline">
            {initialLoading ? (
              <span>Loading builds…</span>
            ) : (
              <span>{summaryText(kpis)}</span>
            )}
          </div>
        </div>
        <div className="screen__actions">
          <Button
            size="sm"
            leadingIcon={<RefreshCw size={14} strokeWidth={1.5} />}
            onClick={refresh}
          >
            Sync
          </Button>
          <Button
            size="sm"
            leadingIcon={<Download size={14} strokeWidth={1.5} />}
            disabled={filteredRows.length === 0}
            onClick={exportCsv}
          >
            Export CSV
          </Button>
        </div>
      </header>

      <div className="builds-toolbar">
        <div className="builds-search">
          <Search size={15} strokeWidth={1.5} aria-hidden="true" />
          <Input
            aria-label="Search builds"
            type="search"
            placeholder="Search label or ID…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setQuery('');
            }}
          />
        </div>
        <MultiSelectMenu
          ariaLabel="Status filter"
          prefix="Status"
          options={statusOptions}
          selected={statuses}
          onChange={(next) => setStatuses(next as BuildStatus[])}
          disabled={rows.length === 0}
        />
        <MultiSelectMenu
          ariaLabel="Provider filter"
          prefix="Provider"
          options={providerOptions}
          selected={providers}
          onChange={setProviders}
          disabled={providerOptions.length === 0}
        />
        <div className="builds-date-filter">
          <span className="builds-toolbar__label">Date</span>
          <Select
            value={range}
            onValueChange={(value) => setRange(value as BuildDateRange)}
            options={DATE_OPTIONS}
            placeholder="All dates"
            ariaLabel="Date filter"
          />
        </div>
        {filterActive ? (
          <Button variant="ghost" size="sm" onClick={resetFilters}>
            Reset filters
          </Button>
        ) : null}
        <span className="builds-result-count" aria-live="polite">
          {formatCount(filteredRows.length)} of {formatCount(rows.length)}
        </span>
        <span className="builds-toolbar__spacer" />
        <div className="builds-live" title="Freezes this view only; shared journal polling continues.">
          <Toggle checked={live} onCheckedChange={toggleLive} label="Live updates" />
        </div>
      </div>

      {!live && pausedAt ? (
        <div className="builds-paused" role="status">
          <Pause size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>
            Live updates off — showing the view frozen at {pausedAt}. Shared journal polling
            continues for the rest of the app. Sync refreshes this snapshot.
          </span>
        </div>
      ) : null}

      {error ? (
        <div className="notice notice--error builds-notice" role="alert">
          <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>The journal could not be read: {error}</span>
          <Button size="sm" onClick={refresh}>
            Retry
          </Button>
        </div>
      ) : null}
      {pollError && !error ? (
        <div className="notice notice--warning builds-notice" role="alert">
          <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>Live updates paused: {pollError}. The table may be stale.</span>
          <Button size="sm" onClick={refresh}>
            Retry
          </Button>
          <Button size="sm" variant="ghost" onClick={props.onOpenLogs}>
            Open logs
          </Button>
        </div>
      ) : null}
      {designAvailable === null ? (
        <div className="notice notice--info builds-notice">
          <ShieldQuestion size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>This backend does not report design availability; builds may not appear.</span>
        </div>
      ) : null}
      {designAvailable === false ? (
        <div className="notice notice--warning builds-notice" role="status">
          <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>This backend reports that design builds are not available right now.</span>
        </div>
      ) : null}

      <div className="builds-body">
        <div className="builds-main">
          {initialLoading ? (
            <Skeleton rows={6} label="Loading builds" tall />
          ) : rows.length === 0 ? (
            <EmptyState
              title="No builds yet"
              description="Ask for a part in a chat, and the build will appear here."
            />
          ) : (
            <>
              <section className="builds-kpis" aria-label="Part history and connected engineering tools">
                <div className="builds-kpi">
                  <div className="builds-kpi__label">Parts built</div>
                  <div className="builds-kpi__value">
                    <AnimatedNumber value={kpis.total} />
                  </div>
                  <div className="builds-kpi__meta">
                    {formatCount(kpis.verified)} verified
                    {kpis.failed > 0 ? ` · ${formatCount(kpis.failed)} failed` : ''}
                    {kpis.running > 0 ? ` · ${formatCount(kpis.running)} running` : ''}
                  </div>
                </div>
                <div className="builds-kpi">
                  <div className="builds-kpi__label">Analysis engine</div>
                  <div className="builds-kpi__value builds-kpi__value--text">
                    {analysisSolvers.length === 0
                      ? 'CalculiX + Gmsh'
                      : availableSolvers.length > 0
                        ? 'FEA ready'
                        : 'Unavailable'}
                  </div>
                  <div className="builds-kpi__meta">
                    {availableSolvers.length > 0
                      ? availableSolvers
                          .map((solver) =>
                            solver.version
                              ? `${solver.name} ${solver.version.replace(/\bThis is Version\s+/gi, 'v')}`
                              : solver.name,
                          )
                          .join(' · ')
                      : analysisSolvers.length > 0
                        ? 'Install CalculiX & Gmsh for local structural FEA'
                        : 'Local structural FEA & closed-loop chat feedback'}
                  </div>
                </div>
                <div className="builds-kpi">
                  <div className="builds-kpi__label">Connectors &amp; Fab</div>
                  <div className="builds-kpi__value builds-kpi__value--text">
                    {integrations.length > 0
                      ? `${formatCount(integrations.length)} tools`
                      : 'STEP · STL'}
                  </div>
                  <div className="builds-kpi__meta">
                    {integrations.length > 0
                      ? `${formatCount(cadConnectorCount)} CAD · ${formatCount(caeConnectorCount)} CAE · CNC / 3D print hand-off`
                      : 'Select any part below to run FEA, export STEP/STL, or connect tools'}
                    {props.onOpenCadSettings ? (
                      <>
                        {' · '}
                        <button
                          type="button"
                          className="builds-kpi__link"
                          onClick={props.onOpenCadSettings}
                        >
                          Configure
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              </section>

              {filteredRows.length === 0 ? (
                <EmptyState
                  title="No builds match these filters"
                  description="Clear the search or filters to see every build."
                  action={
                    <Button size="sm" onClick={resetFilters}>
                      Reset filters
                    </Button>
                  }
                />
              ) : (
                <div className="builds-table-wrap">
                  <table className="data-table builds-table">
                    <caption className="visually-hidden">
                      Part history with engineering analysis, CAD/CAE connectors, and fabrication
                      actions. Select a row to open the part workbench.
                    </caption>
                    <colgroup>
                      <col className="builds-col-time" />
                      <col />
                      <col className="builds-col-status" />
                      <col className="builds-col-provider" />
                      <col className="builds-col-checks" />
                      <col className="builds-col-actions" />
                    </colgroup>
                    <thead>
                      <tr>
                        <th scope="col">Built</th>
                        <th scope="col">Part</th>
                        <th scope="col">Status</th>
                        <th scope="col">Engine</th>
                        <th scope="col" className="builds-cell-numeric">
                          Checks
                        </th>
                        <th scope="col" className="builds-cell-actions">
                          Next steps
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRows.map((row) => {
                        const rowDesign = viewDesigns[row.designId];
                        const specs = partSpecsSummary(rowDesign);
                        const partLabel = buildLabelOf(row) ?? shortId(row.designId);
                        return (
                          <tr
                            key={row.designId}
                            className="builds-row"
                            data-selected={selectedId === row.designId ? 'true' : 'false'}
                            tabIndex={0}
                            aria-label={`Open details for ${partLabel}`}
                            onClick={() => setSelectedId(row.designId)}
                            onKeyDown={(event) => {
                              if (event.target !== event.currentTarget) return;
                              if (event.key !== 'Enter' && event.key !== ' ') return;
                              event.preventDefault();
                              setSelectedId(row.designId);
                            }}
                          >
                            <td className="mono" title={row.startedAt ?? undefined}>
                              {formatTimestamp(row.startedAt)}
                            </td>
                            <td>
                              <div className="builds-design">
                                <span className="builds-design__label">
                                  {buildLabelOf(row) ?? EM_DASH}
                                </span>
                                <span className="builds-design__subline">
                                  <button
                                    type="button"
                                    className="builds-id-copy"
                                    title={`Copy design ID ${row.designId}`}
                                    aria-label={`Copy design ID ${shortId(row.designId)}`}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      void copyReportedText(row.designId, 'design ID');
                                    }}
                                  >
                                    {shortId(row.designId)}
                                  </button>
                                  {specs ? (
                                    <span className="builds-design__specs mono-small">{specs}</span>
                                  ) : null}
                                </span>
                              </div>
                            </td>
                            <td>
                              <span
                                className="builds-status"
                                data-tone={STATUS_TONE[row.status]}
                                title={buildStatusEvidence(row)}
                              >
                                <span className="builds-status__dot" aria-hidden="true" />
                                <span>
                                  {row.status === 'unknown'
                                    ? EM_DASH
                                    : BUILD_STATUS_LABELS[row.status]}
                                </span>
                              </span>
                            </td>
                            <td className="mono builds-provider" title={buildProviderLine(row)}>
                              {buildProviderLine(row)}
                            </td>
                            <td className="mono builds-cell-numeric">
                              <span data-tone={checksTone(row)}>{buildChecksText(row)}</span>
                            </td>
                            <td className="builds-cell-actions">
                              <div
                                className="builds-row-actions"
                                onClick={(event) => event.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  className="builds-action-btn"
                                  title="Run structural FEA (CalculiX + Gmsh)"
                                  aria-label={`Analyze ${partLabel}`}
                                  onClick={() => {
                                    if (props.onAnalyzeDesign) props.onAnalyzeDesign(row.designId);
                                    else setSelectedId(row.designId);
                                  }}
                                >
                                  <Activity size={12} strokeWidth={1.6} aria-hidden="true" />
                                  <span>Analyze</span>
                                </button>
                                <button
                                  type="button"
                                  className="builds-action-btn"
                                  title="Connect CAD/CAE tools or export for fabrication"
                                  aria-label={`Connect or export ${partLabel}`}
                                  onClick={() => setSelectedId(row.designId)}
                                >
                                  <Plug size={12} strokeWidth={1.6} aria-hidden="true" />
                                  <span>Plug-in / Fab</span>
                                </button>
                                <button
                                  type="button"
                                  className="builds-action-btn"
                                  title="Inspect 3D geometry"
                                  aria-label={`Inspect 3D ${partLabel}`}
                                  onClick={() => props.onOpenPanel(row.designId)}
                                >
                                  <Box size={12} strokeWidth={1.6} aria-hidden="true" />
                                  <span>3D</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>

        {selectedRow ? (
          <BuildDetailDrawer
            row={selectedRow}
            design={viewDesigns[selectedRow.designId] ?? null}
            linkedToConversation={linked.has(selectedRow.designId)}
            analysisSolvers={analysisSolvers}
            integrations={integrations}
            onOpenPanel={() => props.onOpenPanel(selectedRow.designId)}
            onOpenConversation={() => props.onOpenConversation(selectedRow.designId)}
            onAnalyze={
              props.onAnalyzeDesign
                ? () => props.onAnalyzeDesign?.(selectedRow.designId)
                : undefined
            }
            onOpenDrawing={
              props.onOpenDrawing
                ? () => props.onOpenDrawing?.(selectedRow.designId)
                : undefined
            }
            onExportDesign={
              props.onExportDesign
                ? (format) => props.onExportDesign?.(selectedRow.designId, format)
                : undefined
            }
            onClose={() => setSelectedId(null)}
          />
        ) : null}
      </div>
    </div>
  );
}
