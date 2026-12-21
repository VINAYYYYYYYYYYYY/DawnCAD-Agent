import { Box, FileBox, History, Ruler, ScanLine, X } from 'lucide-react';
import type { ReactNode } from 'react';

import type { DesignResult } from '../../api/types';
import type { ArtifactKind, ExportFormat } from '../../lib/ids';
import {
  formatChecksSummary,
  formatCount,
  formatDimensions,
  formatMeasuredBy,
  formatNumber,
} from '../../lib/format';
import { shortId } from '../../lib/ids';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { CopyButton } from '../shared/CopyButton';
import { EmptyState } from '../shared/EmptyState';
import { IconButton } from '../shared/IconButton';
import { Tabs } from '../shared/Tabs';

export type ResultTab = 'model' | '3d' | '2d' | 'section' | 'data' | 'analysis' | 'files' | 'revisions';

export interface ResultPanelProps {
  design: DesignResult | null;
  /** The client-side lineage of the open conversation, oldest first. */
  designIds: readonly string[];
  activeDesignId: string | null;
  onSelectDesign(designId: string): void;
  tab: ResultTab;
  onTabChange(tab: ResultTab): void;
  onClose(): void;
  onExport(format: ExportFormat): void;
  onDownloadArtifact(kind: ArtifactKind): void;
  onRevise(designId: string, part?: string): void;
  /** Set when the panel was opened for a design the session no longer holds. */
  missingDesignId: string | null;
  stepAvailable: boolean;
}

function FactRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="fact-row">
      <dt>{label}</dt>
      <dd className="mono">{value}</dd>
    </div>
  );
}

