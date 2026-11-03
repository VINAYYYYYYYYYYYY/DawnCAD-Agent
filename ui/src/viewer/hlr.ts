/**
 * The third-angle HLR sheet.
 *
 * The backend returns view-plane millimetres per drawing view: `front` looks
 * from -Y with +X right and +Z up, `top` from +Z with +X right and +Y up,
 * `right` from +X with +Y right and +Z up, and `iso` from (+X, -Y, +Z).
 * SVG's y axis points down, so every placement flips v once when projecting.
 *
 * The three orthographic views share one scale; the isometric view has its
 * own. Nothing here prints a scale ratio, and every dimension is the measured
 * envelope the backend reported, never a measured-from-pixels value.
 */

import type {
  Bounds,
  DrawingPolyline,
  DrawingResponse,
  DrawingView,
} from '../api/types';
import type { DrawingViewName, SectionPlane } from '../lib/ids';
import { formatDimension, formatNumber } from '../lib/format';

export const HLR_WIDTH = 840;
export const HLR_HEIGHT = 600;
const ISO_CELL: HlrCell = { x: 16, y: 34, width: 344, height: 550 };
const ORTHO_AREA: HlrCell = { x: 372, y: 34, width: 452, height: 550 };
const COLUMN_GAP = 30;

export interface HlrCell {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HlrDataBounds {
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
}

export interface HlrPlacement {
  name: DrawingViewName;
  label: string;
  cell: HlrCell;
  dataBounds: HlrDataBounds;
  scale: number;
  centerU: number;
  centerV: number;
}

export interface HlrCallout {
  placement: DrawingViewName;
  orientation: 'horizontal' | 'vertical';
  label: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  textX: number;
  textY: number;
  rotate: number;
}

export interface HlrSectionState {
  plane: SectionPlane;
  offsetMm: number;
}

export interface HlrSectionTrace {
  placement: DrawingViewName;
  orientation: 'horizontal' | 'vertical';
  label: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  textX: number;
  textY: number;
}

export interface HlrLayout {
  width: number;
  height: number;
  placements: Record<DrawingViewName, HlrPlacement | null>;
  cells: Record<DrawingViewName, HlrCell>;
  note: HlrCell;
  callouts: HlrCallout[];
  isoEnvelope: string | null;
  sectionTraces: HlrSectionTrace[];
}

const VIEW_AXES: Record<Exclude<DrawingViewName, 'iso'>, readonly [string, string]> = {
  front: ['X', 'Z'],
  top: ['X', 'Y'],
  right: ['Y', 'Z'],
};

const PLANE_NORMAL: Record<SectionPlane, string> = {
  XY: 'Z',
  XZ: 'Y',
  YZ: 'X',
};

const VIEW_LABELS: Record<DrawingViewName, string> = {
  front: 'Front',
  top: 'Top',
  right: 'Right',
  iso: 'Isometric',
};

const VIEW_SECONDARY: Record<DrawingViewName, string> = {
  front: 'X / Z',
  top: 'X / Y',
  right: 'Y / Z',
  iso: 'from +X, -Y, +Z',
};

export function viewLabel(name: DrawingViewName): string {
  return VIEW_LABELS[name];
}

export function viewAxesLabel(name: DrawingViewName): string {
  return VIEW_SECONDARY[name];
}

function cleanNumber(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function numericText(value: number): string {
  const rounded = Math.round(cleanNumber(value) * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

function allPolylines(view: DrawingView): DrawingPolyline[] {
  return [...view.visible, ...view.hidden];
}

export function polylinesBounds(polylines: readonly DrawingPolyline[]): HlrDataBounds | null {
  let minU = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let minV = Number.POSITIVE_INFINITY;
  let maxV = Number.NEGATIVE_INFINITY;
  for (const polyline of polylines) {
    for (const point of polyline.points) {
      const [u, v] = point;
      if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  }
  if (!Number.isFinite(minU) || !Number.isFinite(maxU)) return null;
  return { minU, maxU, minV, maxV };
}

function boundsWidth(bounds: HlrDataBounds | null): number {
  return bounds ? bounds.maxU - bounds.minU : 0;
}

function boundsHeight(bounds: HlrDataBounds | null): number {
  return bounds ? bounds.maxV - bounds.minV : 0;
}

export function projectHlr(
  placement: HlrPlacement,
  u: number,
  v: number,
): { x: number; y: number } {
  return {
    x: placement.cell.x + placement.cell.width / 2 + (u - placement.centerU) * placement.scale,
    y: placement.cell.y + placement.cell.height / 2 - (v - placement.centerV) * placement.scale,
  };
}

function makePlacement(
  name: DrawingViewName,
  dataBounds: HlrDataBounds,
  cell: HlrCell,
  scaleLimit: number,
  padding = 0,
): HlrPlacement {
  const innerWidth = Math.max(1, cell.width - padding * 2);
  const innerHeight = Math.max(1, cell.height - padding * 2);
  const width = Math.max(boundsWidth(dataBounds), 1e-6);
  const height = Math.max(boundsHeight(dataBounds), 1e-6);
  const scale = Math.max(0.0001, Math.min(scaleLimit, innerWidth / width, innerHeight / height));
  return {
    name,
    label: VIEW_LABELS[name],
    cell,
    dataBounds,
    scale,
    centerU: (dataBounds.minU + dataBounds.maxU) / 2,
    centerV: (dataBounds.minV + dataBounds.maxV) / 2,
  };
}

export function pathForPolylines(
  polylines: readonly DrawingPolyline[],
  placement: HlrPlacement,
): string {
  const parts: string[] = [];
  for (const polyline of polylines) {
    if (polyline.points.length < 2) continue;
    let subpath = '';
    for (let index = 0; index < polyline.points.length; index += 1) {
      const point = polyline.points[index];
      if (!point) continue;
      const projected = projectHlr(placement, point[0], point[1]);
      subpath += `${index === 0 ? 'M' : 'L'}${numericText(projected.x)} ${numericText(projected.y)}`;
    }
    if (polyline.closed) subpath += 'Z';
    if (subpath.length > 0) parts.push(subpath);
  }
  return parts.join('');
}

export function pathsForView(
  view: DrawingView | undefined,
  placement: HlrPlacement,
): { visible: string; hidden: string } {
  if (!view) return { visible: '', hidden: '' };
  return {
    visible: pathForPolylines(view.visible, placement),
    hidden: pathForPolylines(view.hidden, placement),
  };
}

function orthoSize(
  front: HlrDataBounds | null,
  top: HlrDataBounds | null,
  right: HlrDataBounds | null,
): { x: number; y: number; z: number } {
  const x = Math.max(boundsWidth(front) || 1, boundsWidth(top) || 1);
  const y = Math.max(boundsHeight(top) || 1, boundsWidth(right) || 1);
  const z = Math.max(boundsHeight(front) || 1, boundsHeight(right) || 1);
  return { x: Math.max(0.01, x), y: Math.max(0.01, y), z: Math.max(0.01, z) };
}

function calloutsFor(
  name: Exclude<DrawingViewName, 'iso'>,
  placement: HlrPlacement,
  bounds: Bounds | null,
): HlrCallout[] {
  if (!bounds) return [];
  const [minX, minY, minZ] = bounds.min;
  const [maxX, maxY, maxZ] = bounds.max;
  const size = { X: maxX - minX, Y: maxY - minY, Z: maxZ - minZ };
  if (![size.X, size.Y, size.Z].every((value) => Number.isFinite(value) && value >= 0)) {
    return [];
  }
  const [horizontalAxis, verticalAxis] = VIEW_AXES[name];
  const callouts: HlrCallout[] = [];
  const cell = placement.cell;
  const horizontalValue =
    horizontalAxis === 'X' ? size.X : horizontalAxis === 'Y' ? size.Y : size.Z;
  const verticalValue = verticalAxis === 'X' ? size.X : verticalAxis === 'Y' ? size.Y : size.Z;
  const bottom = cell.y + cell.height - 1;
  const left = cell.x + 1;
  callouts.push({
    placement: name,
    orientation: 'horizontal',
    label: `${horizontalAxis} ${formatDimension(horizontalValue)}`,
    x1: cell.x + 8,
    y1: bottom,
    x2: cell.x + cell.width - 8,
    y2: bottom,
    textX: cell.x + cell.width / 2,
    textY: bottom - 5,
    rotate: 0,
  });
  callouts.push({
    placement: name,
    orientation: 'vertical',
    label: `${verticalAxis} ${formatDimension(verticalValue)}`,
    x1: left,
    y1: cell.y + 8,
    x2: left,
    y2: cell.y + cell.height - 8,
    textX: left + 10,
    textY: cell.y + cell.height / 2,
    rotate: -90,
  });
  return callouts;
}

function sectionTraces(
  placements: Record<DrawingViewName, HlrPlacement | null>,
  bounds: Bounds | null,
  section: HlrSectionState | null | undefined,
): HlrSectionTrace[] {
  if (!section || !Number.isFinite(section.offsetMm) || !bounds) return [];
  const normal = PLANE_NORMAL[section.plane];
  const traces: HlrSectionTrace[] = [];
  for (const name of ['front', 'top', 'right'] as const) {
    const placement = placements[name];
    if (!placement) continue;
    const [horizontalAxis, verticalAxis] = VIEW_AXES[name];
    const cell = placement.cell;
    const label = `${section.plane} · ${formatDimension(section.offsetMm)}`;
    if (normal === verticalAxis) {
      const dataMin = placement.dataBounds.minV;
      const dataMax = placement.dataBounds.maxV;
      if (section.offsetMm < dataMin - 1e-6 || section.offsetMm > dataMax + 1e-6) continue;
      const y = projectHlr(placement, placement.centerU, section.offsetMm).y;
      traces.push({
        placement: name,
        orientation: 'horizontal',
        label,
        x1: cell.x + 4,
        y1: y,
        x2: cell.x + cell.width - 4,
        y2: y,
        textX: cell.x + 8,
        textY: y - 4,
      });
    } else if (normal === horizontalAxis) {
      const dataMin = placement.dataBounds.minU;
      const dataMax = placement.dataBounds.maxU;
      if (section.offsetMm < dataMin - 1e-6 || section.offsetMm > dataMax + 1e-6) continue;
      const x = projectHlr(placement, section.offsetMm, placement.centerV).x;
      traces.push({
        placement: name,
        orientation: 'vertical',
        label,
        x1: x,
        y1: cell.y + 4,
        x2: x,
        y2: cell.y + cell.height - 4,
        textX: x + 4,
        textY: cell.y + 10,
      });
    }
  }
  return traces;
}

/**
 * Lay out the four views: isometric on the left; top above front, right of
 * front. The top-right cell is intentionally empty and carries the
 * third-angle note.
 */
export function buildHlrLayout(
  response: DrawingResponse,
  bounds: Bounds | null,
  section?: HlrSectionState | null,
): HlrLayout {
  const views = new Map<string, DrawingView>();
  for (const view of response.views) views.set(view.name, view);

  const frontView = views.get('front');
  const topView = views.get('top');
  const rightView = views.get('right');
  const isoView = views.get('iso');

  const frontBounds = frontView ? polylinesBounds(allPolylines(frontView)) : null;
  const topBounds = topView ? polylinesBounds(allPolylines(topView)) : null;
  const rightBounds = rightView ? polylinesBounds(allPolylines(rightView)) : null;
  const isoBounds = isoView ? polylinesBounds(allPolylines(isoView)) : null;

  const size = orthoSize(frontBounds, topBounds, rightBounds);
  const availableWidth = ORTHO_AREA.width - COLUMN_GAP;
  const availableHeight = ORTHO_AREA.height - COLUMN_GAP;
  const commonScale =
    Math.min(availableWidth / (size.x + size.y), availableHeight / (size.y + size.z)) * 0.86;
  const scale = Number.isFinite(commonScale) && commonScale > 0 ? commonScale : 1;

  const columnOne = size.x * scale;
  const columnTwo = size.y * scale;
  const rowOne = size.y * scale;
  const rowTwo = size.z * scale;
  const usedWidth = columnOne + COLUMN_GAP + columnTwo;
  const usedHeight = rowOne + COLUMN_GAP + rowTwo;
  const originX = ORTHO_AREA.x + (ORTHO_AREA.width - usedWidth) / 2;
  const originY = ORTHO_AREA.y + (ORTHO_AREA.height - usedHeight) / 2;

  const cells: Record<DrawingViewName, HlrCell> = {
    iso: ISO_CELL,
    top: { x: originX, y: originY, width: columnOne, height: rowOne },
    front: {
      x: originX,
      y: originY + rowOne + COLUMN_GAP,
      width: columnOne,
      height: rowTwo,
    },
    right: {
      x: originX + columnOne + COLUMN_GAP,
      y: originY + rowOne + COLUMN_GAP,
      width: columnTwo,
      height: rowTwo,
    },
  };

  const placements: Record<DrawingViewName, HlrPlacement | null> = {
    iso: isoBounds ? makePlacement('iso', isoBounds, cells.iso, Number.POSITIVE_INFINITY, 22) : null,
    top: topBounds ? makePlacement('top', topBounds, cells.top, scale) : null,
    front: frontBounds ? makePlacement('front', frontBounds, cells.front, scale) : null,
    right: rightBounds ? makePlacement('right', rightBounds, cells.right, scale) : null,
  };

  const callouts: HlrCallout[] = [];
  if (placements.front) callouts.push(...calloutsFor('front', placements.front, bounds));
  if (placements.top) callouts.push(...calloutsFor('top', placements.top, bounds));
  if (placements.right) callouts.push(...calloutsFor('right', placements.right, bounds));

  let isoEnvelope: string | null = null;
  if (bounds) {
    const [minX, minY, minZ] = bounds.min;
    const [maxX, maxY, maxZ] = bounds.max;
    const x = maxX - minX;
    const y = maxY - minY;
    const z = maxZ - minZ;
    if ([x, y, z].every((value) => Number.isFinite(value) && value >= 0)) {
      isoEnvelope = `Measured envelope · X ${formatNumber(x)} · Y ${formatNumber(y)} · Z ${formatNumber(z)} mm`;
    }
  }

  return {
    width: HLR_WIDTH,
    height: HLR_HEIGHT,
    placements,
    cells,
    note: {
      x: originX + columnOne + COLUMN_GAP,
      y: originY,
      width: columnTwo,
      height: rowOne,
    },
    callouts,
    isoEnvelope,
    sectionTraces: sectionTraces(placements, bounds, section),
  };
}
