import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  Factory,
  FileCode2,
  Layers,
  MessageSquare,
  PanelRight,
  Plug,
  RotateCw,
  X,
  XCircle,
} from 'lucide-react';

import type { AnalysisSolverRecord } from '../../api/analysis';
import { getArtifact } from '../../api/design';
import { formatApiError } from '../../api/errors';
import { exportDesign } from '../../api/export';
import type { DesignCheck, DesignResult, IntegrationRecord } from '../../api/types';
import { expectedArtifactDigest, verifyBytesDigest } from '../../lib/artifact-integrity';
import { downloadBytes, extensionForKind } from '../../lib/download';
import {
  EM_DASH,
  formatBytes,
  formatCheckStatus,
  formatCheckValue,
  formatCount,
  formatDimensions,
  formatDuration,
  measuredByValue,
  formatNumber,
  formatTimestamp,
} from '../../lib/format';
import { shortId } from '../../lib/ids';
import type { ArtifactKind, ExportFormat } from '../../lib/ids';
import { BUILD_STATUS_LABELS } from '../../state/journal';
import type { BuildRow, BuildStatus } from '../../state/journal';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { IconButton } from '../shared/IconButton';
import { Select } from '../shared/Select';
import { toastError, toastSuccess } from '../shared/Toast';
import {
  artifactDigestsForDesign,
  buildArtifactsOf,
  buildChecksText,
  buildDurationMs,
  buildLabelOf,
  buildProviderOf,
  buildProviderVersionOf,
  buildStatusEvidence,
  formatBuildEventTime,
} from './buildFilters';
import { copyReportedText } from './clipboard';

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

const STATUS_ICON = {
  building: RotateCw,
  verified: CheckCircle2,
  checks_failed: AlertTriangle,
  unverified: AlertTriangle,
  rejected: XCircle,
  build_failed: XCircle,
  cancelled: XCircle,
  unknown: AlertTriangle,
} as const;

interface DrawerArtifact {
  kind: ArtifactKind;
  digest: string;
  sizeBytes: number | null;
}

export interface BuildDetailDrawerProps {
  row: BuildRow;
  design: DesignResult | null;
  linkedToConversation: boolean;
  analysisSolvers?: readonly AnalysisSolverRecord[] | undefined;
  integrations?: readonly IntegrationRecord[] | undefined;
  onOpenPanel(): void;
  onOpenConversation(): void;
  onAnalyze?: (() => void) | undefined;
  onOpenDrawing?: (() => void) | undefined;
  onExportDesign?: ((format: ExportFormat) => void) | undefined;
  onClose(): void;
}

