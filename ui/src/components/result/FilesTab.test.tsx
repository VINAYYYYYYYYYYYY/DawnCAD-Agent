import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { makeDesign } from './result-fixtures';
import { FilesTab } from './FilesTab';

const ARTIFACT_FACTS = {
  script: { digest: 'd'.repeat(64), sizeBytes: 120, filename: null, source: null },
  step: { digest: 'e'.repeat(64), sizeBytes: 14_820, filename: null, source: null },
};

function renderFiles(overrides: Partial<ComponentProps<typeof FilesTab>> = {}) {
  return render(
    <FilesTab
      design={makeDesign()}
      artifactFacts={ARTIFACT_FACTS}
      onDownloadArtifact={() => undefined}
      onExport={() => undefined}
      stepAvailable
      {...overrides}
    />,
  );
}

describe('the Files tab', () => {
  it('lists the declared artifacts with digest, real size and a download action', () => {
    const onDownload = vi.fn();
    renderFiles({ onDownloadArtifact: onDownload });
    const scriptRow = screen.getByText('script.json').closest('li');
    const stepRow = screen.getByText('STEP', { selector: '.result-files__name' }).closest('li');
    expect(scriptRow).not.toBeNull();
    expect(stepRow).not.toBeNull();
    if (!scriptRow || !stepRow) return;
    expect(within(scriptRow).getByTitle('d'.repeat(64))).toBeInTheDocument();
    expect(within(scriptRow).getByText('120 bytes')).toBeInTheDocument();
    expect(within(stepRow).getByText('14,820 bytes')).toBeInTheDocument();
  });

  it('calls the native download callback with the row kind', async () => {
    const onDownload = vi.fn();
    renderFiles({ onDownloadArtifact: onDownload });
    const stepRow = screen.getByText('STEP', { selector: '.result-files__name' }).closest('li');
    if (!stepRow) throw new Error('no STEP row');
    await userEvent.click(within(stepRow).getByRole('button', { name: 'Download' }));
    expect(onDownload).toHaveBeenCalledWith('step');
  });

  it('shows the native artifact only when the design declares native_kind', () => {
    const design = makeDesign({
      artifacts: {
        script_sha256: 'd'.repeat(64),
        step_sha256: 'e'.repeat(64),
        native_sha256: 'a'.repeat(64),
        native_kind: 'fcstd',
      },
    });
    renderFiles({ design, artifactFacts: {} });
    expect(screen.getAllByText('FCStd', { selector: '.result-files__name' }).length).toBe(1);
  });

  it('shows an STL artifact only after a real STL was stored in the journal', () => {
    const { rerender } = renderFiles();
    expect(screen.queryByText('STL', { selector: '.result-files__name' })).toBeNull();
    rerender(
      <FilesTab
        design={makeDesign()}
        artifactFacts={{
          ...ARTIFACT_FACTS,
          stl: { digest: '1'.repeat(64), sizeBytes: 2048, filename: null, source: null },
        }}
        onDownloadArtifact={() => undefined}
        onExport={() => undefined}
        stepAvailable
      />,
    );
    expect(screen.getByText('STL', { selector: '.result-files__name' })).toBeInTheDocument();
  });

  it('opens the export dialog with the chosen format', async () => {
    const onExport = vi.fn();
    renderFiles({ onExport });
    await userEvent.click(screen.getByRole('radio', { name: 'STL' }));
    await userEvent.click(screen.getByRole('button', { name: 'Export design' }));
    expect(onExport).toHaveBeenCalledWith('stl');
  });

  it('says STEP is unavailable without claiming STL is broken', () => {
    renderFiles({ stepAvailable: false });
    expect(screen.getByText(/This backend does not report STEP export availability/)).toBeInTheDocument();
  });

  it('shows the download error verbatim in a live alert', () => {
    renderFiles({ artifactError: 'artifact_not_found: no step artifact is stored' });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'artifact_not_found: no step artifact is stored',
    );
  });

  it('disables the other download while one is in flight', () => {
    renderFiles({ downloadingArtifact: 'step' });
    const stepRow = screen.getByText('STEP', { selector: '.result-files__name' }).closest('li');
    if (!stepRow) throw new Error('no STEP row');
    expect(within(stepRow).getByRole('button', { name: 'Download' })).toBeDisabled();
    const scriptRow = screen.getByText('script.json').closest('li');
    if (!scriptRow) throw new Error('no script row');
    expect(within(scriptRow).getByRole('button', { name: 'Download' })).toBeDisabled();
  });
});
