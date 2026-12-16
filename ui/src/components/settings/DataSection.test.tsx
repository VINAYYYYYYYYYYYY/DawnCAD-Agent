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
  it('shows disk usage, breakdown, credential backend and updated data locations', () => {
    render(<DataSection {...baseProps({ storage: snapshot() })} />);

    expect(screen.getByRole('heading', { name: 'Storage & credentials' })).toBeInTheDocument();
    expect(screen.getByText(/Total disk usage:/).textContent).toContain(
      formatBytes(snapshot().total_bytes),
    );
    expect(screen.getByText(/Backend data folder:/).textContent).toContain(
      snapshot().data_dir,
    );

    const artifactsRow = screen.getByRole('row', { name: /Designs & artifacts/ });
    expect(within(artifactsRow).getByText(formatBytes(1_048_576))).toBeInTheDocument();
    const journalRow = screen.getByRole('row', { name: /Journal/ });
    expect(within(journalRow).getByText(formatBytes(2048))).toBeInTheDocument();
    const conversationsRow = screen.getByRole('row', {
      name: /Conversations & preferences/,
    });
    expect(within(conversationsRow).getByText(formatBytes(8192 + 1024))).toBeInTheDocument();
    const workspacesRow = screen.getByRole('row', { name: /Workspaces/ });
    expect(within(workspacesRow).getByText(formatBytes(4096))).toBeInTheDocument();

    expect(screen.getByText(/Recorded designs:/).textContent).toContain('7');
    expect(screen.getByText(/Reclaimable binary artifacts:/).textContent).toContain('2');
    expect(screen.getByText(/Reclaimable binary artifacts:/).textContent).toContain(
      formatBytes(524_288),
    );

    expect(screen.getByText(/OS Keychain \(Linux Secret Service\)/)).toBeInTheDocument();
    expect(screen.getByText(/OS credential store:/).textContent).toContain('secret_service');
    expect(screen.getByText(/API keys are kept in the OS Keychain/).textContent).toContain(
      'studio-settings.json',
    );

    expect(
      screen.getByText('OS Keychain (with file fallback in studio-settings.json)'),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Backend data directory (studio-state.sqlite3)')).toHaveLength(2);
  });

  it('previews and runs artifact pruning with the selected keep-latest count', async () => {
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
    const previewLine = await screen.findByText(/Preview: 2 binary artifacts/);
    expect(previewLine.textContent).toContain(formatBytes(524_288));
    expect(previewLine.textContent).toContain('would be reclaimed');
    expect(previewLine.textContent).toContain('journal chain preserved');

    await user.click(screen.getByRole('button', { name: 'Prune artifacts' }));
    await waitFor(() => expect(onPruneStorage).toHaveBeenCalledWith(10, false));
    const prunedLine = await screen.findByText(/Pruned: 2 binary artifacts/);
    expect(prunedLine.textContent).toContain('reclaimed');
    expect(prunedLine.textContent).toContain('3 designs protected');
  });

  it('refreshes storage and shows a storage error without hiding the dialog', async () => {
    const user = userEvent.setup();
    const onRefreshStorage = vi.fn();
    const { rerender } = render(
      <DataSection
        {...baseProps({ storage: snapshot(), onRefreshStorage, storageError: null })}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Refresh storage' }));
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

  it('shows the reported backend data folder path as read-only when the shell cannot open it', () => {
    render(<DataSection {...baseProps({ dataFolderPath: '/tmp/dawn-cad-studio' })} />);
    expect(screen.getByRole('heading', { name: 'Data folder' })).toBeInTheDocument();
    expect(screen.getByText('/tmp/dawn-cad-studio')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open data folder' })).toBeDisabled();
    expect(screen.getByText(/Only the desktop shell can open the folder/)).toBeInTheDocument();
  });
});
