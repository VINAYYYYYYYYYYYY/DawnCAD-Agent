import { Download, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';

import type { DesignResult } from '../../api/types';
import { formatCount, formatDimension, formatMeasuredBy } from '../../lib/format';
import { sanitizeFilename } from '../../lib/download';
import { shortId } from '../../lib/ids';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import { IconButton } from '../shared/IconButton';
import { toastError, toastSuccess } from '../shared/Toast';
import {
  buildHlrLayout,
  pathsForView,
  viewAxesLabel,
  viewLabel,
} from '../../viewer/hlr';
import type { HlrSectionState } from '../../viewer/hlr';
import { saveSvgAsPng } from '../../viewer/raster';
import { useDrawing } from './useDrawing';
import { SunMark } from '../shared/BrandMarks';

export interface Drawing2DProps {
  design: DesignResult;
  /** The cut currently resolved by the Section tab, shared with this sheet. */
  section?: HlrSectionState | null | undefined;
  /** Opens the export dialog with this design preselected. */
  onOpenExport?: (() => void) | undefined;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 8;

interface ViewTransform {
  zoom: number;
  panX: number;
  panY: number;
}

const DEFAULT_TRANSFORM: ViewTransform = { zoom: 1, panX: 0, panY: 0 };

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

/** The HLR sheet: front, top, right and isometric views (SPEC §5.5.2). */
export function Drawing2D({ design, section = null, onOpenExport }: Drawing2DProps) {
  const drawing = useDrawing(design.design_id);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const panRef = useRef<{ x: number; y: number } | null>(null);
  const [transform, setTransform] = useState<ViewTransform>(DEFAULT_TRANSFORM);
  const [dimensions, setDimensions] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const data = drawing.data;
  const layout = useMemo(
    () => (data ? buildHlrLayout(data, design.measured.bounds, section) : null),
    [data, design.measured.bounds, section],
  );

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      const pointerX = event.clientX - rect.left;
      const pointerY = event.clientY - rect.top;
      setTransform((current) => {
        const factor = Math.pow(1.2, -event.deltaY / 100);
        const zoom = clampZoom(current.zoom * factor);
        const ratio = zoom / current.zoom;
        return {
          zoom,
          panX: pointerX - (pointerX - current.panX) * ratio,
          panY: pointerY - (pointerY - current.panY) * ratio,
        };
      });
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [data]);

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return;
    panRef.current = { x: event.clientX, y: event.clientY };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* the capture is optional */
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const start = panRef.current;
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    panRef.current = { x: event.clientX, y: event.clientY };
    setTransform((current) => ({ ...current, panX: current.panX + dx, panY: current.panY + dy }));
  }

  function endPan(event: ReactPointerEvent<HTMLDivElement>): void {
    panRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* the capture may already be gone */
    }
  }

  async function savePng(): Promise<void> {
    const svg = svgRef.current;
    if (!svg || !layout) return;
    setSaving(true);
    setSaveError(null);
    try {
      const base = sanitizeFilename(design.label, 'dawn-cad-studio-drawing');
      await saveSvgAsPng(svg, `${base}-drawing.png`, layout.width, layout.height);
      toastSuccess('Saved drawing PNG');
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setSaveError(message);
      toastError(`Save PNG failed: ${message}`);
    } finally {
      setSaving(false);
    }
  }

  if (!data && drawing.loading) {
    return (
      <div className="hlr">
        <div className="hlr__placeholder" role="status">
          <SunMark size={48} animation="cycle" />
          <p>Loading drawing…</p>
        </div>
      </div>
    );
  }

  if (!data && drawing.error) {
    return (
      <div className="hlr">
        <div className="hlr__error" role="alert">
          <div className="hlr__error-title">The drawing could not be loaded</div>
          <p className="hlr__error-message">{drawing.error}</p>
          <Button size="sm" onClick={drawing.reload}>
            Retry drawing
          </Button>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <EmptyState
        title="No drawing returned"
        description="The drawing route returned no views for this design."
        action={
          <Button size="sm" onClick={drawing.reload}>
            Retry drawing
          </Button>
        }
      />
    );
  }

  if (data.views.length === 0) {
    return (
      <EmptyState
        title="No drawing views returned"
        description="The backend answered the drawing route with an empty view list. Retry when the design has finished building."
        action={
          <Button size="sm" onClick={drawing.reload}>
            Retry drawing
          </Button>
        }
      />
    );
  }

  const truncatedViews = data.views.filter((view) => view.truncated);
  const isoEnvelopeLines = (() => {
    if (!layout?.isoEnvelope) return [];
    const parts = layout.isoEnvelope.split(' · ');
    return parts.length >= 4
      ? [parts[0], `${parts[1]} · ${parts[2]}`, parts[3]]
      : [layout.isoEnvelope];
  })();

  return (
    <div className="hlr">
      {truncatedViews.length > 0 ? (
        <div className="notice notice--warning hlr__truncated" role="status">
          <span>
            Truncated: {formatCount(data.point_count)} of{' '}
            {formatCount(data.max_points)} points kept. Views:{' '}
            {truncatedViews.map((view) => view.name).join(', ')}.
          </span>
        </div>
      ) : null}

      <div
        ref={stageRef}
        className="hlr__stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPan}
        onPointerCancel={endPan}
      >
        <div className="hlr__zoom-host">
          <svg
            ref={svgRef}
            className="hlr__sheet"
            viewBox={`0 0 ${layout?.width ?? 840} ${layout?.height ?? 600}`}
            role="img"
            aria-label={`2D drawing of ${design.label}: front, top, right and isometric HLR views. ${formatCount(data.point_count)} points, chord tolerance ${formatDimension(data.chord_tolerance_mm)}.`}
            style={{
              transform: `translate(${transform.panX}px, ${transform.panY}px) scale(${transform.zoom})`,
            }}
          >
            <title>{`2D drawing of ${design.label}`}</title>
            {layout
              ? (['iso', 'front', 'top', 'right'] as const).map((name) => {
                  const cell = layout.cells[name];
                  return (
                    <rect
                      key={`frame-${name}`}
                      className="hlr-frame"
                      x={cell.x}
                      y={cell.y}
                      width={cell.width}
                      height={cell.height}
                    />
                  );
                })
              : null}
            {layout
              ? (['iso', 'front', 'top', 'right'] as const).map((name) => {
                  const placement = layout.placements[name];
                  const cell = layout.cells[name];
                  const view = data.views.find((entry) => entry.name === name);
                  if (!placement) {
                    return (
                      <text
                        key={`missing-${name}`}
                        className="hlr-note"
                        x={cell.x + cell.width / 2}
                        y={cell.y + cell.height / 2}
                        textAnchor="middle"
                      >
                        {view ? 'View returned no geometry' : 'View not returned'}
                      </text>
                    );
                  }
                  const paths = pathsForView(view, placement);
                  return (
                    <g key={name}>
                      {paths.hidden ? <path className="hlr-hidden" d={paths.hidden} /> : null}
                      {paths.visible ? <path className="hlr-visible" d={paths.visible} /> : null}
                      <text className="hlr-caption" x={cell.x} y={cell.y - 4}>
                        {viewLabel(name)}
                        {view?.truncated ? ' · Truncated' : ''}
                      </text>
                      <text className="hlr-caption-muted" x={cell.x} y={cell.y - 16}>
                        {viewAxesLabel(name)}
                      </text>
                    </g>
                  );
                })
              : null}
            {layout && dimensions
              ? layout.callouts.map((callout, index) => (
                  <g key={`callout-${callout.placement}-${callout.orientation}-${index}`}>
                    <line
                      className="hlr-dimension"
                      x1={callout.x1}
                      y1={callout.y1}
                      x2={callout.x2}
                      y2={callout.y2}
                    />
                    {callout.orientation === 'horizontal' ? (
                      <>
                        <line
                          className="hlr-dimension"
                          x1={callout.x1}
                          y1={callout.y1 - 4}
                          x2={callout.x1}
                          y2={callout.y1 + 4}
                        />
                        <line
                          className="hlr-dimension"
                          x1={callout.x2}
                          y1={callout.y2 - 4}
                          x2={callout.x2}
                          y2={callout.y2 + 4}
                        />
                      </>
                    ) : (
                      <>
                        <line
                          className="hlr-dimension"
                          x1={callout.x1 - 4}
                          y1={callout.y1}
                          x2={callout.x1 + 4}
                          y2={callout.y1}
                        />
                        <line
                          className="hlr-dimension"
                          x1={callout.x2 - 4}
                          y1={callout.y2}
                          x2={callout.x2 + 4}
                          y2={callout.y2}
                        />
                      </>
                    )}
                    <text
                      className="hlr-dimension-label"
                      x={callout.textX}
                      y={callout.textY}
                      textAnchor="middle"
                      transform={
                        callout.rotate === 0
                          ? undefined
                          : `rotate(${callout.rotate} ${callout.textX} ${callout.textY})`
                      }
                    >
                      {callout.label}
                    </text>
                  </g>
                ))
              : null}
            {layout
              ? layout.sectionTraces.map((trace, index) => (
                  <g key={`section-trace-${trace.placement}-${index}`}>
                    <line
                      className="hlr-section"
                      x1={trace.x1}
                      y1={trace.y1}
                      x2={trace.x2}
                      y2={trace.y2}
                    />
                    <text
                      className="hlr-dimension-label"
                      x={trace.textX}
                      y={trace.textY}
                    >
                      {trace.label}
                    </text>
                  </g>
                ))
              : null}
            {layout ? (
              <>
                <text
                  className="hlr-note"
                  x={layout.note.x + layout.note.width / 2}
                  y={layout.note.y + layout.note.height / 2 - 22}
                  textAnchor="middle"
                >
                  Third angle
                </text>
                <text
                  className="hlr-note"
                  x={layout.note.x + layout.note.width / 2}
                  y={layout.note.y + layout.note.height / 2}
                  textAnchor="middle"
                >
                  top above front
                </text>
                <text
                  className="hlr-note"
                  x={layout.note.x + layout.note.width / 2}
                  y={layout.note.y + layout.note.height / 2 + 22}
                  textAnchor="middle"
                >
                  right of front
                </text>
                {dimensions && isoEnvelopeLines.length > 0
                  ? isoEnvelopeLines.map((line, index) => {
                      const iso = layout.cells.iso;
                      return (
                        <text
                          key={`envelope-${index}`}
                          className="hlr-dimension-label"
                          x={iso.x + iso.width / 2}
                          y={iso.y + iso.height - (isoEnvelopeLines.length - index) * 22}
                          textAnchor="middle"
                        >
                          {line}
                        </text>
                      );
                    })
                  : null}
              </>
            ) : null}
          </svg>
        </div>
      </div>

      <div className="hlr__provenance">
        <div>View: OpenCascade hidden-line drawing of the imported STEP · Fit · no scale claim</div>
        <div>
          {formatMeasuredBy(design.measured_by, design.provider_version)} ·{' '}
          {formatCount(data.point_count)} points · chord {formatDimension(data.chord_tolerance_mm)}
        </div>
      </div>

      <div className="hlr__toolbar" role="toolbar" aria-label="2D drawing tools">
        <IconButton
          label="Zoom out"
          icon={ZoomOut}
          size="sm"
          onClick={() =>
            setTransform((current) => ({ ...current, zoom: clampZoom(current.zoom / 1.25) }))
          }
        />
        <span className="hlr__zoom mono" role="status" aria-live="polite">
          {Math.round(transform.zoom * 100)}%
        </span>
        <IconButton
          label="Zoom in"
          icon={ZoomIn}
          size="sm"
          onClick={() =>
            setTransform((current) => ({ ...current, zoom: clampZoom(current.zoom * 1.25) }))
          }
        />
        <Button size="sm" variant="ghost" onClick={() => setTransform(DEFAULT_TRANSFORM)}>
          Fit
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setTransform(DEFAULT_TRANSFORM)}>
          Reset
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={dimensions}
          onClick={() => setDimensions((value) => !value)}
        >
          Dimensions
        </Button>
        <Button size="sm" onClick={() => void savePng()} loading={saving}>
          Save PNG
        </Button>
        {onOpenExport ? (
          <IconButton
            label="Export design"
            icon={Download}
            size="sm"
            tooltip="Export this design"
            onClick={onOpenExport}
          />
        ) : null}
        {saveError ? (
          <span className="hlr__save-error" role="alert">
            {saveError}
          </span>
        ) : null}
        <span className="hlr__footer-id mono" title={design.design_id}>
          {shortId(design.design_id)}
        </span>
      </div>
    </div>
  );
}
