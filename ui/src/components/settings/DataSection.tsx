import { useId, useState } from 'react';

import type { StoragePruneResult, StorageSnapshot } from '../../api/state';
import { formatBytes, formatCount } from '../../lib/format';
import { Button } from '../shared/Button';
import { Confirm } from '../shared/Confirm';
import { Toggle } from '../shared/Toggle';
import {
  MISSING,
  SettingsGroup,
  SettingsSectionShell,
} from './settings-ui';

export interface DataSectionProps {
  conversationCount: number;
  localHistory: boolean;
  onLocalHistoryChange(enabled: boolean): void;
  onClearHistory(): void;
  onExportHistory?: (() => void) | undefined;
  /**
   * Whether this dialog asks for its own confirmation before clear. Default
   * false because the app shell already wraps `onClearHistory` in a confirm.
   * Set true when this dialog must own the only confirmation.
   */
  confirmClearHistory?: boolean | undefined;
  onOpenDataFolder?: (() => void) | undefined;
  dataFolderPath?: string | null | undefined;

  /** Additive storage inspection and safe artifact pruning props. */
  storage?: StorageSnapshot | null | undefined;
  storageLoading?: boolean | undefined;
  storageError?: string | null | undefined;
  onRefreshStorage?: (() => void) | undefined;
  onPruneStorage?:
    | ((keepLatest: number, dryRun: boolean) => Promise<StoragePruneResult | null>)
    | undefined;
}

const KEEP_LATEST_CHOICES = [5, 10, 20, 50] as const;

