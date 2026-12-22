import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { StoragePruneResult, StorageSnapshot } from '../../api/state';
import { formatBytes } from '../../lib/format';
import { DataSection } from './DataSection';
import type { DataSectionProps } from './DataSection';

function snapshot(): StorageSnapshot {
  return {
    data_dir: '/home/test/.local/share/dawn-cad-studio',
    total_bytes: 1_064_448,
    quota_bytes: 10_485_760,
    over_quota: false,
    categories: {
      journal_bytes: 2048,
      artifacts_bytes: 1_048_576,
      artifact_count: 4,
      workspaces_bytes: 4096,
      plans_bytes: 512,
      client_state_bytes: 8192,
      settings_bytes: 1024,
    },
    designs: {
      total_recorded: 7,
      active_workspace_designs: ['a'.repeat(64)],
      default_keep_latest: 20,
      prunable_artifacts: 2,
      prunable_bytes: 524_288,
    },
    credential_store: { mode: 'auto', active_backend: 'secret_service' },
  };
}

function pruneResult(dryRun: boolean, storage: StorageSnapshot): StoragePruneResult {
  return {
    dry_run: dryRun,
    keep_latest: 10,
    removed_blobs: 2,
    reclaimed_bytes: 524_288,
    protected_designs: 3,
    journal_chain_preserved: true,
    storage,
  };
}

function baseProps(overrides: Partial<DataSectionProps> = {}): DataSectionProps {
  return {
    conversationCount: 2,
    localHistory: true,
    onLocalHistoryChange: vi.fn(),
    onClearHistory: vi.fn(),
    onExportHistory: vi.fn(),
    ...overrides,
  };
}

describe('DataSection storage management', () => {
  it('shows disk usage, a clean breakdown and the data folder once', () => {
    render(<DataSection {...baseProps({ storage: snapshot() })} />);

    expect(screen.getByRole('heading', { name: 'Storage' })).toBeInTheDocument();
    expect(
      screen.getByText(`${formatBytes(snapshot().total_bytes)} used`),
    ).toBeInTheDocument();
    expect(screen.getAllByText(snapshot().data_dir)).toHaveLength(1);

    const artifactsRow = screen.getByRole('row', { name: /Designs & artifacts/ });
    expect(within(artifactsRow).getByText(formatBytes(1_048_576))).toBeInTheDocument();
    const journalRow = screen.getByRole('row', { name: /Journal/ });
    expect(within(journalRow).getByText(formatBytes(2048))).toBeInTheDocument();
    const conversationsRow = screen.getByRole('row', {
      name: /Conversations & settings/,
    });
    expect(within(conversationsRow).getByText(formatBytes(8192 + 1024))).toBeInTheDocument();
    const workspacesRow = screen.getByRole('row', { name: /Workspaces/ });
    expect(within(workspacesRow).getByText(formatBytes(4096))).toBeInTheDocument();

    expect(screen.queryByText('What is stored where')).toBeNull();
    expect(screen.queryByText('secret_service')).toBeNull();
    expect(screen.queryByText(/hash-chained session journal/)).toBeNull();
  });

  it('previews and runs artifact cleanup with the selected keep-latest count', async () => {
    const user = userEvent.setup();
    const storage = snapshot();
    const onPruneStorage = vi
      .fn()
      .mockResolvedValueOnce(pruneResult(true, storage))
      .mockResolvedValueOnce(pruneResult(false, storage));
    render(
      <DataSection
        {...baseProps({
          storage,
          onRefreshStorage: vi.fn(),
          onPruneStorage,
        })}
      />,
    );

    const select = screen.getByLabelText('Keep latest');
    expect(select).toHaveValue('20');
    await user.selectOptions(select, '10');
    expect(select).toHaveValue('10');

    await user.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(onPruneStorage).toHaveBeenCalledWith(10, true));
    const previewLine = await screen.findByText(/Preview: 2 artifacts/);
    expect(previewLine.textContent).toContain(formatBytes(524_288));
    expect(previewLine.textContent).toContain('would be reclaimed');
    expect(previewLine.textContent).toContain('journal preserved');

    await user.click(screen.getByRole('button', { name: 'Clean up' }));
    await waitFor(() => expect(onPruneStorage).toHaveBeenCalledWith(10, false));
    const cleanedLine = await screen.findByText(/Cleaned up: 2 artifacts/);
    expect(cleanedLine.textContent).toContain('reclaimed');
    expect(cleanedLine.textContent).toContain('3 designs protected');
  });

  it('refreshes storage and shows a storage error without hiding the dialog', async () => {
    const user = userEvent.setup();
    const onRefreshStorage = vi.fn();
    const { rerender } = render(
      <DataSection
        {...baseProps({ storage: snapshot(), onRefreshStorage, storageError: null })}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onRefreshStorage).toHaveBeenCalledTimes(1);

    rerender(
      <DataSection
        {...baseProps({
          storage: null,
          storageError: '503 client_state_unavailable',
          onRefreshStorage,
        })}
      />,
    );
    expect(screen.getByText('503 client_state_unavailable')).toHaveAttribute('role', 'alert');
  });

  it('shows the data folder path without a dead Open folder button', () => {
    render(<DataSection {...baseProps({ dataFolderPath: '/tmp/dawn-cad-studio' })} />);
    expect(screen.getByText('Data folder')).toBeInTheDocument();
    expect(screen.getByText('/tmp/dawn-cad-studio')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open folder' })).toBeNull();
  });

  it('offers Open folder only when the desktop shell supplies the callback', async () => {
    const user = userEvent.setup();
    const onOpenDataFolder = vi.fn();
    render(
      <DataSection
        {...baseProps({ dataFolderPath: '/tmp/dawn-cad-studio', onOpenDataFolder })}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Open folder' }));
    expect(onOpenDataFolder).toHaveBeenCalledTimes(1);
  });
});
