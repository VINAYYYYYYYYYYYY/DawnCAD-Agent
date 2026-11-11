import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { freecadGuiAvailable, openInFreecad } from '../../api/design';
import { makeDesign } from './result-fixtures';
import { OpenFreecadButton } from './OpenFreecadButton';

vi.mock('../../api/design', () => ({ freecadGuiAvailable: vi.fn(), openInFreecad: vi.fn() }));
const nativeDesign = () => makeDesign({ artifacts: {
  script_sha256: 'd'.repeat(64), step_sha256: 'e'.repeat(64),
  native_sha256: 'a'.repeat(64), native_kind: 'fcstd',
} });

describe('Open in FreeCAD', () => {
  it('explains when the design has no native document', () => {
    vi.mocked(freecadGuiAvailable).mockResolvedValue(true);
    render(<OpenFreecadButton design={makeDesign()} />);
    expect(screen.getByRole('button', { name: 'Open in FreeCAD' })).toBeDisabled();
    expect(screen.getByText('This design has no FCStd artifact.')).toBeInTheDocument();
  });
  it('opens only when the GUI is available', async () => {
    vi.mocked(freecadGuiAvailable).mockResolvedValue(true);
    vi.mocked(openInFreecad).mockResolvedValue({});
    const design = nativeDesign();
    render(<OpenFreecadButton design={design} />);
    const button = screen.getByRole('button', { name: 'Open in FreeCAD' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    expect(openInFreecad).toHaveBeenCalledWith(design.design_id, 'open');
  });
  it('builds the stored script live', async () => {
    vi.mocked(freecadGuiAvailable).mockResolvedValue(true);
    vi.mocked(openInFreecad).mockResolvedValue({});
    const design = nativeDesign();
    render(<OpenFreecadButton design={design} />);
    const button = screen.getByRole('button', { name: 'Build live in FreeCAD' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    expect(openInFreecad).toHaveBeenCalledWith(design.design_id, 'live');
  });
  it('explains when the GUI is unavailable', async () => {
    vi.mocked(freecadGuiAvailable).mockResolvedValue(false);
    render(<OpenFreecadButton design={nativeDesign()} />);
    expect(await screen.findByText('FreeCAD GUI is unavailable on the backend.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open in FreeCAD' })).toBeDisabled();
  });
});
