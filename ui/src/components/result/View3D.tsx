import { useSelection } from '../../state/selection';
import { useAnalysisOverlay } from '../../state/analysisOverlay';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Activity,
  Axis3D,
  Box,
  ChevronDown,
  Download,
  EyeOff,
  Grid3x3,
  Maximize,
  RotateCcw,
  Ruler,
  SquareDashed,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

import type { DesignResult, DesignViewParts } from '../../api/types';
import type { DifferenceMeshes } from '../../api/design';
import { formatCount, formatDimension, formatMeasuredBy, formatNumber } from '../../lib/format';
import type { SectionPlane } from '../../lib/ids';
import { cadDisplayName } from '../../lib/providerNames';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import { IconButton } from '../shared/IconButton';
import { ORBIT_KEY_RADIANS, ZOOM_STEP } from '../../viewer/camera';
import type { NavigationMode, Projection, RenderMode, ViewerHandle } from '../../viewer/scene';
import { createViewerScene } from '../../viewer/scene';
import { distanceBetween, formatMeasurement, midpoint } from '../../viewer/measure';
import type { Point3 } from '../../viewer/measure';
import { SunMark } from '../shared/BrandMarks';
import {
  getStandardView,
  setStandardView,
  subscribeStandardView,
} from './standard-view';
import type { StandardView } from './standard-view';

export interface View3DSection {
  plane: SectionPlane;
  offsetMm: number;
  /** True when the offset came from the backend's mid-plane response. */
  midplane: boolean;
}

export interface View3DProps {
  design: DesignResult;
  section?: View3DSection | null | undefined;
  /** Opens the export dialog with this design preselected. */
  onOpenExport?: (() => void) | undefined;
  differenceMeshes?: DifferenceMeshes | null | undefined;
  onFeaturePick?: ((point: [number, number, number]) => void) | undefined;
}

type ViewerStatus = 'loading' | 'ready' | 'error';

interface Measurement {
  a: Point3;
  b: Point3;
  center: Point3;
  distance: number;
  label: string;
}