export function DataSection({
  conversationCount,
  localHistory,
  onLocalHistoryChange,
  onClearHistory,
  onExportHistory,
  confirmClearHistory = false,
  onOpenDataFolder,
  dataFolderPath,
  storage,
  storageLoading = false,
  storageError,
  onRefreshStorage,
  onPruneStorage,
}: DataSectionProps) {
  const [confirmClear, setConfirmClear] = useState(false);
  const [keepLatest, setKeepLatest] = useState(20);
  const [pruneBusy, setPruneBusy] = useState(false);
  const [pruneResult, setPruneResult] = useState<StoragePruneResult | null>(null);
  const [pruneError, setPruneError] = useState<string | null>(null);
  const keepLatestId = useId();

  const clear = (): void => {
    onClearHistory();
    setConfirmClear(false);
  };

  const runPrune = async (dryRun: boolean): Promise<void> => {
    if (!onPruneStorage) return;
    setPruneBusy(true);
    setPruneError(null);
    try {
      const result = await onPruneStorage(keepLatest, dryRun);
      if (result) setPruneResult(result);
      else setPruneError('Storage cleanup did not complete.');
    } catch (error) {
      setPruneError(error instanceof Error ? error.message : String(error));
    } finally {
      setPruneBusy(false);
    }
  };

  const showStorage =
    Boolean(storage) ||
    storageLoading ||
    Boolean(storageError) ||
    onRefreshStorage !== undefined;
  const dataDir = storage?.data_dir ?? dataFolderPath ?? null;

  return (
    <SettingsSectionShell
      title="Data & storage"
      description="Control what is saved on this device and keep a copy of your conversations."
    >
      <SettingsGroup title="Conversations">
        <Toggle
          checked={localHistory}
          onCheckedChange={onLocalHistoryChange}
          label="Save conversation history"
          description={
            localHistory
              ? 'Keep chats and drafts between sessions'
              : 'Keep chats for this session only'
          }
        />
        <div className="settings-data-actions">
          {onExportHistory ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={conversationCount === 0}
              onClick={onExportHistory}
            >
              Export JSON
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="danger"
            disabled={conversationCount === 0}
            onClick={() => {
              if (confirmClearHistory) setConfirmClear(true);
              else onClearHistory();
            }}
          >
            Clear history ({conversationCount})
          </Button>
        </div>
      </SettingsGroup>

      {showStorage ? (
        <SettingsGroup
          title="Storage"
          actions={
            <div className="settings-storage-header">
              {storage ? (
                <span className="settings-storage-header__usage">
                  {formatBytes(storage.total_bytes)} used
                </span>
              ) : null}
              {onRefreshStorage ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={storageLoading}
                  onClick={onRefreshStorage}
                >
                  Refresh
                </Button>
              ) : null}
            </div>
          }
        >
          {storageLoading && !storage ? (
            <p className="settings-section__hint" role="status">
              Reading storage usage…
            </p>
          ) : null}
          {storageError ? (
            <p className="settings-section__hint" role="alert">
              {storageError}
            </p>
          ) : null}
          {storage ? (
            <>
              <div className="settings-table-scroll">
                <table
                  className="data-table settings-storage"
                  aria-label="Storage breakdown"
                >
                  <thead>
                    <tr>
                      <th scope="col">Category</th>
                      <th scope="col">Usage</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <th scope="row">Designs &amp; artifacts</th>
                      <td>{formatBytes(storage.categories.artifacts_bytes)}</td>
                    </tr>
                    <tr>
                      <th scope="row">Journal</th>
                      <td>{formatBytes(storage.categories.journal_bytes)}</td>
                    </tr>
                    <tr>
                      <th scope="row">Conversations &amp; settings</th>
                      <td>
                        {formatBytes(
                          storage.categories.client_state_bytes + storage.categories.settings_bytes,
                        )}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row">Workspaces</th>
                      <td>{formatBytes(storage.categories.workspaces_bytes)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="settings-storage-prune">
                <div className="settings-storage-prune__controls">
                  <span className="settings-storage-prune__label">Clean up old artifacts</span>
                  <label htmlFor={keepLatestId}>Keep latest</label>
                  <select
                    id={keepLatestId}
                    aria-label="Keep latest"
                    value={keepLatest}
                    disabled={!onPruneStorage || pruneBusy}
                    onChange={(event) => setKeepLatest(Number(event.currentTarget.value))}
                  >
                    {KEEP_LATEST_CHOICES.map((count) => (
                      <option key={count} value={count}>
                        {count} designs
                      </option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!onPruneStorage || pruneBusy}
                    onClick={() => void runPrune(true)}
                  >
                    Preview
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={!onPruneStorage || pruneBusy}
                    onClick={() => void runPrune(false)}
                  >
                    Clean up
                  </Button>
                </div>
                {pruneResult ? (
                  <p className="settings-section__hint settings-storage-prune__result" role="status">
                    {pruneResult.dry_run ? 'Preview' : 'Cleaned up'}:{' '}
                    {formatCount(pruneResult.removed_blobs)} artifacts ·{' '}
                    {formatBytes(pruneResult.reclaimed_bytes)}{' '}
                    {pruneResult.dry_run ? 'would be reclaimed' : 'reclaimed'} ·{' '}
                    {formatCount(pruneResult.protected_designs)} designs protected
                    {pruneResult.journal_chain_preserved ? ' · journal preserved' : ''}.
                  </p>
                ) : null}
                {pruneError ? (
                  <p className="settings-section__hint" role="alert">
                    {pruneError}
                  </p>
                ) : null}
              </div>
            </>
          ) : null}
        </SettingsGroup>
      ) : null}

      {dataDir || onOpenDataFolder ? (
        <div className="settings-folder-row">
          <span className="settings-folder-row__label">Data folder</span>
          <code className="settings-data-path">{dataDir ?? MISSING}</code>
          {onOpenDataFolder ? (
            <Button size="sm" variant="secondary" onClick={onOpenDataFolder}>
              Open folder
            </Button>
          ) : null}
        </div>
      ) : null}

      <Confirm
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="Clear local history?"
        paragraph={`${conversationCount} ${
          conversationCount === 1 ? 'conversation' : 'conversations'
        } and their messages are removed from this machine.`}
        consequence="Backend designs, artifacts, the journal and API keys are kept. Local history is not turned off."
        confirmLabel="Clear history"
        onConfirm={clear}
      />
    </SettingsSectionShell>
  );
}