function slugifyPartName(label: string | null, designId: string): string {
  const base = (label ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return base.length > 0 ? base : `dawn-cad-${shortId(designId)}`;
}

function connectorFormatFor(integration: IntegrationRecord): ExportFormat {
  return integration.capabilities.includes('step') ? 'step' : 'stl';
}

function checkTone(check: DesignCheck): 'success' | 'danger' | 'neutral' {
  if (check.status === 'passed') return 'success';
  if (check.status === 'failed') return 'danger';
  return 'neutral';
}

function measuredRows(design: DesignResult) {
  const measured = design.measured;
  const size = measured.size_mm ?? null;
  return [
    {
      label: 'Volume',
      value: measured.volume_mm3 === null ? EM_DASH : `${formatNumber(measured.volume_mm3)} mm³`,
    },
    {
      label: 'Surface area',
      value:
        measured.surface_area_mm2 === null
          ? EM_DASH
          : `${formatNumber(measured.surface_area_mm2)} mm²`,
    },
    { label: 'Envelope', value: formatDimensions(size) },
    {
      label: 'Solids',
      value: measured.solid_count === null ? EM_DASH : formatCount(measured.solid_count),
    },
    {
      label: 'Valid',
      value: measured.valid === null ? EM_DASH : measured.valid ? 'yes' : 'no',
    },
    {
      label: 'Mass',
      value: measured.mass_g === null ? EM_DASH : `${formatNumber(measured.mass_g)} g`,
    },
  ];
}

/** The part workbench drawer: engineering plug-ins, geometry, artifacts, and build history. */
export function BuildDetailDrawer({
  row,
  design,
  linkedToConversation,
  analysisSolvers = [],
  integrations = [],
  onOpenPanel,
  onOpenConversation,
  onAnalyze,
  onOpenDrawing,
  onExportDesign,
  onClose,
}: BuildDetailDrawerProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [downloading, setDownloading] = useState<ArtifactKind | null>(null);
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [artifactError, setArtifactError] = useState<string | null>(null);
  const [pluginError, setPluginError] = useState<string | null>(null);
  const [selectedConnectorId, setSelectedConnectorId] = useState<string>(
    () =>
      integrations.find((item) => item.category === 'analysis')?.id ??
      integrations[0]?.id ??
      '',
  );
  const label = buildLabelOf(row);

  useEffect(() => {
    if (integrations.length === 0) return;
    if (integrations.some((item) => item.id === selectedConnectorId)) return;
    setSelectedConnectorId(
      integrations.find((item) => item.category === 'analysis')?.id ??
        integrations[0]?.id ??
        '',
    );
  }, [integrations, selectedConnectorId]);

  const selectedConnector =
    integrations.find((item) => item.id === selectedConnectorId) ?? integrations[0] ?? null;
  const availableSolvers = analysisSolvers.filter((solver) => solver.available);
  const feaReady = availableSolvers.length > 0;
  const connectorOptions = useMemo(
    () =>
      [...integrations]
        .sort((left, right) => {
          if (left.category === right.category) return left.name.localeCompare(right.name);
          return left.category === 'analysis' ? -1 : 1;
        })
        .map((item) => ({
          value: item.id,
          label: `${item.category === 'analysis' ? 'CAE' : 'CAD'} · ${item.name}`,
        })),
    [integrations],
  );

  const artifacts = useMemo<DrawerArtifact[]>(() => {
    const fromJournal = buildArtifactsOf(row);
    if (fromJournal.length > 0) return fromJournal;
    if (!design) return [];
    return artifactDigestsForDesign(design.artifacts).map((artifact) => ({
      ...artifact,
      sizeBytes: null,
    }));
  }, [row, design]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const status = row.status;
  const duration = formatDuration(buildDurationMs(row));

  const download = async (artifact: DrawerArtifact): Promise<void> => {
    setDownloading(artifact.kind);
    setArtifactError(null);
    try {
      const response = await getArtifact(row.designId, artifact.kind);
      verifyBytesDigest({
        bytes: response.bytes,
        headerDigest: response.digest,
        expectedDigest: expectedArtifactDigest(design ?? null, row.events, artifact.kind),
        label: `${artifact.kind} artifact`,
      });
      const fallback = `dawn-cad-studio-${shortId(row.designId)}.${extensionForKind(artifact.kind)}`;
      const filename = response.filename || fallback;
      downloadBytes(
        response.bytes,
        filename,
        response.contentType ?? 'application/octet-stream',
      );
      toastSuccess(`Saved ${filename} · ${formatBytes(response.bytes.length)}`);
    } catch (error) {
      const message = formatApiError(error);
      setArtifactError(`${artifact.kind}: ${message}`);
      toastError('Download failed', message);
    } finally {
      setDownloading(null);
    }
  };

  const exportForDestination = async (
    key: string,
    format: ExportFormat,
    suffix: string,
    destinationLabel: string,
  ): Promise<void> => {
    setExportingKey(key);
    setPluginError(null);
    try {
      const response = await exportDesign(row.designId, format);
      const filename = `${slugifyPartName(label, row.designId)}-${suffix}.${format}`;
      downloadBytes(
        response.bytes,
        filename,
        response.contentType ?? 'application/octet-stream',
      );
      toastSuccess(
        `Exported ${filename} for ${destinationLabel} · ${formatBytes(response.bytes.length)}`,
      );
    } catch (error) {
      const message = formatApiError(error);
      setPluginError(`${destinationLabel}: ${message}`);
      toastError('Export failed', message);
    } finally {
      setExportingKey(null);
    }
  };

  return (
    <aside
      className="builds-drawer"
      role="region"
      aria-label={`Build details for ${label ?? row.designId}`}
      tabIndex={-1}
    >
      <header className="builds-drawer__header">
        <div className="builds-drawer__heading">
          <div className="builds-drawer__title" title={label ?? undefined}>
            {label ?? EM_DASH}
          </div>
          <button
            type="button"
            className="builds-drawer__id"
            title={row.designId}
            onClick={() => void copyReportedText(row.designId, 'design ID')}
          >
            <span className="mono">{shortId(row.designId)}</span>
            <Copy size={12} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
        <IconButton ref={closeRef} label="Close build details" icon={X} size="sm" onClick={onClose} />
      </header>

      <div className="builds-drawer__body">
        <div className="builds-drawer__statusline">
          <Badge
            tone={STATUS_TONE[status]}
            icon={STATUS_ICON[status]}
            title={buildStatusEvidence(row)}
          >
            {status === 'unknown' ? EM_DASH : BUILD_STATUS_LABELS[status]}
          </Badge>
          <span className="builds-drawer__duration">
            {buildProviderOf(row) ?? EM_DASH}
            {buildProviderVersionOf(row) ? ` ${buildProviderVersionOf(row)}` : ''}
          </span>
        </div>

        <section className="builds-drawer__section" aria-labelledby="build-plugins-heading">
          <h2 className="builds-drawer__section-title" id="build-plugins-heading">
            Engineering plug-ins
          </h2>
          <div className="builds-plugin-stack">
            <div className="builds-plugin-card">
              <div className="builds-plugin-card__head">
                <span className="builds-plugin-card__title">
                  <Activity size={14} strokeWidth={1.6} aria-hidden="true" />
                  Structural FEA
                </span>
                <span className="builds-plugin-card__meta mono-small">
                  {analysisSolvers.length === 0
                    ? 'CalculiX + Gmsh'
                    : feaReady
                      ? 'CalculiX ready'
                      : 'Solver unavailable'}
                </span>
              </div>
              <p className="builds-plugin-card__desc">
                Run static Von Mises stress, displacement, and safety-factor analysis and feed
                results back into chat for closed-loop redesigns.
              </p>
              <Button
                size="sm"
                variant="secondary"
                leadingIcon={<Activity size={13} strokeWidth={1.6} />}
                onClick={onAnalyze ?? onOpenPanel}
              >
                Open FEA analysis
              </Button>
            </div>

            {integrations.length > 0 && selectedConnector ? (
              <div className="builds-plugin-card">
                <div className="builds-plugin-card__head">
                  <span className="builds-plugin-card__title">
                    <Plug size={14} strokeWidth={1.6} aria-hidden="true" />
                    CAD &amp; CAE connectors
                  </span>
                  <span className="builds-plugin-card__meta mono-small">
                    {selectedConnector.capabilities.map((cap) => cap.toUpperCase()).join(' · ')}
                  </span>
                </div>
                <Select
                  ariaLabel="Target CAD or CAE connector"
                  value={selectedConnector.id}
                  onValueChange={setSelectedConnectorId}
                  options={connectorOptions}
                  placeholder="Choose a connector"
                />
                <p className="builds-plugin-card__desc">{selectedConnector.notes}</p>
                <Button
                  size="sm"
                  variant="secondary"
                  leadingIcon={<Download size={13} strokeWidth={1.6} />}
                  loading={exportingKey === `connector:${selectedConnector.id}`}
                  disabled={exportingKey !== null && exportingKey !== `connector:${selectedConnector.id}`}
                  onClick={() =>
                    void exportForDestination(
                      `connector:${selectedConnector.id}`,
                      connectorFormatFor(selectedConnector),
                      selectedConnector.id,
                      selectedConnector.name,
                    )
                  }
                >
                  Export {connectorFormatFor(selectedConnector).toUpperCase()} for{' '}
                  {selectedConnector.name}
                </Button>
              </div>
            ) : null}

            <div className="builds-plugin-card">
              <div className="builds-plugin-card__head">
                <span className="builds-plugin-card__title">
                  <Factory size={14} strokeWidth={1.6} aria-hidden="true" />
                  Fabrication &amp; shop hand-off
                </span>
                <span className="builds-plugin-card__meta mono-small">CNC · 3D print · 2D</span>
              </div>
              <p className="builds-plugin-card__desc">
                Export verified geometry packages ready for CNC machine shops, additive fabs
                (Xometry, Protolabs, SendCutSend), or 2D drawings.
              </p>
              <div className="builds-fab-actions">
                <Button
                  size="sm"
                  variant="secondary"
                  leadingIcon={<Download size={13} strokeWidth={1.6} />}
                  loading={exportingKey === 'fab:step'}
                  disabled={exportingKey !== null && exportingKey !== 'fab:step'}
                  onClick={() => {
                    if (onExportDesign) onExportDesign('step');
                    else void exportForDestination('fab:step', 'step', 'cnc-fab', 'CNC / Machining');
                  }}
                >
                  CNC (.STEP)
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  leadingIcon={<Layers size={13} strokeWidth={1.6} />}
                  loading={exportingKey === 'fab:stl'}
                  disabled={exportingKey !== null && exportingKey !== 'fab:stl'}
                  onClick={() => {
                    if (onExportDesign) onExportDesign('stl');
                    else void exportForDestination('fab:stl', 'stl', '3d-print', '3D Print / Fab');
                  }}
                >
                  3D Print (.STL)
                </Button>
                {onOpenDrawing ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    leadingIcon={<FileCode2 size={13} strokeWidth={1.6} />}
                    onClick={onOpenDrawing}
                  >
                    2D Drawing
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
          {pluginError ? (
            <p className="builds-drawer__error" role="alert">
              {pluginError}
            </p>
          ) : null}
        </section>

        <section className="builds-drawer__section" aria-labelledby="build-measured-heading">
          <h2 className="builds-drawer__section-title" id="build-measured-heading">
            Geometry &amp; specs
          </h2>
          {design ? (
            <dl className="fact-list">
              {measuredRows(design).map((item) => (
                <div className="fact-row" key={item.label}>
                  <dt>{item.label}</dt>
                  <dd>{item.value}</dd>
                </div>
              ))}
              {design.material ? (
                <div className="fact-row">
                  <dt>Material</dt>
                  <dd>{design.material}</dd>
                </div>
              ) : null}
              <div className="fact-row">
                <dt>Measured by</dt>
                <dd>{measuredByValue(design.measured_by, design.provider_version)}</dd>
              </div>
            </dl>
          ) : (
            <p className="builds-drawer__muted">
              Geometry specs load automatically once the design is fetched in this session.
            </p>
          )}
        </section>

        <section className="builds-drawer__section" aria-labelledby="build-checks-heading">
          <h2 className="builds-drawer__section-title" id="build-checks-heading">
            Checks
          </h2>
          {design && design.checks.length > 0 ? (
            <table className="data-table builds-checks">
              <caption className="visually-hidden">Checks reported for this design</caption>
              <thead>
                <tr>
                  <th scope="col">Check</th>
                  <th scope="col">Status</th>
                  <th scope="col">Expected</th>
                  <th scope="col">Measured</th>
                </tr>
              </thead>
              <tbody>
                {design.checks.map((check) => (
                  <tr key={check.id}>
                    <td>{check.label}</td>
                    <td>
                      <Badge tone={checkTone(check)}>{formatCheckStatus(check.status)}</Badge>
                    </td>
                    <td className="mono">{formatCheckValue(check.expected, check.unit)}</td>
                    <td className="mono">{formatCheckValue(check.measured, check.unit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="builds-drawer__muted">
              {row.checksTotal === null
                ? 'No checks were reported for this build.'
                : `${buildChecksText(row)} reported by the journal; the client did not receive the design result.`}
            </p>
          )}
        </section>

        <section className="builds-drawer__section" aria-labelledby="build-artifacts-heading">
          <h2 className="builds-drawer__section-title" id="build-artifacts-heading">
            Artifacts
          </h2>
          {artifacts.length === 0 ? (
            <p className="builds-drawer__muted">
              No artifact was reported for this build. Nothing is guessed from a missing list.
            </p>
          ) : (
            <ul className="builds-artifacts">
              {artifacts.map((artifact) => (
                <li className="builds-artifact" key={artifact.kind}>
                  <div className="builds-artifact__main">
                    <div className="builds-artifact__name">
                      {artifact.kind}
                      <span className="mono-small" title={artifact.digest}>
                        {shortId(artifact.digest)}
                      </span>
                    </div>
                    <div className="builds-artifact__meta">
                      {formatBytes(artifact.sizeBytes)}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    leadingIcon={<Download size={14} strokeWidth={1.5} />}
                    loading={downloading === artifact.kind}
                    disabled={downloading !== null && downloading !== artifact.kind}
                    onClick={() => void download(artifact)}
                  >
                    Download
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {artifactError ? (
            <p className="builds-drawer__error" role="alert">
              {artifactError}
            </p>
          ) : null}
        </section>

        {design && design.warnings.length > 0 ? (
          <section className="builds-drawer__section" aria-labelledby="build-warnings-heading">
            <h2 className="builds-drawer__section-title" id="build-warnings-heading">
              Warnings
            </h2>
            <ul className="builds-warnings">
              {design.warnings.map((warning, index) => (
                <li key={`${warning}-${index}`} className="builds-warning">
                  <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
                  <span>{warning}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <details className="builds-drawer__disclosure">
          <summary>
            Build history &amp; audit trail ({formatCount(row.events.length)} events · {duration})
          </summary>
          <div className="builds-drawer__disclosure-body">
            <dl className="fact-list">
              <div className="fact-row">
                <dt>Provider</dt>
                <dd>{buildProviderOf(row) ?? EM_DASH}</dd>
              </div>
              <div className="fact-row">
                <dt>Provider version</dt>
                <dd>{buildProviderVersionOf(row) ?? EM_DASH}</dd>
              </div>
              <div className="fact-row">
                <dt>Checks</dt>
                <dd>{buildChecksText(row)}</dd>
              </div>
              <div className="fact-row">
                <dt>Started</dt>
                <dd title={row.startedAt ?? undefined}>{formatTimestamp(row.startedAt)}</dd>
              </div>
              <div className="fact-row">
                <dt>Completed</dt>
                <dd title={row.endedAt ?? undefined}>{formatTimestamp(row.endedAt)}</dd>
              </div>
              <div className="fact-row">
                <dt>Build time</dt>
                <dd>{duration} total</dd>
              </div>
            </dl>
            <ol className="builds-timeline">
              {row.events.map((event) => (
                <li className="builds-timeline__item" key={event.sequence}>
                  <span className="builds-timeline__dot" aria-hidden="true" />
                  <div className="builds-timeline__content">
                    <div className="builds-timeline__head">
                      <span className="mono">{event.event_type}</span>
                      <span className="mono-small">{formatBuildEventTime(event.occurred_at)}</span>
                    </div>
                    <div className="builds-timeline__meta">
                      <span>event {formatCount(event.sequence)}</span>
                      <span className="mono" title={event.event_digest}>
                        {shortId(event.event_digest)}
                      </span>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </details>
      </div>

      <footer className="builds-drawer__actions">
        <Button
          variant="secondary"
          size="sm"
          disabled={!linkedToConversation}
          title={
            linkedToConversation
              ? undefined
              : 'This build is not linked to a local conversation'
          }
          leadingIcon={<MessageSquare size={14} strokeWidth={1.5} />}
          onClick={onOpenConversation}
        >
          Open in conversation
        </Button>
        <Button
          variant="secondary"
          size="sm"
          leadingIcon={<PanelRight size={14} strokeWidth={1.5} />}
          onClick={onOpenPanel}
        >
          Open panel
        </Button>
      </footer>
    </aside>
  );
}
