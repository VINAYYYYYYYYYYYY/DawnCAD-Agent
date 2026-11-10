import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { IntegrationRecord } from '../../api/types';
import { PrimitiveExportSection } from './PrimitiveExportSection';
import type { ExportReceipt } from './export-types';

const INTEGRATIONS: IntegrationRecord[] = [
  {
    id: 'freecad',
    name: 'FreeCAD',
    category: 'cad',
    platforms: ['linux'],
    status: 'available_via_neutral_file',
    capabilities: ['step', 'stl'],
    notes: 'FreeCAD imports STEP and STL natively.',
  },
  {
    id: 'solidworks',
    name: 'SOLIDWORKS',
    category: 'cad',
    platforms: ['windows'],
    status: 'native_api_unavailable',
    capabilities: ['step'],
    notes: 'The studio does not drive SOLIDWORKS through COM.',
  },
  {
    id: 'openscad',
    name: 'OpenSCAD',
    category: 'cad',
    platforms: ['linux'],
    status: 'not_configured',
    capabilities: ['stl'],
    notes: 'Install OpenSCAD locally to view the studio STL output.',
  },
  {
    id: 'stl_only',
    name: 'STL only tool',
    category: 'cad',
    platforms: ['linux'],
    status: 'available_via_neutral_file',
    capabilities: ['stl'],
    notes: 'STL only.',
  },
];

const PARAMETERS = { size_x: 10, size_y: 10, size_z: 10 };

function renderPrimitive(
  overrides: Partial<ComponentProps<typeof PrimitiveExportSection>> = {},
) {
  return render(
    <PrimitiveExportSection
      kind="box"
      parameters={PARAMETERS}
      integrations={INTEGRATIONS}
      integrationsLoading={false}
      integrationsError={null}
      onExport={() => undefined}
      onHandoff={() => undefined}
      exporting={false}
      error={null}
      receipt={null}
      {...overrides}
    />,
  );
}

async function chooseTarget(name: RegExp): Promise<void> {
  await userEvent.click(screen.getByRole('combobox', { name: 'Primitive export target' }));
  await userEvent.click(await screen.findByRole('option', { name }));
}

describe('the primitive export block', () => {
  it('downloads the direct neutral file through the callback', async () => {
    const onExport = vi.fn();
    renderPrimitive({ onExport });
    expect(
      screen.getByText(/A neutral file for the primitive parameters/),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'STL' }));
    await userEvent.click(screen.getByRole('button', { name: 'Download STL' }));
    expect(onExport).toHaveBeenCalledWith({ kind: 'box', parameters: PARAMETERS }, 'stl');
  });

  it('hands off to a selected integration and labels the action honestly', async () => {
    const onHandoff = vi.fn();
    renderPrimitive({ onHandoff });
    await chooseTarget(/FreeCAD/);
    expect(screen.getByRole('button', { name: 'Hand off STEP' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hand off STEP' }));
    expect(onHandoff).toHaveBeenCalledWith({
      integration_id: 'freecad',
      kind: 'box',
      parameters: PARAMETERS,
      format: 'step',
    });
  });

  it('warns that a native-unavailable target only writes a neutral file', async () => {
    renderPrimitive();
    await chooseTarget(/SOLIDWORKS/);
    expect(screen.getByText('This writes a neutral file; it will not open SOLIDWORKS.')).toBeInTheDocument();
  });

  it('disables a not_configured integration and shows its registry note', async () => {
    renderPrimitive();
    await userEvent.click(screen.getByRole('combobox', { name: 'Primitive export target' }));
    const option = await screen.findByRole('option', { name: /OpenSCAD/ });
    expect(option).toHaveAttribute('aria-disabled', 'true');
    expect(option).toHaveTextContent('not configured');
  });

  it('disables a format the target does not list in capabilities', async () => {
    renderPrimitive();
    await chooseTarget(/STL only tool/);
    expect(screen.getByRole('radio', { name: 'STEP' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'STL' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Hand off STL' })).toBeInTheDocument();
  });

  it('shows the real receipt when the callback returns one', async () => {
    const receipt: ExportReceipt = {
      format: 'step',
      filename: 'dawn-cad-studio-primitive.step',
      byteLength: 512,
      digest: '7'.repeat(64),
    };
    renderPrimitive({ onExport: vi.fn().mockResolvedValue(receipt) });
    await userEvent.click(screen.getByRole('button', { name: 'Download STEP' }));
    expect(await screen.findByText(/dawn-cad-studio-primitive\.step/)).toBeInTheDocument();
    expect(screen.getByText(/512 bytes/)).toBeInTheDocument();
  });

  it('shows an export error and an integrations error without pretending to succeed', () => {
    const { rerender } = renderPrimitive({ error: 'handoff_refused: not configured' });
    expect(screen.getByRole('alert')).toHaveTextContent('handoff_refused: not configured');
    rerender(
      <PrimitiveExportSection
        kind="box"
        parameters={PARAMETERS}
        integrations={[]}
        integrationsLoading={false}
        integrationsError="network: the registry did not answer"
        onExport={() => undefined}
        exporting={false}
        error={null}
        receipt={null}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('network: the registry did not answer');
  });
});
