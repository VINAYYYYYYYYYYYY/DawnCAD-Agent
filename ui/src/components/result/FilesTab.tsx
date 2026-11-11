import { Copy, Download } from 'lucide-react';
import { useState } from 'react';

import type { DesignResult } from '../../api/types';
import { copyText } from '../../lib/clipboard';
import { formatBytes } from '../../lib/format';
import type { ArtifactKind, ExportFormat } from '../../lib/ids';
import { shortId } from '../../lib/ids';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import { IconButton } from '../shared/IconButton';
import { toastError, toastSuccess } from '../shared/Toast';
import type { ArtifactFacts } from './result-model';
import { buildArtifactRows } from './result-model';
import { OpenFreecadButton } from './OpenFreecadButton';

export interface FilesTabProps {
  design: DesignResult;
  artifactFacts: Readonly<Record<string, ArtifactFacts>>;
  onDownloadArtifact(kind: ArtifactKind): void;
  onExport(format: ExportFormat): void;
  stepAvailable: boolean;
  downloadingArtifact?: ArtifactKind | null | undefined;
  artifactError?: string | null | undefined;
}

async function copyDigest(value: string, label: string): Promise<void> {
  try {
    await copyText(value);
    toastSuccess(`Copied ${label} digest`);
  } catch (error) {
    toastError(`Copy failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Stored artifacts, digests and the export entry point (SPEC §5.5.5). */
export function FilesTab({
  design,
  artifactFacts,
  onDownloadArtifact,
  onExport,
  stepAvailable,
  downloadingArtifact = null,
  artifactError = null,
}: FilesTabProps) {
  const [format, setFormat] = useState<ExportFormat>('step');
  const rows = buildArtifactRows(design, artifactFacts);

  return (
    <div className="result-scroll result-files">
      <section className="result-files__section" aria-labelledby="result-files-heading">
        <div className="panel-section-title" id="result-files-heading">
          Stored artifacts
        </div>
        {rows.length === 0 ? (
          <EmptyState
            title="No artifacts reported for this design."
            description="The backend did not report a downloadable artifact for this build."
          />
        ) : (
          <ul className="result-files__list">
            {rows.map((row) => (
              <li className="result-files__row" key={`${row.kind}-${row.digest}`}>
                <div className="result-files__main">
                  <div className="result-files__name">{row.name}</div>
                  <div className="result-files__meta">
                    <span className="result-files__type">{row.typeLabel}</span>
                    <span className="result-files__meta-sep" aria-hidden="true">
                      ·
                    </span>
                    <span className="mono" title={row.digest}>
                      {shortId(row.digest)}
                    </span>
                    <IconButton
                      label={`Copy ${row.name} digest`}
                      icon={Copy}
                      size="sm"
                      onClick={() => void copyDigest(row.digest, row.name)}
                    />
                    {row.sizeBytes !== null ? (
                      <>
                        <span className="result-files__meta-sep" aria-hidden="true">
                          ·
                        </span>
                        <span className="mono">{formatBytes(row.sizeBytes)}</span>
                      </>
                    ) : null}
                  </div>
                </div>
                <Button
                  size="sm"
                  leadingIcon={<Download size={12} strokeWidth={1.5} aria-hidden="true" />}
                  loading={downloadingArtifact === row.kind}
                  disabled={downloadingArtifact !== null && downloadingArtifact !== row.kind}
                  onClick={() => onDownloadArtifact(row.kind)}
                >
                  Download
                </Button>
              </li>
            ))}
          </ul>
        )}
        {artifactError ? (
          <div className="notice notice--error result-files__error" role="alert">
            <span>{artifactError}</span>
          </div>
        ) : null}
        <p className="result-files__note">
          Download re-reads the stored artifact and checks the SHA-256 of the bytes against the
          backend header and the digest the design or journal reported before the file is saved.
          Sizes are shown only when the journal reported one.
        </p>
      </section>

      <section className="result-files__section" aria-labelledby="result-export-heading">
        <div className="panel-section-title" id="result-export-heading">
          Export design
        </div>
        <div className="result-files__export-row">
          <div className="result-segmented" role="radiogroup" aria-label="Export format">
            {(['step', 'stl'] as const).map((entry) => (
              <button
                key={entry}
                type="button"
                role="radio"
                aria-checked={format === entry}
                className="result-segmented__option"
                data-active={format === entry ? 'true' : 'false'}
                onClick={() => setFormat(entry)}
              >
                {entry.toUpperCase()}
              </button>
            ))}
          </div>
          <OpenFreecadButton design={design} />
          <Button variant="primary" onClick={() => onExport(format)}>
            Export design
          </Button>
        </div>
        <p className="result-files__note">
          STEP writes the provider’s stored STEP bytes. STL is generated by Dawn CAD from the reported
          display triangulation, not by the CAD provider. The dialog names the format, byte count
          and reported SHA-256.
        </p>
        {!stepAvailable ? (
          <div className="notice notice--warning result-files__error" role="status">
            <span>
              This backend does not report STEP export availability. STEP is disabled in the export
              dialog; STL is still offered.
            </span>
          </div>
        ) : null}
      </section>
    </div>
  );
}