/** The right result panel: 3D, 2D, Section, Data, Files, Revisions. */
export function ResultPanel({
  design,
  designIds,
  activeDesignId,
  onSelectDesign,
  tab,
  onTabChange,
  onClose,
  onExport,
  onDownloadArtifact,
  onRevise,
  missingDesignId,
  stepAvailable,
}: ResultPanelProps) {
  const id = design?.design_id ?? missingDesignId;
  const title = design ? design.label : 'No design';

  const body = (): ReactNode => {
    if (missingDesignId) {
      return (
        <EmptyState
          icon={FileBox}
          title="Design no longer available"
          description={`This design is no longer held in this session (${shortId(missingDesignId)}). Its build remains in the journal.`}
        />
      );
    }
    if (!design) {
      return (
        <EmptyState
          icon={Box}
          title="No design in this conversation"
          description="Ask for a part; when a build succeeds, its measured design opens here."
        />
      );
    }
    if (tab === '3d') {
      return (
        <div className="stack">
          <div className="stub-frame">
            <div className="stub-frame__inner">
              <div className="stub-frame__title">3D view</div>
              <div className="stub-frame__text">
                The OpenCascade import of the provider&apos;s STEP. The result-panel cell mounts the
                viewer here; no WebGL canvas exists until then.
              </div>
              <div className="mono-small">
                {formatCount(design.view.triangle_count)} triangles ·{' '}
                {formatCount(design.view.solids)} solids · engine {design.view.engine}
              </div>
            </div>
          </div>
          {design.view.warnings.length > 0 ? (
            <div className="composer-note">{design.view.warnings.join(' · ')}</div>
          ) : null}
        </div>
      );
    }
    if (tab === '2d') {
      return (
        <EmptyState
          icon={ScanLine}
          title="2D drawing"
          description="Front, top, right and isometric HLR views appear here when the drawing route answers."
        />
      );
    }
    if (tab === 'section') {
      return (
        <EmptyState
          icon={Ruler}
          title="Section view"
          description="Choose a plane and an offset to cut the design. The section is measured by the CAD provider."
        />
      );
    }
    if (tab === 'data') {
      return (
        <div className="stack">
          <div>
            <div className="panel-section-title">Measured</div>
            <dl className="fact-list">
              <FactRow label="Size" value={formatDimensions(design.measured.size_mm)} />
              <FactRow
                label="Volume"
                value={
                  design.measured.volume_mm3 === null
                    ? '—'
                    : `${formatNumber(design.measured.volume_mm3)} mm³`
                }
              />
              <FactRow
                label="Surface area"
                value={
                  design.measured.surface_area_mm2 === null
                    ? '—'
                    : `${formatNumber(design.measured.surface_area_mm2)} mm²`
                }
              />
              <FactRow
                label="Mass"
                value={
                  design.measured.mass_g === null
                    ? '—'
                    : `${formatNumber(design.measured.mass_g)} g`
                }
              />
              <FactRow label="Solids" value={formatCount(design.measured.solid_count)} />
              <FactRow
                label="Valid"
                value={
                  design.measured.valid === null ? '—' : design.measured.valid ? 'yes' : 'no'
                }
              />
            </dl>
          </div>
          <div>
            <div className="panel-section-title">Checks</div>
            <div className="mono-small">{formatChecksSummary(design.checks)}</div>
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Check</th>
                  <th scope="col">Expected</th>
                  <th scope="col">Measured</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {design.checks.map((check) => (
                  <tr key={check.id}>
                    <td>{check.label}</td>
                    <td className="mono">
                      {typeof check.expected === 'boolean'
                        ? check.expected
                          ? 'yes'
                          : 'no'
                        : Array.isArray(check.expected)
                          ? check.expected.map((value) => formatNumber(value)).join('–')
                          : `${formatNumber(check.expected)} ${check.unit}`}
                    </td>
                    <td className="mono">
                      {check.measured === null
                        ? '—'
                        : typeof check.measured === 'boolean'
                          ? check.measured
                            ? 'yes'
                            : 'no'
                          : Array.isArray(check.measured)
                            ? check.measured.map((value) => formatNumber(value)).join('–')
                            : `${formatNumber(check.measured)} ${check.unit}`}
                    </td>
                    <td>
                      <Badge
                        tone={
                          check.status === 'passed'
                            ? 'success'
                            : check.status === 'failed'
                              ? 'danger'
                              : 'neutral'
                        }
                      >
                        {check.status === 'passed'
                          ? 'Passed'
                          : check.status === 'failed'
                            ? 'Failed'
                            : 'Not reported'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mono-small">
            {formatMeasuredBy(design.measured_by, design.provider_version)} ·{' '}
            {design.cached ? 'cached result' : 'compiled in this session'} ·{' '}
            {formatCount(design.component_count)} components
          </div>
        </div>
      );
    }
    if (tab === 'files') {
      return (
        <div className="stack">
          <div className="artifact-row">
            <div>
              <div className="artifact-row__name">script.json</div>
              <div className="mono-small">{shortId(design.artifacts.script_sha256)}</div>
            </div>
            <Button size="sm" onClick={() => onDownloadArtifact('script')}>
              Download
            </Button>
          </div>
          <div className="artifact-row">
            <div>
              <div className="artifact-row__name">STEP</div>
              <div className="mono-small">
                {design.artifacts.step_sha256 ? shortId(design.artifacts.step_sha256) : '—'}
              </div>
            </div>
            <Button
              size="sm"
              disabled={!design.artifacts.step_sha256}
              onClick={() => onDownloadArtifact('step')}
            >
              Download
            </Button>
          </div>
          <div className="artifact-row">
            <div>
              <div className="artifact-row__name">
                {design.artifacts.native_kind ?? 'Native file'}
              </div>
              <div className="mono-small">
                {design.artifacts.native_sha256 ? shortId(design.artifacts.native_sha256) : '—'}
              </div>
            </div>
            <Button
              size="sm"
              disabled={!design.artifacts.native_sha256}
              onClick={() => onDownloadArtifact('fcstd')}
            >
              Download
            </Button>
          </div>
          <div className="row">
            <Button
              size="sm"
              variant="primary"
              disabled={!stepAvailable}
              onClick={() => onExport('step')}
            >
              Export STEP
            </Button>
            <Button size="sm" onClick={() => onExport('stl')}>
              Export STL
            </Button>
          </div>
          {!stepAvailable ? (
            <div className="composer-note">
              This backend does not report STEP export availability.
            </div>
          ) : null}
        </div>
      );
    }
    return (
      <div className="stack">
        <div className="mono-small">
          Revisions in this conversation. The backend reports no parent design; this lineage is kept
          by the client and the journal.
        </div>
        {designIds.length === 0 ? (
          <EmptyState
            icon={History}
            title="No revisions yet"
            description="Revise this design to start a new revision in this conversation."
          />
        ) : (
          <ul className="revision-list">
            {designIds.map((designId) => (
              <li key={designId}>
                <button
                  type="button"
                  className="revision-row"
                  aria-current={designId === activeDesignId ? 'true' : undefined}
                  onClick={() => onSelectDesign(designId)}
                >
                  <span className="mono">{shortId(designId)}</span>
                  <span className="revision-row__note">
                    {designId === activeDesignId ? 'Open' : 'Open in panel'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  const tabs = [
    { value: '3d', label: '3D' },
    { value: '2d', label: '2D' },
    { value: 'section', label: 'Section' },
    { value: 'data', label: 'Data' },
    { value: 'files', label: 'Files' },
    { value: 'revisions', label: 'Revisions' },
  ].map((entry) => ({ ...entry, content: null }));

  return (
    <aside className="panel-frame" aria-label="Result panel">
      <div className="panel-frame__header">
        <div className="panel-frame__title">
          <span className="panel-frame__title-label">Design {title}</span>
          {id ? <span className="panel-frame__id mono">{shortId(id)}</span> : null}
        </div>
        {design ? (
          <>
            <Badge tone={design.verified ? 'success' : 'neutral'}>
              {design.verified ? 'Verified' : formatChecksSummary(design.checks)}
            </Badge>
            <Button size="sm" onClick={() => onRevise(design.design_id)}>
              Revise
            </Button>
          </>
        ) : null}
        <IconButton label="Close result panel" icon={X} size="sm" onClick={onClose} />
      </div>
      <div className="panel-frame__tabs">
        <Tabs
          value={tab}
          onValueChange={(next) => onTabChange(next as ResultTab)}
          items={tabs}
          ariaLabel="Result panel"
          className="compact-tabs"
        />
      </div>
      <div className="panel-frame__body">{body()}</div>
      {design ? (
        <div className="panel-frame__footer">
          <span className="mono-small">{formatChecksSummary(design.checks)}</span>
          <CopyButton value={design.design_id} label="design ID" toastMessage="Copied design ID" />
        </div>
      ) : null}
    </aside>
  );
}
