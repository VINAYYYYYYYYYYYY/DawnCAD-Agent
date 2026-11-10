import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeDesign, makeDrawing } from './result-fixtures';
import { Drawing2D } from './Drawing2D';
import { clearDrawingCache } from './useDrawing';

const api = vi.hoisted(() => ({ getDrawing: vi.fn() }));
const raster = vi.hoisted(() => ({ saveSvgAsPng: vi.fn() }));

vi.mock('../../api/design', () => ({ getDrawing: api.getDrawing }));
vi.mock('../../viewer/raster', () => ({ saveSvgAsPng: raster.saveSvgAsPng }));

beforeEach(() => {
  clearDrawingCache();
  api.getDrawing.mockReset();
  raster.saveSvgAsPng.mockReset();
  raster.saveSvgAsPng.mockResolvedValue(undefined);
});

describe('the 2D HLR tab', () => {
  it('loads all views once, draws visible and hidden strokes, and mounts no canvas', async () => {
    api.getDrawing.mockResolvedValue(makeDrawing());
    const { container } = render(<Drawing2D design={makeDesign()} />);
    expect(screen.getByText('Loading drawing…')).toBeInTheDocument();
    const sheet = await screen.findByRole('img', { name: /2D drawing of L-bracket 03/ });
    expect(sheet).toBeInTheDocument();
    await waitFor(() => expect(container.querySelector('.hlr-visible')).not.toBeNull());
    expect(container.querySelector('.hlr-hidden')).not.toBeNull();
    expect(container.querySelector('canvas')).toBeNull();
    expect(
      screen.getByText(/OpenCascade hidden-line drawing of the imported STEP/),
    ).toBeInTheDocument();
    expect(screen.getByText(/no scale claim/)).toBeInTheDocument();
    expect(screen.getByText(/measured by FreeCAD 1\.1\.4/)).toBeInTheDocument();
    expect(api.getDrawing).toHaveBeenCalledTimes(1);
  });

  it('renders the backend error verbatim and retries the drawing request', async () => {
    api.getDrawing.mockRejectedValueOnce(new Error('the HLR kernel failed'));
    render(<Drawing2D design={makeDesign()} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('the HLR kernel failed');
    api.getDrawing.mockResolvedValueOnce(makeDrawing());
    await userEvent.click(screen.getByRole('button', { name: 'Retry drawing' }));
    expect(await screen.findByRole('img', { name: /2D drawing/ })).toBeInTheDocument();
    expect(api.getDrawing).toHaveBeenCalledTimes(2);
  });

  it('shows the explicit truncation state and the per-view marker', async () => {
    api.getDrawing.mockResolvedValue(makeDrawing());
    render(<Drawing2D design={makeDesign()} />);
    await screen.findByRole('img', { name: /2D drawing/ });
    expect(screen.getByText(/Truncated: 19 of 20,000 points kept/)).toBeInTheDocument();
    expect(screen.getByText(/Right · Truncated/)).toBeInTheDocument();
  });

  it('reuses one drawing request for the same design across remounts', async () => {
    api.getDrawing.mockResolvedValue(makeDrawing());
    const first = render(<Drawing2D design={makeDesign()} />);
    await screen.findByRole('img', { name: /2D drawing/ });
    first.unmount();
    render(<Drawing2D design={makeDesign()} />);
    await screen.findByRole('img', { name: /2D drawing/ });
    expect(api.getDrawing).toHaveBeenCalledTimes(1);
  });

  it('marks a view the backend did not return without inventing geometry', async () => {
    const drawing = makeDrawing();
    drawing.views = drawing.views.filter((view) => view.name !== 'top');
    api.getDrawing.mockResolvedValue(drawing);
    render(<Drawing2D design={makeDesign()} />);
    await screen.findByRole('img', { name: /2D drawing/ });
    expect(screen.getByText('View not returned')).toBeInTheDocument();
  });

  it('toggles the measured-envelope dimensions', async () => {
    api.getDrawing.mockResolvedValue(makeDrawing());
    render(<Drawing2D design={makeDesign()} />);
    await screen.findByRole('img', { name: /2D drawing/ });
    expect(screen.getAllByText('X 60.00 mm').length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('button', { name: 'Dimensions' }));
    expect(screen.queryAllByText('X 60.00 mm').length).toBe(0);
  });

  it('shows the shared section trace only when a section was resolved', async () => {
    api.getDrawing.mockResolvedValue(makeDrawing());
    const { rerender } = render(<Drawing2D design={makeDesign()} />);
    await screen.findByRole('img', { name: /2D drawing/ });
    expect(screen.queryByText('XZ · 22.50 mm')).toBeNull();
    rerender(<Drawing2D design={makeDesign()} section={{ plane: 'XZ', offsetMm: 22.5 }} />);
    expect(screen.getAllByText('XZ · 22.50 mm').length).toBeGreaterThan(0);
  });

  it('zooms around a live percentage and fits back to 100%', async () => {
    api.getDrawing.mockResolvedValue(makeDrawing());
    render(<Drawing2D design={makeDesign()} />);
    await screen.findByRole('img', { name: /2D drawing/ });
    await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByText('125%')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Fit' }));
    expect(screen.getByText('100%')).toBeInTheDocument();
  });

  it('saves the SVG as a PNG through the client-side raster helper', async () => {
    api.getDrawing.mockResolvedValue(makeDrawing());
    render(<Drawing2D design={makeDesign()} />);
    await screen.findByRole('img', { name: /2D drawing/ });
    await userEvent.click(screen.getByRole('button', { name: 'Save PNG' }));
    expect(raster.saveSvgAsPng).toHaveBeenCalledTimes(1);
    const [svg, filename, width, height] = raster.saveSvgAsPng.mock.calls[0] ?? [];
    expect(svg).toBeInstanceOf(SVGSVGElement);
    expect(filename).toBe('L-bracket 03-drawing.png');
    expect(width).toBe(840);
    expect(height).toBe(600);
  });
});
