import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  MessageSquare,
  PanelRight,
  RotateCw,
  X,
  XCircle,
} from 'lucide-react';

import { getArtifact } from '../../api/design';
import { formatApiError } from '../../api/errors';
import type { DesignCheck, DesignResult } from '../../api/types';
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
import type { ArtifactKind } from '../../lib/ids';
import { BUILD_STATUS_LABELS } from '../../state/journal';
import type { BuildRow, BuildStatus } from '../../state/journal';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { IconButton } from '../shared/IconButton';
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
  onOpenPanel(): void;
  onOpenConversation(): void;
  onClose(): void;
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

/** The 360 px build detail drawer: real design fields, artifacts and timeline. */
export function BuildDetailDrawer({
  row,
  design,
  linkedToConversation,
  onOpenPanel,
  onOpenConversation,
  onClose,
}: BuildDetailDrawerProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [downloading, setDownloading] = useState<ArtifactKind | null>(null);
  const [artifactError, setArtifactError] = useState<string | null>(null);
  const label = buildLabelOf(row);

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
          <span className="builds-drawer__duration">{duration} total</span>
        </div>

        <section className="builds-drawer__section" aria-labelledby="build-facts-heading">
          <h2 className="builds-drawer__section-title" id="build-facts-heading">
            Build
          </h2>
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
              <dt>Terminal event</dt>
              <dd title={row.endedAt ?? undefined}>{formatTimestamp(row.endedAt)}</dd>
            </div>
            {design ? (
              <div className="fact-row">
                <dt>Measured by</dt>
                <dd>{measuredByValue(design.measured_by, design.provider_version)}</dd>
              </div>
            ) : null}
            {design ? (
              <div className="fact-row">
                <dt>Design state</dt>
                <dd>{design.verified ? 'verified: true' : 'verified: false'}</dd>
              </div>
            ) : null}
          </dl>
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

        <section className="builds-drawer__section" aria-labelledby="build-measured-heading">
          <h2 className="builds-drawer__section-title" id="build-measured-heading">
            Measured
          </h2>
          {design ? (
            <dl className="fact-list">
              {measuredRows(design).map((item) => (
                <div className="fact-row" key={item.label}>
                  <dt>{item.label}</dt>
                  <dd>{item.value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="builds-drawer__muted">
              The design result was not received by this client, so measured values are not
              available. The journal keeps the build events below.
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

        <section className="builds-drawer__section" aria-labelledby="build-timeline-heading">
          <h2 className="builds-drawer__section-title" id="build-timeline-heading">
            Journal timeline
          </h2>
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
        </section>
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
