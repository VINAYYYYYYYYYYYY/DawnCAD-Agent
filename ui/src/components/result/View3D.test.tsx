import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { makeDesign } from './result-fixtures';
import { View3D } from './View3D';

const sceneMock = vi.hoisted(() => ({ createViewerScene: vi.fn() }));

vi.mock('../../viewer/scene', () => ({
  createViewerScene: sceneMock.createViewerScene,
}));

interface CapturedOptions {
  onTap?: (clientX: number, clientY: number) => void;
  onCameraChange?: () => void;
}

function fakeHandle() {
  return {
    render: vi.fn(),
    fit: vi.fn(),
    resetView: vi.fn(),
    setStandardView: vi.fn(),
    setNavigationMode: vi.fn(),
    setProjection: vi.fn(),
    orbitBy: vi.fn(),
    zoomBy: vi.fn(),
    setRenderMode: vi.fn(),
    setGrid: vi.fn(),
    setAxes: vi.fn(),
    setEdges: vi.fn(),
    setSection: vi.fn(),
    setMeasurePoints: vi.fn(),
    pick: vi.fn(),
    project: vi.fn(() => ({ x: 120, y: 80 })),
    dispose: vi.fn(),
  };
}

let captured: CapturedOptions | null = null;
let handle: ReturnType<typeof fakeHandle>;