const RENDER_MODES: readonly { value: RenderMode; label: string }[] = [
  { value: 'clay', label: 'Clay' },
  { value: 'flat', label: 'Flat' },
];

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Three.js rendering of the backend's display mesh (SPEC §5.5.1). */
export function View3D({ design, section = null, onOpenExport, differenceMeshes = null, onFeaturePick }: View3DProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewerRef = useRef<ViewerHandle | null>(null);
  const [status, setStatus] = useState<ViewerStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [renderMode, setRenderMode] = useState<RenderMode>('clay');
  const [navigation, setNavigation] = useState<NavigationMode>('trackpad');
  const [projection, setProjection] = useState<Projection>('perspective');
  const [showHint, setShowHint] = useState(() => {
    try { return localStorage.getItem('dawn-viewport-hint') !== 'dismissed'; } catch { return true; }
  });
  const [grid, setGrid] = useState(true);
  const [axes, setAxes] = useState(true);
  const [edges, setEdges] = useState(true);
  const [measureActive, setMeasureActive] = useState(false);
  const [measurement, setMeasurement] = useState<Measurement | null>(null);
  const [labelPos, setLabelPos] = useState<{ x: number; y: number } | null>(null);
  const [measureHint, setMeasureHint] = useState<string | null>(null);
  const picksRef = useRef<Point3[]>([]);
  const measurementRef = useRef<Measurement | null>(null);
  const tapRef = useRef<(clientX: number, clientY: number) => void>(() => undefined);
  const cameraChangeRef = useRef<() => void>(() => undefined);

  const activeStandardView = useSyncExternalStore(
    subscribeStandardView,
    getStandardView,
    getStandardView,
  );
  const selection = useSelection((state) => state.selection);
  const analysisOverlay = useAnalysisOverlay((state) => state.overlayByDesign[design.design_id] ?? null);
  const setOverlayVisible = useAnalysisOverlay((state) => state.setOverlayVisible);
  const setDeformScale = useAnalysisOverlay((state) => state.setDeformScale);
  const activeHeatmap = analysisOverlay?.visible ? analysisOverlay : null;
  const selected = selection?.designId === design.design_id && selection.kind === 'component' && selection.id === 'component-0' && Array.isArray(design.script.components) && design.script.components.length === 1;
  const view = design.view;
  const hasMesh = view.positions.length >= 3 && view.indices.length >= 3;
  const truncated = view.warnings.some((warning) => /truncat/i.test(warning));

  measurementRef.current = measurement;

  function publishLabel(current: Measurement | null): void {
    if (!current || !viewerRef.current) {
      setLabelPos(null);
      return;
    }
    setLabelPos(viewerRef.current.project(current.center));
  }

  cameraChangeRef.current = () => publishLabel(measurementRef.current);

  tapRef.current = (clientX, clientY) => {
    if (onFeaturePick) {
      const point = viewerRef.current?.pick(clientX, clientY);
      if (point) onFeaturePick([point.x, point.y, point.z]);
      return;
    }
    if (!measureActive) {
      // A click on the model selects its part; a click on empty space clears.
      const parts = design.view.parts;
      if (!parts) return;
      const triangle = viewerRef.current?.pickTriangle?.(clientX, clientY) ?? null;
      const part = triangle === null ? null : partAtTriangle(parts, triangle);
      useSelection
        .getState()
        .select(part === null ? null : { designId: design.design_id, id: `component-${part}`, kind: 'component' });
      return;
    }
    const viewer = viewerRef.current;
    if (!viewer) return;
    const point = viewer.pick(clientX, clientY);
    if (!point) {
      setMeasureHint('No mesh under the pointer. Pick a point on the shaded surface.');
      return;
    }
    const picks = picksRef.current;
    if (picks.length >= 2) {
      picksRef.current = [point];
      viewer.setMeasurePoints(point, null);
      setMeasurement(null);
      setLabelPos(null);
      setMeasureHint('First point picked. Pick the second point.');
      return;
    }
    if (picks.length === 1) {
      const first = picks[0];
      if (!first) return;
      const center = midpoint(first, point);
      const next: Measurement = {
        a: first,
        b: point,
        center,
        distance: distanceBetween(first, point),
        label: formatMeasurement(distanceBetween(first, point)),
      };
      picksRef.current = [first, point];
      viewer.setMeasurePoints(first, point);
      setMeasurement(next);
      setLabelPos(viewer.project(center));
      setMeasureHint(
        `${next.label} — point-to-point on the imported mesh (display mesh tessellation, not exact B-Rep). X ${formatMeasurement(point.x - first.x)}, Y ${formatMeasurement(point.y - first.y)}, Z ${formatMeasurement(point.z - first.z)}.`,
      );
      return;
    }
    picksRef.current = [point];
    viewer.setMeasurePoints(point, null);
    setMeasurement(null);
    setLabelPos(null);
    setMeasureHint('First point picked. Pick the second point.');
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !hasMesh) return;
    setStatus('loading');
    setError(null);
    picksRef.current = [];
    measurementRef.current = null;
    setMeasurement(null);
    setLabelPos(null);
    setMeasureHint(null);
    setMeasureActive(false);
    let handle: ViewerHandle | null = null;
    try {
      handle = createViewerScene({
        canvas,
        mesh: {
          positions: view.positions,
          normals: view.normals,
          indices: view.indices,
          bounds: view.bounds,
        },
        renderMode,
        grid,
        axes,
        edges,
        section: section
          ? { plane: section.plane, offsetMm: section.offsetMm }
          : null,
        onTap: (clientX, clientY) => tapRef.current(clientX, clientY),
        onCameraChange: () => cameraChangeRef.current(),
        onContextLost: (message) => {
          setError(message);
          setStatus('error');
        },
      });
      viewerRef.current = handle;
      if (navigation !== 'trackpad') handle.setNavigationMode(navigation);
      if (projection !== 'perspective') handle.setProjection(projection);
      setStatus('ready');
    } catch (reason) {
      viewerRef.current = null;
      setError(messageOf(reason));
      setStatus('error');
    }
    return () => {
      handle?.dispose();
      if (viewerRef.current === handle) viewerRef.current = null;
    };
    // The design payload selects the mesh; the other settings are applied by
    // the effects below so toggling them never rebuilds the scene.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design.design_id, view, hasMesh, attempt]);

  // The inspector header's camera pill and the in-stage view cube share one
  // preset. Apply the latest choice whenever the viewer (re)mounts.
  useEffect(() => {
    const apply = (preset: StandardView) => {
      viewerRef.current?.setStandardView(preset);
    };
    apply(getStandardView());
    return subscribeStandardView(apply);
  }, [status]);

  useEffect(() => {
    viewerRef.current?.setSelected?.(selected);
  }, [selected, status, renderMode]);

  useEffect(() => { viewerRef.current?.setDifferenceMeshes?.(differenceMeshes); }, [differenceMeshes, status, renderMode]);
  useEffect(() => {
    viewerRef.current?.setAnalysisOverlay?.(
      activeHeatmap
        ? { field: activeHeatmap.field, deformScale: activeHeatmap.deformScale }
        : null,
    );
  }, [activeHeatmap, status, renderMode]);
  useEffect(() => { if (onFeaturePick) { setMeasureActive(false); clearMeasurement(); } }, [Boolean(onFeaturePick)]);

  // A multi-part design carries which part each run of triangles belongs to:
  // the selected part (or the part of a selected feature) is tinted.
  const selectedPart = selectedPartIndex(selection, design.design_id);
  const highlight = useMemo(
    () => (selectedPart === null ? null : partRanges(design.view.parts, selectedPart)),
    [design.view.parts, selectedPart],
  );
  useEffect(() => {
    viewerRef.current?.setHighlightRanges?.(highlight);
  }, [highlight, status, renderMode]);

  useEffect(() => {
    viewerRef.current?.setRenderMode(renderMode);
  }, [renderMode]);

  useEffect(() => {
    viewerRef.current?.setGrid(grid);
  }, [grid]);

  useEffect(() => {
    viewerRef.current?.setAxes(axes);
  }, [axes]);

  useEffect(() => {
    viewerRef.current?.setEdges(edges);
  }, [edges]);

  useEffect(() => {
    viewerRef.current?.setSection(
      section ? { plane: section.plane, offsetMm: section.offsetMm } : null,
    );
  }, [section?.plane, section?.offsetMm]);

  function clearMeasurement(): void {
    picksRef.current = [];
    measurementRef.current = null;
    setMeasurement(null);
    setLabelPos(null);
    setMeasureHint(null);
    viewerRef.current?.setMeasurePoints(null, null);
  }

  function toggleMeasure(): void {
    if (onFeaturePick) return;
    if (measureActive) {
      setMeasureActive(false);
      clearMeasurement();
      return;
    }
    setMeasureActive(true);
    clearMeasurement();
    setMeasureHint('Click the first point on the mesh.');
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLCanvasElement>): void {
    const viewer = viewerRef.current;
    if (!viewer) return;
    switch (event.key) {
      case 'ArrowLeft':
        viewer.orbitBy(-ORBIT_KEY_RADIANS, 0);
        break;
      case 'ArrowRight':
        viewer.orbitBy(ORBIT_KEY_RADIANS, 0);
        break;
      case 'ArrowUp':
        viewer.orbitBy(0, -ORBIT_KEY_RADIANS);
        break;
      case 'ArrowDown':
        viewer.orbitBy(0, ORBIT_KEY_RADIANS);
        break;
      case '+':
      case '=':
        viewer.zoomBy(ZOOM_STEP);
        break;
      case '-':
      case '_':
        viewer.zoomBy(1 / ZOOM_STEP);
        break;
      case '0':
        viewer.resetView();
        break;
      case 'f':
      case 'F':
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        viewer.fit();
        break;
      case 'm':
      case 'M':
        toggleMeasure();
        break;
      case 'Escape':
        // Only a real measurement cancellation belongs to the canvas. With
        // no measurement active, Escape must bubble to the shell so the
        // narrow result overlay can close.
        if (!measureActive && !measurement && picksRef.current.length === 0) return;
        event.stopPropagation();
        if (measureActive) setMeasureActive(false);
        else clearMeasurement();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  const disabled = status !== 'ready';
  const provider = design.provider;

  if (!hasMesh) {
    return (
      <EmptyState
        icon={Box}
        title="No mesh reported"
        description="The backend returned no display triangles for this design. Its drawing, measured values and checks are still available in the other tabs."
      />
    );
  }

  return (
    <div className="view3d">
      {view.warnings.length > 0 ? (
        <div className="notice notice--warning view3d__warnings" role="status">
          <TriangleAlert size={14} strokeWidth={1.5} aria-hidden="true" />
          <div>
            {truncated ? <div>View truncated by the backend.</div> : null}
            <ul className="view3d__warning-list">
              {view.warnings.map((warning, index) => (
                <li key={`${warning}-${index}`}>{warning}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      <div className="view3d__stage">
        <canvas
          ref={canvasRef}
          className="view3d__canvas"
          tabIndex={0}
          role="img"
          aria-label={`3D view: OpenCascade import (view-only) of the ${provider} STEP. Measured by ${design.measured_by}. Drag orbits; Shift plus drag or right drag pans (or middle-button orbit in the CAD mouse mode); the wheel zooms toward the pointer; arrow keys orbit 15 degrees; plus and minus zoom; 0 resets the view; F fits the model; M measures.`}
          onKeyDown={onKeyDown}
        />
        {status === 'loading' ? (
          <div className="view3d__loading" role="status">
            <SunMark size={48} animation="cycle" />
            <p>Loading view…</p>
          </div>
        ) : null}
        {status === 'error' ? (
          <div className="view3d__error" role="alert">
            <TriangleAlert size={20} strokeWidth={1.5} aria-hidden="true" />
            <div className="view3d__error-title">The 3D view could not start</div>
            <p className="view3d__error-message">{error ?? 'The WebGL renderer did not start.'}</p>
            <Button
              size="sm"
              onClick={() => {
                setAttempt((value) => value + 1);
              }}
            >
              Retry
            </Button>
          </div>
        ) : null}
        {showHint && status === 'ready' ? (
          <div className="view3d__gesture-hint" role="note">
            {navigation === 'mouse' ? 'Middle drag to orbit · Shift + middle drag to pan' : 'Left drag to orbit · Shift + left drag or right drag to pan'} · wheel to zoom toward the cursor.
            <Button size="sm" variant="ghost" onClick={() => {
              setShowHint(false);
              try { localStorage.setItem('dawn-viewport-hint', 'dismissed'); } catch { /* Storage may be unavailable. */ }
            }}>Dismiss</Button>
          </div>
        ) : null}
        <div className="view3d__cube" role="group" aria-label="View cube">
          {(['top', 'front', 'right', 'iso'] as const).map((name) => (
            <button
              key={name}
              type="button"
              data-active={activeStandardView === name ? 'true' : 'false'}
              disabled={disabled}
              onClick={() => setStandardView(name)}
              aria-label={`${name === 'iso' ? 'Isometric' : name[0]?.toUpperCase() + name.slice(1)} view`}
            >
              {name === 'iso' ? 'Iso' : name[0]?.toUpperCase() + name.slice(1)}
            </button>
          ))}
        </div>
        {axes && status === 'ready' ? (
          <div className="view3d__axes-legend" aria-hidden="true">
            <span className="view3d__axis view3d__axis--x">X</span>
            <span className="view3d__axis view3d__axis--y">Y</span>
            <span className="view3d__axis view3d__axis--z">Z</span>
          </div>
        ) : null}
        {activeHeatmap ? (
          <div
            className="view3d__heatmap-legend"
            data-below-section={section ? 'true' : 'false'}
            role="region"
            aria-label="FEA contour legend"
          >
            <div className="view3d__heatmap-head">
              <span className="view3d__heatmap-title">
                <Activity size={12} strokeWidth={1.6} aria-hidden="true" />
                {activeHeatmap.field.field_name}
              </span>
              <button
                type="button"
                className="view3d__heatmap-close"
                title="Hide 3D heatmap"
                aria-label="Hide 3D heatmap"
                onClick={() => setOverlayVisible(design.design_id, false)}
              >
                <EyeOff size={12} strokeWidth={1.6} aria-hidden="true" />
              </button>
            </div>
            <div className="view3d__heatmap-bar" aria-hidden="true" />
            <div className="view3d__heatmap-scale mono-small">
              <span>{formatNumber(activeHeatmap.field.min_value)}</span>
              <span>
                {formatNumber((activeHeatmap.field.min_value + activeHeatmap.field.max_value) / 2)}
              </span>
              <span>
                {formatNumber(activeHeatmap.field.max_value)} {activeHeatmap.field.unit}
              </span>
            </div>
            <div className="view3d__heatmap-peak mono-small">
              Peak @ [{activeHeatmap.field.peak_location_mm.map((v) => v.toFixed(1)).join(', ')}] mm
            </div>
            {activeHeatmap.field.displacements ? (
              <div className="view3d__heatmap-deform" role="group" aria-label="Deformed shape scale">
                {([
                  { scale: 0, label: '0×' },
                  { scale: 1, label: '1× Def' },
                  { scale: 3, label: '3× Def' },
                ] as const).map((item) => (
                  <button
                    key={item.scale}
                    type="button"
                    data-active={activeHeatmap.deformScale === item.scale ? 'true' : 'false'}
                    onClick={() => setDeformScale(design.design_id, item.scale)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {section ? (
          <div className="view3d__section-badge">
            <span className="view3d__section-swatch" aria-hidden="true" />
            Section {section.plane} · {formatDimension(section.offsetMm)}
            {section.midplane ? ' · backend mid-plane' : ''}
          </div>
        ) : null}
        {measurement && labelPos ? (
          <div
            className="view3d__dimension"
            style={{ left: `${labelPos.x}px`, top: `${labelPos.y}px` }}
            title="Point-to-point distance on the imported mesh"
          >
            {measurement.label}
          </div>
        ) : null}
      </div>

      <div className="view3d__measure" role="status" aria-live="polite">
        {measureHint ?? (measurement ? measurement.label : '')}
      </div>

      <div className="view3d__provenance">
        <div>View: OpenCascade import (view-only) of the {cadDisplayName(provider)} STEP</div>
        <div className="mono-small">
          {formatMeasuredBy(design.measured_by, design.provider_version)} · {view.solids}{' '}
          {view.solids === 1 ? 'solid' : 'solids'} · {formatCount(view.triangle_count)} triangles
        </div>
      </div>

      <div className="view3d__toolbar" role="toolbar" aria-label="3D view tools">
        <IconButton
          label="Reset view"
          icon={RotateCcw}
          size="sm"
          className="view3d__tool"
          disabled={disabled}
          tooltip="Reset view (0)"
          onClick={() => viewerRef.current?.resetView()}
        />
        <IconButton
          label="Fit"
          icon={Maximize}
          size="sm"
          className="view3d__tool"
          disabled={disabled}
          tooltip="Fit the model in the panel"
          onClick={() => viewerRef.current?.fit()}
        />
        <IconButton
          label="Grid"
          icon={Grid3x3}
          size="sm"
          className="view3d__tool"
          active={grid}
          disabled={disabled}
          aria-pressed={grid}
          onClick={() => setGrid((value) => !value)}
        />
        <IconButton
          label="Axes"
          icon={Axis3D}
          size="sm"
          className="view3d__tool"
          active={axes}
          disabled={disabled}
          aria-pressed={axes}
          onClick={() => setAxes((value) => !value)}
        />
        <IconButton
          label="Edges"
          icon={SquareDashed}
          size="sm"
          className="view3d__tool"
          active={edges}
          disabled={disabled}
          aria-pressed={edges}
          onClick={() => setEdges((value) => !value)}
        />
        <IconButton
          label="Measure"
          icon={Ruler}
          size="sm"
          className="view3d__tool"
          active={measureActive}
          disabled={disabled || Boolean(onFeaturePick)}
          aria-pressed={measureActive}
          tooltip="Measure two points on the mesh"
          onClick={toggleMeasure}
        />
        {analysisOverlay ? (
          <IconButton
            label={analysisOverlay.visible ? 'Hide FEA heatmap' : 'Show FEA heatmap'}
            icon={Activity}
            size="sm"
            className="view3d__tool"
            active={analysisOverlay.visible}
            disabled={disabled}
            aria-pressed={analysisOverlay.visible}
            tooltip={analysisOverlay.visible ? 'Hide 3D analysis heatmap' : 'Show 3D analysis heatmap'}
            onClick={() => setOverlayVisible(design.design_id, !analysisOverlay.visible)}
          />
        ) : null}
        {onOpenExport ? (
          <IconButton
            label="Export design"
            icon={Download}
            size="sm"
            className="view3d__tool"
            disabled={disabled}
            tooltip="Export this design"
            onClick={onOpenExport}
          />
        ) : null}
        <span className="view3d__divider" aria-hidden="true" />
        <div className="result-segmented" role="radiogroup" aria-label="Render mode">
          {RENDER_MODES.map((mode) => (
            <button
              key={mode.value}
              type="button"
              role="radio"
              aria-checked={renderMode === mode.value}
              className="result-segmented__option"
              data-active={renderMode === mode.value ? 'true' : 'false'}
              disabled={disabled}
              onClick={() => setRenderMode(mode.value)}
            >
              {mode.label}
            </button>
          ))}
        </div>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button
              size="sm"
              variant="ghost"
              className="view3d__view-trigger"
              disabled={disabled}
              aria-label="Standard view"
            >
              View
              <ChevronDown size={12} strokeWidth={1.5} aria-hidden="true" />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="menu-content" align="end" sideOffset={4}>
              <DropdownMenu.Label className="menu-label">Standard views</DropdownMenu.Label>
              {(['iso', 'front', 'top', 'right'] as const).map((viewName) => (
                <DropdownMenu.Item
                  key={viewName}
                  className="menu-item"
                  onSelect={() => setStandardView(viewName)}
                >
                  {viewName === 'iso' ? 'Isometric' : viewName[0]?.toUpperCase() + viewName.slice(1)}
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator className="menu-separator" />
              <DropdownMenu.Label className="menu-label">Navigation</DropdownMenu.Label>
              {(['trackpad', 'mouse'] as const).map((mode) => (
                <DropdownMenu.CheckboxItem key={mode} className="menu-item" checked={navigation === mode} onSelect={() => { setNavigation(mode); viewerRef.current?.setNavigationMode(mode); }}>
                  {navigation === mode ? '✓ ' : ''}{mode === 'mouse' ? 'CAD mouse (middle-button orbit)' : 'Standard (left-drag orbit)'}
                </DropdownMenu.CheckboxItem>
              ))}
              <DropdownMenu.Label className="menu-label">Projection</DropdownMenu.Label>
              {(['perspective', 'orthographic'] as const).map((mode) => (
                <DropdownMenu.CheckboxItem key={mode} className="menu-item" checked={projection === mode} onSelect={() => { setProjection(mode); viewerRef.current?.setProjection(mode); }}>
                  {projection === mode ? '✓ ' : ''}{mode === 'perspective' ? 'Perspective' : 'Orthographic'}
                </DropdownMenu.CheckboxItem>
              ))}
              <DropdownMenu.Item className="menu-item" onSelect={() => setShowHint(true)}>Gesture help</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        {measurement ? (
          <Badge tone="neutral" title="Point-to-point distance on the imported mesh">
            {measurement.label}
          </Badge>
        ) : null}
      </div>
    </div>
  );
}

/** The part index a selection points at: a part, or the part of a feature. */
export function selectedPartIndex(
  selection: { designId: string; id: string } | null,
  designId: string,
): number | null {
  if (!selection || selection.designId !== designId) return null;
  const match = /^component-(\d+)/.exec(selection.id);
  return match ? Number(match[1]) : null;
}

/** The `[first triangle, count]` ranges of one part. */
export function partRanges(parts: DesignViewParts | undefined, part: number): [number, number][] | null {
  if (!parts) return null;
  const ranges: [number, number][] = [];
  let at = 0;
  for (const [index, count] of parts.runs) {
    if (index === part) ranges.push([at, count]);
    at += count;
  }
  return ranges.length > 0 ? ranges : null;
}

/** The part a triangle belongs to, or null when no part holds it. */
export function partAtTriangle(parts: DesignViewParts, triangle: number): number | null {
  let at = 0;
  for (const [index, count] of parts.runs) {
    if (triangle < at + count) return index >= 0 ? index : null;
    at += count;
  }
  return null;
}
