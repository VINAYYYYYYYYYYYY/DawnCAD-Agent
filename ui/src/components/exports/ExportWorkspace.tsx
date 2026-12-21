import type { ReactNode } from 'react';
import { Download, ExternalLink, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';

import type { DesignResult } from '../../api/types';
import { formatApiError } from '../../api/errors';
import type { ArtifactKind, ExportFormat } from '../../lib/ids';
import { formatBytes, formatMeasuredBy } from '../../lib/format';
import { shortId } from '../../lib/ids';
import { Button } from '../shared/Button';
import { CopyButton } from '../shared/CopyButton';
import { Dialog } from '../shared/Dialog';
import { EmptyState } from '../shared/EmptyState';
import { KeyHint } from '../shared/KeyHint';
import { DigestCopyButton } from './DigestCopyButton';
import type { ExportReceipt } from './export-types';
import { isExportReceipt } from './export-types';
import { buildArtifactRows } from '../result/result-model';
import '../../styles/result.css';

export type { ExportReceipt } from './export-types';
export { PrimitiveExportSection } from './PrimitiveExportSection';
export type { PrimitiveExportSectionProps } from './PrimitiveExportSection';

export interface ExportDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  design: DesignResult | null;
  stepAvailable: boolean;
  onExport(format: ExportFormat): void;
  exporting: ExportFormat | null;
  error: string | null;
}

export interface ExportWorkspaceProps extends Omit<ExportDialogProps, 'onExport'> {
  /**
   * The same callback as `ExportDialogProps.onExport`, optionally returning the
   * receipt the integration read from the response. Returning void keeps the
   * frozen App behaviour.
   */
  onExport(format: ExportFormat): void | ExportReceipt | Promise<void | ExportReceipt>;
  /** A receipt the app already parsed from the export response. */
  receipt?: ExportReceipt | null | undefined;
  /** The format the Files tab asked for when it opened the dialog. */
  initialFormat?: ExportFormat | undefined;
  onDownloadArtifact?: ((kind: ArtifactKind) => void) | undefined;
  downloadingArtifact?: ArtifactKind | null | undefined;
  artifactError?: string | null | undefined;
  /** Optional primitive export block, normally `PrimitiveExportSection`. */
  primitive?: ReactNode;
}

function Receipt({
  receipt,
  onDownloadArtifact,
  downloadingArtifact,
  artifactError,
}: {
  receipt: ExportReceipt;
  onDownloadArtifact?: ((kind: ArtifactKind) => void) | undefined;
  downloadingArtifact: ArtifactKind | null;
  artifactError: string | null;
}) {
  const artifactKind = receipt.artifactKind;
  const knownKind =
    artifactKind === 'script' ||
    artifactKind === 'step' ||
    artifactKind === 'fcstd' ||
    artifactKind === 'stl'
      ? artifactKind
      : null;
  return (
    <section className="export-receipt" aria-labelledby="export-receipt-heading" role="status">
      <div className="panel-section-title" id="export-receipt-heading">
        Receipt
      </div>
      <div className="export-receipt__line">
        <span className="mono">{receipt.filename}</span>
        <span aria-hidden="true">·</span>
        <span className="mono">{formatBytes(receipt.byteLength)}</span>
      </div>
      <div className="export-receipt__digest">
        <span className="export-receipt__digest-label">SHA-256</span>
        <span className="mono" title={receipt.digest ?? undefined}>
          {receipt.digest ?? '—'}
        </span>
        {receipt.digest ? (
          <CopyButton value={receipt.digest} label="SHA-256" toastMessage="Copied SHA-256" />
        ) : null}
      </div>
      {!receipt.digest ? (
        <p className="export-receipt__note">
          {receipt.digestNote ?? 'The backend did not send x-studio-digest.'}
        </p>
      ) : null}
      <div className="export-receipt__meta mono-small">
        {receipt.format.toUpperCase()}
        {receipt.designId ? ` · ${shortId(receipt.designId)}` : ''}
        {receipt.artifactKind ? ` · artifact ${receipt.artifactKind}` : ''}
        {receipt.handoff ? ` · hand-off ${receipt.handoff}` : ''}
      </div>
      {artifactError ? (
        <div className="notice notice--error" role="alert">
          <span>{artifactError}</span>
        </div>
      ) : null}
      {onDownloadArtifact ? (
        <Button
          size="sm"
          variant="ghost"
          leadingIcon={<Download size={12} strokeWidth={1.5} aria-hidden="true" />}
          loading={knownKind !== null && downloadingArtifact === knownKind}
          onClick={() => {
            if (knownKind) onDownloadArtifact(knownKind);
          }}
          disabled={
            knownKind === null ||
            (downloadingArtifact !== null && downloadingArtifact !== knownKind)
          }
        >
          Download artifact
        </Button>
      ) : null}
    </section>
  );
}