beforeEach(() => {
  captured = null;
  handle = fakeHandle();
  sceneMock.createViewerScene.mockReset();
  sceneMock.createViewerScene.mockImplementation((options: CapturedOptions) => {
    captured = options;
    return handle;
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('the 3D result viewer', () => {
  it('passes a clicked mesh point to exact feature inspection and disables the mesh ruler', () => {
    const onFeaturePick = vi.fn();
    handle.pick.mockReturnValue({ x: 2, y: 3, z: 4 });
    render(<View3D design={makeDesign()} onFeaturePick={onFeaturePick} />);
    expect(screen.getByRole('button', { name: 'Measure' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reset view' })).toBeEnabled();
    act(() => captured?.onTap?.(20, 20));
    expect(onFeaturePick).toHaveBeenCalledWith([2, 3, 4]);
  });
  it('mounts one focusable canvas with provenance and the full toolbar', () => {
    render(<View3D design={makeDesign()} />);
    const canvas = screen.getByRole('img', { name: /OpenCascade import/ });
    expect(canvas).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('button', { name: 'Fit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Grid' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Axes' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Edges' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Measure' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText(/measured by FreeCAD 1\.1\.4/i)).toBeInTheDocument();
    expect(screen.getByText(/1 solid · 12 triangles/)).toBeInTheDocument();
    expect(
      screen.getByText(/View: OpenCascade import \(view-only\) of the FreeCAD STEP/),
    ).toBeInTheDocument();
  });

  it('toggles render mode, grid, axes and edges without rebuilding the scene', async () => {
    render(<View3D design={makeDesign()} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Flat' }));
    expect(handle.setRenderMode).toHaveBeenCalledWith('flat');
    await userEvent.click(screen.getByRole('button', { name: 'Grid' }));
    expect(handle.setGrid).toHaveBeenCalledWith(false);
    await userEvent.click(screen.getByRole('button', { name: 'Axes' }));
    expect(handle.setAxes).toHaveBeenCalledWith(false);
    await userEvent.click(screen.getByRole('button', { name: 'Edges' }));
    expect(handle.setEdges).toHaveBeenCalledWith(false);
    expect(sceneMock.createViewerScene).toHaveBeenCalledTimes(1);
  });

  it('measures two picks and announces the mesh distance honestly', async () => {
    handle.pick
      .mockReturnValueOnce({ x: 0, y: 0, z: 0 })
      .mockReturnValueOnce({ x: 10, y: 0, z: 0 });
    render(<View3D design={makeDesign()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Measure' }));
    expect(screen.getByText('Click the first point on the mesh.')).toBeInTheDocument();
    act(() => captured?.onTap?.(20, 20));
    expect(handle.setMeasurePoints).toHaveBeenCalledWith({ x: 0, y: 0, z: 0 }, null);
    act(() => captured?.onTap?.(40, 40));
    expect(handle.setMeasurePoints).toHaveBeenLastCalledWith(
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
    );
    expect(screen.getAllByText('10.00 mm').length).toBeGreaterThan(0);
    expect(screen.getByText(/point-to-point on the imported mesh.*X 10.00 mm, Y 0.00 mm, Z 0.00 mm/)).toBeInTheDocument();
  });

  it('fits and uses the standard-view menu through the scene handle', async () => {
    render(<View3D design={makeDesign()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Fit' }));
    expect(handle.fit).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Standard view' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Front' }));
    expect(handle.setStandardView).toHaveBeenCalledWith('front');
    await userEvent.click(screen.getByRole('button', { name: 'Reset view' }));
    expect(handle.resetView).toHaveBeenCalled();
  });


  it('changes navigation and projection from the view menu', async () => {
    render(<View3D design={makeDesign()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Standard view' }));
    await userEvent.click(await screen.findByRole('menuitemcheckbox', { name: /CAD mouse/ }));
    expect(handle.setNavigationMode).toHaveBeenCalledWith('mouse');
    await userEvent.click(screen.getByRole('button', { name: 'Standard view' }));
    await userEvent.click(await screen.findByRole('menuitemcheckbox', { name: /Orthographic/ }));
    expect(handle.setProjection).toHaveBeenCalledWith('orthographic');
    await userEvent.click(screen.getByRole('button', { name: 'Top view' }));
    expect(handle.setStandardView).toHaveBeenCalledWith('top');
  });

  it('turns a third pick into a new measurement', async () => {
    handle.pick
      .mockReturnValueOnce({ x: 0, y: 0, z: 0 })
      .mockReturnValueOnce({ x: 10, y: 0, z: 0 })
      .mockReturnValueOnce({ x: 5, y: 5, z: 5 });
    render(<View3D design={makeDesign()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Measure' }));
    act(() => captured?.onTap?.(10, 10));
    act(() => captured?.onTap?.(20, 20));
    act(() => captured?.onTap?.(30, 30));
    expect(handle.setMeasurePoints).toHaveBeenLastCalledWith({ x: 5, y: 5, z: 5 }, null);
  });

  it('orbits with the arrow keys and zooms with plus and minus', async () => {
    render(<View3D design={makeDesign()} />);
    const canvas = screen.getByRole('img', { name: /OpenCascade import/ });
    canvas.focus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(handle.orbitBy).toHaveBeenCalled();
    await userEvent.keyboard('+');
    expect(handle.zoomBy).toHaveBeenCalled();
    await userEvent.keyboard('-');
    await userEvent.keyboard('0');
    expect(handle.resetView).toHaveBeenCalled();
  });

  it('shows the backend warnings and the truncation sentence when it applies', () => {
    const design = makeDesign({
      view: {
        ...makeDesign().view,
        warnings: ['the view was truncated at 20,000 points'],
      },
    });
    render(<View3D design={design} />);
    expect(screen.getByText('View truncated by the backend.')).toBeInTheDocument();
    expect(screen.getByText(/truncated at 20,000 points/)).toBeInTheDocument();
  });

  it('has an honest no-mesh state instead of an empty canvas', () => {
    const design = makeDesign({
      view: {
        ...makeDesign().view,
        positions: [],
        indices: [],
      },
    });
    render(<View3D design={design} />);
    expect(screen.getByText('No mesh reported')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('reports a renderer failure and retries on request', async () => {
    sceneMock.createViewerScene.mockImplementationOnce(() => {
      throw new Error('WebGL is not available');
    });
    render(<View3D design={makeDesign()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('WebGL is not available');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(sceneMock.createViewerScene).toHaveBeenCalledTimes(2);
  });
});

describe('the 3D canvas Escape contract', () => {
  it('lets Escape bubble when no measurement is active', () => {
    render(<View3D design={makeDesign()} />);
    const canvas = screen.getByRole('img', { name: /OpenCascade import/ });
    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    canvas.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('consumes the first Escape that clears an active measurement', async () => {
    const listener = vi.fn();
    window.addEventListener('keydown', listener);
    render(<View3D design={makeDesign()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Measure' }));
    const canvas = screen.getByRole('img', { name: /OpenCascade import/ });
    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      canvas.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(listener).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Measure' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    window.removeEventListener('keydown', listener);
  });
});
