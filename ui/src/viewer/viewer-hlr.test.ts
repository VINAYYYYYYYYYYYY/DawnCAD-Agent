import { describe, expect, it } from 'vitest';

import { makeDrawing } from '../components/result/result-fixtures';
import {
  buildHlrLayout,
  pathForPolylines,
  pathsForView,
  polylinesBounds,
  projectHlr,
} from './hlr';

const BOUNDS = {
  min: [0, 0, 0] as [number, number, number],
  max: [60, 45, 40] as [number, number, number],
};

describe('the third-angle HLR layout', () => {
  it('puts iso on the left, top above front and right of front', () => {
    const layout = buildHlrLayout(makeDrawing(), BOUNDS);
    const iso = layout.cells.iso;
    const top = layout.cells.top;
    const front = layout.cells.front;
    const right = layout.cells.right;
    expect(iso.x).toBeLessThan(top.x);
    expect(top.y).toBeLessThan(front.y);
    expect(right.x).toBeGreaterThan(front.x);
    expect(top.x).toBeCloseTo(front.x);
    expect(right.y).toBeCloseTo(front.y);
    expect(layout.note.x).toBeGreaterThan(top.x);
    expect(layout.note.y).toBeCloseTo(top.y);
    expect(layout.placements.front?.scale).toBeCloseTo(layout.placements.top?.scale ?? -1);
    expect(layout.placements.right?.scale).toBeCloseTo(layout.placements.front?.scale ?? -1);
  });

  it('flips v once so +Z and +Y point up on the sheet', () => {
    const layout = buildHlrLayout(makeDrawing(), BOUNDS);
    const front = layout.placements.front;
    expect(front).not.toBeNull();
    if (!front) return;
    const low = projectHlr(front, 30, 0);
    const high = projectHlr(front, 30, 40);
    expect(high.y).toBeLessThan(low.y);
  });

  it('draws the measured envelope callouts for each orthographic view', () => {
    const layout = buildHlrLayout(makeDrawing(), BOUNDS);
    const labels = layout.callouts.map((callout) => callout.label);
    expect(labels).toContain('X 60.00 mm');
    expect(labels).toContain('Y 45.00 mm');
    expect(labels).toContain('Z 40.00 mm');
    expect(layout.isoEnvelope).toBe(
      'Measured envelope · X 60.00 · Y 45.00 · Z 40.00 mm',
    );
  });

  it('omits callouts and the iso envelope when the backend reported no bounds', () => {
    const layout = buildHlrLayout(makeDrawing(), null);
    expect(layout.callouts).toEqual([]);
    expect(layout.isoEnvelope).toBeNull();
  });

  it('marks an absent view as null but keeps its third-angle cell', () => {
    const drawing = makeDrawing();
    drawing.views = drawing.views.filter((view) => view.name !== 'top');
    const layout = buildHlrLayout(drawing, BOUNDS);
    expect(layout.placements.top).toBeNull();
    expect(layout.cells.top.width).toBeGreaterThan(0);
  });

  it('writes visible and hidden path data, closing only closed polylines', () => {
    const drawing = makeDrawing();
    const layout = buildHlrLayout(drawing, BOUNDS);
    const front = layout.placements.front;
    expect(front).not.toBeNull();
    if (!front) return;
    const view = drawing.views.find((entry) => entry.name === 'front');
    const paths = pathsForView(view, front);
    expect(paths.visible).toContain('M');
    expect(paths.visible).toContain('Z');
    expect(paths.hidden).toContain('M');
    expect(paths.hidden).not.toContain('Z');
    expect(pathForPolylines([], front)).toBe('');
  });

  it('draws the shared section trace where the plane cuts a view', () => {
    const layout = buildHlrLayout(makeDrawing(), BOUNDS, { plane: 'XZ', offsetMm: 22.5 });
    expect(layout.sectionTraces.length).toBeGreaterThan(0);
    for (const trace of layout.sectionTraces) {
      expect(trace.label).toBe('XZ · 22.50 mm');
      expect(trace.placement === 'top' || trace.placement === 'right').toBe(true);
    }
    const noTrace = buildHlrLayout(makeDrawing(), BOUNDS, { plane: 'XY', offsetMm: 500 });
    expect(noTrace.sectionTraces).toEqual([]);
  });

  it('computes polyline bounds from both visible and hidden edges', () => {
    const bounds = polylinesBounds([
      { points: [[1, 2]], closed: false, point_count: 1 },
      { points: [[-3, 8]], closed: false, point_count: 1 },
    ]);
    expect(bounds).toEqual({ minU: -3, maxU: 1, minV: 2, maxV: 8 });
  });
});