/** The export dialog: real response values, no optimistic success (SPEC §5.8). */
export function ExportWorkspace({
  open,
  onOpenChange,
  design,
  stepAvailable,
  onExport,
  exporting,
  error,
  receipt = null,
  initialFormat = 'step',
  onDownloadArtifact,
  downloadingArtifact = null,
  artifactError = null,
  primitive,
}: ExportWorkspaceProps) {
  const [format, setFormat] = useState<ExportFormat>('step');
  const [pending, setPending] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [localReceipt, setLocalReceipt] = useState<ExportReceipt | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [lastFormat, setLastFormat] = useState<ExportFormat>('step');

  useEffect(() => {
    if (!open) return;
    setFormat(initialFormat);
    setConfirmed(false);
    setLocalReceipt(null);
    setLocalError(null);
  }, [open, initialFormat, design?.design_id]);

  const busy = exporting !== null || pending;
  const currentReceipt = localReceipt ?? receipt;
  const currentError = localError ?? error;
  const stepBlocked = !stepAvailable;
  const missingGeometry = design !== null && design.view.triangle_count === 0;
  const canExport = design !== null && !busy && !missingGeometry && (design.verified || confirmed) && !(format === 'step' && stepBlocked);

  async function startExport(next: ExportFormat): Promise<void> {
    setLastFormat(next);
    setLocalReceipt(null);
    setLocalError(null);
    setPending(true);
    try {
      const result = await onExport(next);
      if (isExportReceipt(result)) setLocalReceipt(result);
    } catch (reason) {
      setLocalError(formatApiError(reason));
    } finally {
      setPending(false);
    }
  }

  const artifacts = design ? buildArtifactRows(design, {}) : [];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
      title="Export"
      description="The backend writes the file; this dialog shows exactly what it reported."
      className="export-workspace"
      width={560}
      showClose={!busy}
      footer={
        <div className="export-workspace__footer">
          <span className="export-workspace__esc">
            <KeyHint keys="escape" />
          </span>
          <Button variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </div>
      }
    >
      <div className="export-workspace__body">
        {design ? (
          <section className="export-workspace__design" aria-labelledby="export-design-heading">
            <div className="panel-section-title" id="export-design-heading">
              Active design
            </div>
            <div className="export-workspace__design-name">{design.label}</div>
            <div className="export-workspace__design-meta mono-small">
              <span title={design.design_id}>{shortId(design.design_id)}</span>
              <span aria-hidden="true">·</span>
              <span>{formatMeasuredBy(design.measured_by, design.provider_version)}</span>
            </div>

            <div className="export-workspace__chips">
              {artifacts.map((artifact) => (
                <div className="export-chip" key={`${artifact.kind}-${artifact.digest}`}>
                  <span className="export-chip__name">{artifact.name}</span>
                  <span className="export-chip__digest mono" title={artifact.digest}>
                    {shortId(artifact.digest)}
                  </span>
                  <DigestCopyButton value={artifact.digest} label={`${artifact.name} digest`} />
                  {onDownloadArtifact ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      leadingIcon={<Download size={12} strokeWidth={1.5} aria-hidden="true" />}
                      loading={downloadingArtifact === artifact.kind}
                      disabled={
                        downloadingArtifact !== null && downloadingArtifact !== artifact.kind
                      }
                      onClick={() => onDownloadArtifact(artifact.kind)}
                    >
                      Download
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>

            {artifactError ? (
              <div className="notice notice--error" role="alert">
                <span>{artifactError}</span>
              </div>
            ) : null}

            <div className="stack" aria-label="Export validation">
              <div>Format: {format.toUpperCase()} · Scope: whole design · Units: mm</div>
              {missingGeometry ? <div className="notice notice--error">Missing display geometry. Export is unavailable.</div> : null}
              {format === 'stl' ? <div className="notice notice--warning">STL is tessellated and loses exact solid geometry. Tessellation options are not exposed by this export API.</div> : null}
              {[...design.warnings, ...design.view.warnings].map((warning, index) => <div className="notice notice--warning" key={index}>Build warning: {warning}</div>)}
              {!design.verified ? <label><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /> I understand this design is unverified and want to export it.</label> : null}
            </div>

            <div className="export-workspace__format">
              <div className="result-segmented" role="radiogroup" aria-label="Export format">
                <button
                  type="button"
                  role="radio"
                  aria-checked={format === 'step'}
                  className="result-segmented__option"
                  data-active={format === 'step' ? 'true' : 'false'}
                  disabled={busy || stepBlocked}
                  onClick={() => setFormat('step')}
                >
                  STEP
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={format === 'stl'}
                  className="result-segmented__option"
                  data-active={format === 'stl' ? 'true' : 'false'}
                  disabled={busy}
                  onClick={() => setFormat('stl')}
                >
                  STL
                </button>
              </div>
              <Button
                variant="primary"
                loading={busy}
                disabled={!canExport}
                autoFocus
                title={
                  format === 'step' && stepBlocked
                    ? 'This backend does not report STEP export availability'
                    : undefined
                }
                onClick={() => void startExport(format)}
              >
                Export design
              </Button>
            </div>

            {stepBlocked ? (
              <p className="composer-note">
                This backend does not report STEP export availability. STEP is disabled; STL is
                still offered.
              </p>
            ) : null}
          </section>
        ) : primitive ? (
          <section className="export-workspace__no-design" aria-labelledby="export-design-heading">
            <div className="panel-section-title" id="export-design-heading">
              Primitive
            </div>
            <p className="export-workspace__receipt-hint">
              No design is active. This dialog writes a neutral file for the primitive parameters
              only.
            </p>
          </section>
        ) : (
          <section className="export-workspace__no-design">
            <EmptyState
              title="Nothing to export"
              description="Open a design first; export writes the provider's own STEP or STL bytes."
            />
          </section>
        )}

        {currentError ? (
          <div className="notice notice--error export-workspace__error" role="alert">
            <span>{currentError}</span>
            {design ? (
              <Button size="sm" onClick={() => void startExport(lastFormat)} disabled={!canExport}>
                Retry
              </Button>
            ) : null}
          </div>
        ) : null}

        {currentReceipt && !busy && !currentError ? (
          <Receipt
            receipt={currentReceipt}
            onDownloadArtifact={onDownloadArtifact}
            downloadingArtifact={downloadingArtifact}
            artifactError={null}
          />
        ) : design ? (
          <p className="export-workspace__receipt-hint">
            A receipt appears here after the backend writes the file: filename, byte count and the
            reported SHA-256. A missing digest is shown as —, never filled in.
          </p>
        ) : null}

        {primitive ? (
          design ? (
            <details className="export-workspace__disclosure">
              <summary>Export the primitive instead</summary>
              <div className="export-workspace__primitive">{primitive}</div>
            </details>
          ) : (
            <div className="export-workspace__primitive">{primitive}</div>
          )
        ) : null}

        <div className="export-workspace__facts mono-small">
          <ShieldCheck size={12} strokeWidth={1.5} aria-hidden="true" />
          <span>
            {design
              ? format === 'step'
                ? 'STEP is the provider’s stored file; Dawn CAD does not rebuild it.'
                : 'STL is generated by Dawn CAD from the reported display triangulation, not by the CAD provider.'
              : 'Primitive export is written by the local backend; no CAD provider is involved.'}
          </span>
          {design?.artifacts.native_kind ? (
            <>
              <span aria-hidden="true">·</span>
              <span>native {design.artifacts.native_kind}</span>
            </>
          ) : null}
          <span aria-hidden="true">·</span>
          <span className="export-workspace__handoff">
            <ExternalLink size={11} strokeWidth={1.5} aria-hidden="true" />
            hand-off never launches the CAD tool
          </span>
        </div>
      </div>
    </Dialog>
  );
}
