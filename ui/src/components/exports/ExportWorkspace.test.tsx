import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { makeDesign } from '../result/result-fixtures';
import { ExportWorkspace } from './ExportWorkspace';
import type { ExportReceipt } from './export-types';

const RECEIPT: ExportReceipt = {
  format: 'step',
  filename: 'dawn-cad-studio-abcdef123456.step',
  byteLength: 14_820,
  digest: '9'.repeat(64),
  designId: makeDesign().design_id,
  artifactKind: 'step',
  handoff: null,
};

function renderExport(overrides: Partial<ComponentProps<typeof ExportWorkspace>> = {}) {
  return render(
    <ExportWorkspace
      open
      onOpenChange={() => undefined}
      design={makeDesign()}
      stepAvailable
      onExport={() => undefined}
      exporting={null}
      error={null}
      {...overrides}
    />,
  );
}

describe('the Export dialog', () => {
  it('shows the active design and posts the chosen format through the callback', async () => {
    const onExport = vi.fn();
    renderExport({ onExport });
    expect(screen.getByRole('dialog', { name: 'Export' })).toBeInTheDocument();
    expect(screen.getByText('L-bracket 03')).toBeInTheDocument();
    expect(screen.getByText(/measured by FreeCAD/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'STL' }));
    await userEvent.click(screen.getByRole('button', { name: 'Export design' }));
    expect(onExport).toHaveBeenCalledWith('stl');
  });

  it('requires confirmation before exporting an unverified design', async () => {
    const onExport = vi.fn();
    renderExport({ design: { ...makeDesign(), verified: false }, onExport });
    const button = screen.getByRole('button', { name: 'Export design' });
    expect(button).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: /unverified/ }));
    await userEvent.click(button);
    expect(onExport).toHaveBeenCalledWith('step');
  });

  it('reports missing geometry and disables export', () => {
    const design = makeDesign();
    renderExport({ design: { ...design, view: { ...design.view, triangle_count: 0 } } });
    expect(screen.getByText(/Missing display geometry/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export design' })).toBeDisabled();
  });

  it('honours the format the Files tab asked for when it opens', () => {
    renderExport({ initialFormat: 'stl' });
    expect(screen.getByRole('radio', { name: 'STL' })).toBeChecked();
  });

  it('disables STEP when the backend does not report it and keeps STL available', () => {
    renderExport({ stepAvailable: false });
    expect(screen.getByRole('radio', { name: 'STEP' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'STL' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Export design' })).toBeDisabled();
    expect(screen.getByText(/does not report STEP export availability/)).toBeInTheDocument();
  });

  it('shows a receipt with the real filename, bytes and full digest', () => {
    renderExport({ receipt: RECEIPT });
    const receipt = screen.getByRole('status');
    expect(receipt).toHaveTextContent('dawn-cad-studio-abcdef123456.step');
    expect(receipt).toHaveTextContent('14,820 bytes');
    expect(receipt).toHaveTextContent('9'.repeat(64));
  });

  it('shows an absent digest as an em dash with the reason, never filled in', () => {
    renderExport({
      receipt: {
        ...RECEIPT,
        digest: null,
        digestNote: 'x-studio-digest was absent from the response',
      },
    });
    expect(screen.getByText(/x-studio-digest was absent from the response/)).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('accepts a receipt returned by the export callback', async () => {
    const onExport = vi.fn().mockResolvedValue(RECEIPT);
    renderExport({ onExport });
    await userEvent.click(screen.getByRole('button', { name: 'Export design' }));
    expect(await screen.findByText(/14,820 bytes/)).toBeInTheDocument();
    expect(onExport).toHaveBeenCalledWith('step');
  });

  it('shows the backend error verbatim and retries the same format', async () => {
    const onExport = vi
      .fn()
      .mockRejectedValueOnce(new Error('export_refused: the design has no STEP'))
      .mockResolvedValueOnce(undefined);
    renderExport({ onExport });
    await userEvent.click(screen.getByRole('button', { name: 'Export design' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('export_refused: the design has no STEP');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onExport).toHaveBeenCalledTimes(2));
    expect(onExport.mock.calls[1]?.[0]).toBe('step');
  });

  it('shows the primitive block directly when no design is active', () => {
    renderExport({ design: null, primitive: <div>Primitive block</div> });
    expect(screen.getByText('No design is active. This dialog writes a neutral file for the primitive parameters only.')).toBeInTheDocument();
    expect(screen.getByText('Primitive block')).toBeInTheDocument();
    expect(screen.queryByText('Nothing to export')).toBeNull();
  });

  it('puts the primitive block behind a disclosure when a design is active', () => {
    renderExport({ primitive: <div>Primitive block</div> });
    expect(screen.getByText('Export the primitive instead')).toBeInTheDocument();
    expect(screen.getByText('Primitive block')).toBeInTheDocument();
    const details = screen.getByText('Export the primitive instead').closest('details');
    expect(details).not.toBeNull();
    if (details) expect(details).not.toHaveAttribute('open');
  });

  it('downloads an artifact chip through the native callback', async () => {
    const onDownload = vi.fn();
    renderExport({ onDownloadArtifact: onDownload });
    const stepChip = screen
      .getByText('STEP', { selector: '.export-chip__name' })
      .closest('.export-chip') as HTMLElement | null;
    if (!stepChip) throw new Error('no STEP chip');
    await userEvent.click(within(stepChip).getByRole('button', { name: 'Download' }));
    expect(onDownload).toHaveBeenCalledWith('step');
  });
});

describe('format-specific provenance', () => {
  it('calls STEP the provider stored file', () => {
    renderExport({ initialFormat: 'step' });
    expect(
      screen.getByText(/STEP is the provider’s stored file; Dawn CAD does not rebuild it\./),
    ).toBeInTheDocument();
  });

  it('calls STL a Dawn CAD-generated display triangulation, not a provider file', async () => {
    renderExport({ initialFormat: 'stl' });
    expect(
      screen.getByText(/STL is generated by Dawn CAD from the reported display triangulation/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/provider’s stored file/)).toBeNull();
  });

  it('makes no provider claim when only a primitive is present', () => {
    renderExport({ design: null, primitive: <p>primitive section</p> });
    expect(screen.getByText(/Primitive export is written by the local backend/)).toBeInTheDocument();
    expect(screen.queryByText(/CAD provider’s stored file/)).toBeNull();
  });
});
