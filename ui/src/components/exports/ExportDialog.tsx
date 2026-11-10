import type { DesignResult } from '../../api/types';
import type { ExportFormat } from '../../lib/ids';
import { shortId } from '../../lib/ids';
import { Button } from '../shared/Button';
import { Dialog } from '../shared/Dialog';
import { EmptyState } from '../shared/EmptyState';

export interface ExportDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  design: DesignResult | null;
  stepAvailable: boolean;
  onExport(format: ExportFormat): void;
  exporting: ExportFormat | null;
  error: string | null;
}

/** Export one stored design as STEP or STL. The bytes come from the backend. */
export function ExportDialog({
  open,
  onOpenChange,
  design,
  stepAvailable,
  onExport,
  exporting,
  error,
}: ExportDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Export design"
      description={
        design
          ? `${design.label} · ${shortId(design.design_id)}`
          : 'No design is selected.'
      }
      className="export-dialog"
      footer={
        <Button variant="secondary" onClick={() => onOpenChange(false)}>
          Close
        </Button>
      }
    >
      {!design ? (
        <EmptyState
          title="Nothing to export"
          description="Open a design first; export writes the provider's own STEP or STL bytes."
        />
      ) : (
        <div className="stack">
          <div className="fact-list">
            <div className="fact-row">
              <dt>Measured by</dt>
              <dd className="mono">
                {design.measured_by}
                {design.provider_version ? ` ${design.provider_version}` : ''}
              </dd>
            </div>
            <div className="fact-row">
              <dt>STEP digest</dt>
              <dd className="mono">
                {design.artifacts.step_sha256 ? shortId(design.artifacts.step_sha256) : '—'}
              </dd>
            </div>
          </div>
          {error ? <div className="notice notice--error">{error}</div> : null}
          <div className="row">
            <Button
              variant="primary"
              loading={exporting === 'step'}
              disabled={!stepAvailable || exporting !== null}
              title={
                stepAvailable
                  ? undefined
                  : 'This backend does not report STEP export availability'
              }
              onClick={() => onExport('step')}
            >
              Export STEP
            </Button>
            <Button
              loading={exporting === 'stl'}
              disabled={exporting !== null}
              onClick={() => onExport('stl')}
            >
              Export STL
            </Button>
          </div>
          <p className="mono-small">
            The archive is written by the CAD provider, not rebuilt by Dawn CAD.
          </p>
        </div>
      )}
    </Dialog>
  );
}
