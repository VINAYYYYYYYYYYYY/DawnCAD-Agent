import { afterEach, describe, expect, it, vi } from 'vitest';

import { makeDesign } from '../components/result/result-fixtures';
import { createViewerScene } from './scene';

const rendererSpies = vi.hoisted(() => ({
  render: vi.fn(),
  dispose: vi.fn(),
  setSize: vi.fn(),
  setPixelRatio: vi.fn(),
}));

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>();
  class FakeWebGLRenderer {
    domElement: HTMLCanvasElement;
    outputColorSpace = '';

    constructor(parameters: { canvas: HTMLCanvasElement }) {
      this.domElement = parameters.canvas;
    }

    setPixelRatio(value: number): void {
      rendererSpies.setPixelRatio(value);
    }

    setSize(width: number, height: number): void {
      rendererSpies.setSize(width, height);
    }

    render(): void {
      rendererSpies.render();
    }

    dispose(): void {
      rendererSpies.dispose();
    }
  }
  return { ...actual, WebGLRenderer: FakeWebGLRenderer };
});

let canvas: HTMLCanvasElement | null = null;

function makeCanvas(): HTMLCanvasElement {
  canvas = document.createElement('canvas');
  canvas.width = 420;
  canvas.height = 320;
  document.body.appendChild(canvas);
  return canvas;
}

afterEach(() => {
  canvas?.remove();
  canvas = null;
  vi.clearAllMocks();
});

describe('the Three.js scene', () => {
  it('builds the mesh, renders once and disposes every resource', () => {
    const design = makeDesign();
    const handle = createViewerScene({
      canvas: makeCanvas(),
      mesh: design.view,
      renderMode: 'clay',
      grid: true,
      axes: true,
      edges: true,
    });
    expect(rendererSpies.render).toHaveBeenCalled();
    expect(rendererSpies.setSize).toHaveBeenCalled();
    expect(rendererSpies.setPixelRatio).toHaveBeenCalled();
    handle.setRenderMode('flat');
    handle.setGrid(false);
    handle.setAxes(false);
    handle.setEdges(false);
    handle.setSection({ plane: 'XY', offsetMm: 12.5 });
    handle.setMeasurePoints({ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 });
    handle.setStandardView('front');
    handle.orbitBy(0.1, -0.1);
    handle.zoomBy(1.2);
    handle.fit();
    handle.resetView();
    expect(handle.project({ x: 0, y: 0, z: 0 })).not.toBeNull();
    handle.dispose();
    expect(rendererSpies.dispose).toHaveBeenCalledTimes(1);
  });

  it('refuses an empty triangulation with a clear message', () => {
    const design = makeDesign();
    expect(() =>
      createViewerScene({
        canvas: makeCanvas(),
        mesh: { ...design.view, positions: [], indices: [] },
        renderMode: 'clay',
        grid: true,
        axes: true,
        edges: true,
      }),
    ).toThrow('The backend returned no triangles for this design.');
  });
});
