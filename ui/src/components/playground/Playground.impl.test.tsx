import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { exportPrimitive } from '../../api/export';
import type { ImportResponse, PreviewResponse } from '../../api/types';
import { downloadBytes, downloadText } from '../../lib/download';
import { Playground } from './Playground';
import type { PlaygroundProps } from './Playground';
import { PREVIEW_DEBOUNCE_MS } from './primitive';

vi.mock('../../api/export', () => ({
  exportPrimitive: vi.fn(),
}));

vi.mock('../../lib/download', () => ({
  downloadBytes: vi.fn(),
  downloadText: vi.fn(),
}));

const PREVIEW: PreviewResponse = {
  positions: [0, 0, 0, 10, 0, 0, 0, 20, 0],
  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
  indices: [0, 1, 2],
  bounds: { min: [0, 0, 0], max: [10, 20, 30] },
  engine: 'analytic',
  warnings: ['Analytic preview tessellation; not a measured design.'],
};

const IMPORTED: ImportResponse = {
  view: {
    positions: [0, 0, 0, 10, 0, 0, 0, 10, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
    bounds: { min: [0, 0, 0], max: [10, 10, 10] },
  },
  step_sha256: 'c'.repeat(64),
  solids: 2,
  warnings: ['The STEP file has two disconnected solids.'],
};

function baseProps(overrides: Partial<PlaygroundProps> = {}): PlaygroundProps {
  return {
    health: {
      status: 'ok',
      service: 'dawn-cad-studio',
      version: '0.1.0',
      offline: true,
      step_available: true,
      design_available: true,
      integrations: [],
      providers: ['local'],
      geometry_worker: { state: 'ready', version: '7.9.3', design_available: true },
    },
    cadProviders: [],
    cadLoading: false,
    cadError: null,
    preview: null,
    previewing: false,
    previewError: null,
    onPreview: () => undefined,
    imported: null,
    importing: false,
    importError: null,
    onImportStep: () => undefined,
    stepAvailable: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Playground primitives', () => {
  it('shows and exports kernel properties when the backend reports them', async () => {
    const imported = { ...IMPORTED, valid: true, volume_mm3: 500, surface_area_mm2: 400, centroid_mm: [1, 2, 3] as [number, number, number] };
    render(<Playground {...baseProps({ imported })} />);
    expect(screen.getByText('500 mm³')).toBeInTheDocument();
    expect(screen.getByText('400 mm²')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Export inspection' }));
    const report = JSON.parse(vi.mocked(downloadText).mock.calls.at(-1)?.[0] ?? '{}');
    expect(report.valid).toBe(true);
    expect(report.volume_mm3).toBe(500);
    expect(report.measured_by).toBe('OpenCascade');
  });

  it('exports imported STEP identity and bounds without claiming measured properties', async () => {
    render(<Playground {...baseProps({ imported: IMPORTED })} />);
    await userEvent.click(screen.getByRole('button', { name: 'Export inspection' }));
    const report = JSON.parse(vi.mocked(downloadText).mock.calls.at(-1)?.[0] ?? '{}');
    expect(report.step_sha256).toBe(IMPORTED.step_sha256);
    expect(report.bounds_mm).toEqual(IMPORTED.view.bounds);
    expect(report.solids).toBe(2);
    expect(report.limitations.join(' ')).toContain('approximate');
    expect(report.volume_mm3).toBeNull();
  });
  it('previews the box defaults after the 220 ms debounce', () => {
    vi.useFakeTimers();
    const onPreview = vi.fn();
    render(<Playground {...baseProps({ onPreview })} />);
    expect(onPreview).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS - 1);
    });
    expect(onPreview).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(onPreview).toHaveBeenCalledWith('box', {
      size_x: 10,
      size_y: 10,
      size_z: 10,
      subdivisions: 1,
    });
  });

  it('debounces a numeric change and sends every field', () => {
    vi.useFakeTimers();
    const onPreview = vi.fn();
    render(<Playground {...baseProps({ onPreview })} />);
    act(() => {
      vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS);
    });
    onPreview.mockClear();

    fireEvent.change(screen.getByLabelText('Size X'), { target: { value: '20' } });
    act(() => {
      vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS - 1);
    });
    expect(onPreview).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onPreview).toHaveBeenCalledWith('box', {
      size_x: 20,
      size_y: 10,
      size_z: 10,
      subdivisions: 1,
    });
  });

  it('refuses an out-of-range value inline and keeps the last good preview', () => {
    vi.useFakeTimers();
    const onPreview = vi.fn();
    render(
      <Playground {...baseProps({ preview: PREVIEW, previewing: false, onPreview })} />,
    );
    fireEvent.change(screen.getByLabelText('Size X'), { target: { value: '0' } });
    act(() => {
      vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS + 50);
    });
    expect(onPreview).not.toHaveBeenCalled();
    expect(screen.getByText(/Size X must be between 0.1 and 2000 mm/)).toBeInTheDocument();
    expect(screen.getByText('10.00 × 20.00 × 30.00 mm')).toBeInTheDocument();
    expect(screen.getByText('analytic')).toBeInTheDocument();
  });

  it('keeps each kind’s last parameters when switching kind', () => {
    vi.useFakeTimers();
    const onPreview = vi.fn();
    render(<Playground {...baseProps({ onPreview })} />);
    act(() => {
      vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS);
    });
    onPreview.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Cylinder' }));
    act(() => {
      vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS);
    });
    expect(onPreview).toHaveBeenLastCalledWith('cylinder', {
      radius: 5,
      height: 10,
      radial_segments: 48,
      height_segments: 1,
    });

    fireEvent.change(screen.getByLabelText('Radius'), { target: { value: '8' } });
    act(() => {
      vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Box' }));
    act(() => {
      vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cylinder' }));
    expect(screen.getByLabelText('Radius')).toHaveValue(8);
  });

  it('resets the current kind to its defaults', () => {
    vi.useFakeTimers();
    render(<Playground {...baseProps()} />);
    fireEvent.change(screen.getByLabelText('Size Y'), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByLabelText('Size Y')).toHaveValue(10);
  });

  it('shows the response mesh readouts, engine and warnings', () => {
    render(<Playground {...baseProps({ preview: PREVIEW })} />);
    expect(screen.getByText('10.00 × 20.00 × 30.00 mm')).toBeInTheDocument();
    expect(screen.getByText('analytic')).toBeInTheDocument();
    expect(
      screen.getByText('Analytic preview tessellation; not a measured design.'),
    ).toBeInTheDocument();
    const canvas = screen.getByRole('img');
    expect(canvas.getAttribute('aria-label')).toContain('1 triangles');
  });

  it('keeps the last mesh and reports a preview failure honestly', () => {
    render(
      <Playground
        {...baseProps({
          preview: PREVIEW,
          previewError: '503: geometry_worker_unavailable',
        })}
      />,
    );
    expect(screen.getByText(/The last good mesh stays on screen/)).toBeInTheDocument();
    expect(screen.getByText('10.00 × 20.00 × 30.00 mm')).toBeInTheDocument();
  });
});

describe('Playground STEP import and export', () => {
  it('renders the view-only import label, digest and real solids', () => {
    const onClearImport = vi.fn();
    render(
      <Playground
        {...baseProps({
          imported: IMPORTED,
          onClearImport,
        })}
      />,
    );
    expect(
      screen.getByText('View-only import — this is not a measured design'),
    ).toBeInTheDocument();
    expect(screen.getByText('cccccccc')).toBeInTheDocument();
    expect(screen.getByText('2 solids')).toBeInTheDocument();
    expect(
      screen.getByText('The STEP file has two disconnected solids.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Size X')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear import' }));
    expect(onClearImport).toHaveBeenCalledTimes(1);
  });

  it('shows the import failure and accepts a file only when the optional picker is on', async () => {
    const onImportStep = vi.fn();
    render(
      <Playground
        {...baseProps({
          importError: 'import: not a STEP file',
          showImportPicker: true,
          onImportStep,
        })}
      />,
    );
    expect(screen.getByText('import: not a STEP file')).toBeInTheDocument();
    const file = new File(['ISO-10303-21;'], 'part.step', { type: 'application/step' });
    await userEvent.upload(screen.getByLabelText('Choose a STEP file'), file);
    expect(onImportStep).toHaveBeenCalledTimes(1);
  });

  it('does not show a file picker by default', () => {
    render(<Playground {...baseProps()} />);
    expect(screen.queryByLabelText('Choose a STEP file')).toBeNull();
  });

  it('exports through the typed primitive export route and reports the real receipt', async () => {
    vi.mocked(exportPrimitive).mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3, 4]),
      filename: 'box.step',
      digest: '9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a',
      designId: null,
      artifactKind: 'step',
      handoff: null,
      contentType: 'application/step',
    });
    render(<Playground {...baseProps()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Export STEP' }));
    await waitFor(() =>
      expect(exportPrimitive).toHaveBeenCalledWith(
        {
          kind: 'box',
          parameters: { size_x: 10, size_y: 10, size_z: 10, subdivisions: 1 },
        },
        'step',
      ),
    );
    expect(downloadBytes).toHaveBeenCalledWith(
      new Uint8Array([1, 2, 3, 4]),
      'box.step',
      'application/step',
    );
    expect(screen.getByText(/Saved box.step/)).toBeInTheDocument();
  });

  it('disables STEP when the backend does not report it and keeps STL available', () => {
    render(<Playground {...baseProps({ stepAvailable: false })} />);
    expect(screen.getByRole('button', { name: 'Export STEP' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Export STL' })).toBeEnabled();
    expect(
      screen.getByText(/STEP export is not reported as available by the backend/),
    ).toBeInTheDocument();
  });

  it('can hand the export to the app shell instead of downloading here', async () => {
    const onExport = vi.fn(async () => undefined);
    render(<Playground {...baseProps({ onExport })} />);
    await userEvent.click(screen.getByRole('button', { name: 'Export STL' }));
    await waitFor(() =>
      expect(onExport).toHaveBeenCalledWith(
        'box',
        { size_x: 10, size_y: 10, size_z: 10, subdivisions: 1 },
        'stl',
      ),
    );
    expect(exportPrimitive).not.toHaveBeenCalled();
  });

  it('shows the CAD probe state without inventing availability', () => {
    render(
      <Playground
        {...baseProps({
          cadProviders: [
            {
              id: 'freecad',
              name: 'FreeCAD',
              available: false,
              version: null,
              reason: 'FreeCAD is not installed.',
              measured_by: 'FreeCAD',
              mode: 'opt-in',
            },
          ],
          cadError: '503: geometry_worker_unavailable',
        })}
      />,
    );
    expect(screen.getByText('probe failed')).toBeInTheDocument();
    expect(screen.getByText('503: geometry_worker_unavailable')).toBeInTheDocument();
    expect(screen.getByText('reported available')).toBeInTheDocument();
  });
});

describe('Playground hand-off wiring', () => {
  it('opens the app hand-off with the current primitive parameters', async () => {
    const onOpenHandoff = vi.fn();
    render(<Playground {...baseProps({ onOpenHandoff })} />);
    const button = screen.getByRole('button', { name: 'Hand off' });
    expect(button).toBeEnabled();
    await userEvent.click(button);
    expect(onOpenHandoff).toHaveBeenCalledWith(
      'box',
      { size_x: 10, size_y: 10, size_z: 10, subdivisions: 1 },
    );
  });

  it('keeps the button disabled with an honest title when integration supplies no callback', () => {
    render(<Playground {...baseProps()} />);
    const button = screen.getByRole('button', { name: 'Hand off' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'Hand-off is not wired into this screen.');
  });
});
