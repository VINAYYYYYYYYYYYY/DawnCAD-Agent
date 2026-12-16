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

function credentialBackendDescription(backend: string): string {
  switch (backend) {
    case 'file':
      return 'Local file fallback (studio-settings.json)';
    case 'secret_service':
      return 'OS Keychain (Linux Secret Service)';
    case 'macos_keychain':
      return 'OS Keychain (macOS)';
    case 'windows_dpapi':
      return 'OS credential vault (Windows DPAPI)';
    default:
      return `Credential backend (${backend})`;
  }
}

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
      else setPruneError('Storage prune did not complete.');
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

  return (
    <SettingsSectionShell
      title="Data & privacy"
      description="Control what is saved on this device and keep a copy of your conversations."
    >
      <SettingsGroup title="Local history">
        <Toggle
          checked={localHistory}
          onCheckedChange={onLocalHistoryChange}
          label="Keep conversation history on this device"
          description={
            localHistory
              ? 'Save chats and drafts between sessions.'
              : 'Chats are kept for this session only.'
          }
        />
        <p className="settings-section__hint">
          Turning local history off does not delete what is already stored. Use Clear history for
          that; it is a separate action.
        </p>
      </SettingsGroup>

      {onExportHistory ? <SettingsGroup title="Export conversations">
        <p className="settings-section__hint">Save a JSON copy of the chats available in this window. Connection credentials are excluded.</p>
        <div><Button onClick={onExportHistory} disabled={conversationCount === 0}>Export conversations</Button></div>
      </SettingsGroup> : null}

      <SettingsGroup title="Clear local history">
        <div className="settings-data-actions">
          <Button
            variant="danger"
            disabled={conversationCount === 0}
            onClick={() => {
              if (confirmClearHistory) setConfirmClear(true);
              else onClearHistory();
            }}
          >
            Clear history ({conversationCount})
          </Button>
          <span className="settings-section__hint">
            {conversationCount === 0
              ? 'Nothing is stored in this window.'
              : `${conversationCount} ${
                  conversationCount === 1 ? 'conversation is' : 'conversations are'
                } ${localHistory ? 'saved on this device' : 'in this session'}.`}
          </span>
        </div>
        <p className="settings-section__hint">
          Clearing removes the local conversation store, drafts and saved model preferences. It does
          not delete backend designs, artifacts, the journal or API keys.
        </p>
      </SettingsGroup>

      {showStorage ? (
        <SettingsGroup
          title="Storage & credentials"
          actions={
            onRefreshStorage ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={storageLoading}
                onClick={onRefreshStorage}
              >
                Refresh storage
              </Button>
            ) : undefined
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
            <div className="settings-storage-summary">
              <p className="settings-section__hint">
                Total disk usage: <strong>{formatBytes(storage.total_bytes)}</strong>
                {' · '}
                {storage.quota_bytes !== null
                  ? `quota ${formatBytes(storage.quota_bytes)}${
                      storage.over_quota ? ' (over quota)' : ''
                    }`
                  : 'no storage quota configured'}
              </p>
              <p className="settings-section__hint">
                Backend data folder: <code>{storage.data_dir}</code>
              </p>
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
                      <th scope="row">Conversations &amp; preferences</th>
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
              <p className="settings-section__hint">
                Recorded designs: <strong>{formatCount(storage.designs.total_recorded)}</strong>
                {' · '}
                active workspace designs:{' '}
                <strong>{formatCount(storage.designs.active_workspace_designs.length)}</strong>
              </p>
              <p className="settings-section__hint">
                Reclaimable binary artifacts:{' '}
                <strong>{formatCount(storage.designs.prunable_artifacts)}</strong>
                {' · '}
                <strong>{formatBytes(storage.designs.prunable_bytes)}</strong> reclaimable.
              </p>
              <p className="settings-section__hint">
                OS credential store:{' '}
                <strong>
                  {credentialBackendDescription(storage.credential_store.active_backend)}
                </strong>{' '}
                (<code>{storage.credential_store.active_backend}</code> · policy mode{' '}
                <code>{storage.credential_store.mode}</code>).
              </p>
              <p className="settings-section__hint">
                API keys are kept in the OS Keychain or credential vault when available; without
                an OS vault they fall back to the restricted local file{' '}
                <code>studio-settings.json</code> in the backend data directory. Keys are never
                stored in browser storage and cannot be read back.
              </p>
              <div className="settings-storage-prune">
                <div className="settings-storage-prune__title">Prune old build artifacts</div>
                <div className="settings-storage-prune__controls">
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
                    Prune artifacts
                  </Button>
                </div>
                <p className="settings-section__hint">
                  Pruning removes only old or unreferenced binary artifacts. The hash-chained
                  session journal and designs used by active workspaces are never deleted; scripts
                  are always kept so past builds remain auditable.
                </p>
                {pruneResult ? (
                  <p className="settings-section__hint settings-storage-prune__result" role="status">
                    {pruneResult.dry_run ? 'Preview' : 'Pruned'}:{' '}
                    {formatCount(pruneResult.removed_blobs)} binary artifacts ·{' '}
                    {formatBytes(pruneResult.reclaimed_bytes)}{' '}
                    {pruneResult.dry_run ? 'would be reclaimed' : 'reclaimed'} ·{' '}
                    {formatCount(pruneResult.protected_designs)} designs protected · journal
                    chain {pruneResult.journal_chain_preserved ? 'preserved' : 'NOT preserved'}.
                  </p>
                ) : null}
                {pruneError ? (
                  <p className="settings-section__hint" role="alert">
                    {pruneError}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
        </SettingsGroup>
      ) : null}

      <details className="settings-disclosure"><summary>Storage details</summary>
      <SettingsGroup title="What is stored where">
        <div className="settings-table-scroll">
          <table className="data-table settings-storage" aria-label="Where Dawn CAD stores data">
            <thead>
              <tr>
                <th scope="col">Data</th>
                <th scope="col">Where</th>
                <th scope="col">Survives restart</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Bearer token</td>
                <td>This window&apos;s memory</td>
                <td>No</td>
              </tr>
              <tr>
                <td>API keys</td>
                <td>OS Keychain (with file fallback in studio-settings.json)</td>
                <td>Yes, until cleared</td>
              </tr>
              <tr>
                <td>Conversations, messages, drafts</td>
                <td>Backend data directory (studio-state.sqlite3)</td>
                <td>Yes, unless history is off</td>
              </tr>
              <tr>
                <td>Designs, artifacts, journal</td>
                <td>Backend data directory (studio-journal.sqlite3, artifacts/)</td>
                <td>Yes</td>
              </tr>
              <tr>
                <td>Theme, density, motion, start-up, panel widths, model preference</td>
                <td>Backend data directory (studio-state.sqlite3)</td>
                <td>Yes</td>
              </tr>
              <tr>
                <td>Telemetry</td>
                <td>Nowhere — none is collected</td>
                <td>{MISSING}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </SettingsGroup></details>

      {onOpenDataFolder || dataFolderPath ? <SettingsGroup title="Data folder">
        <div className="settings-data-actions">
          <Button
            size="sm"
            disabled={onOpenDataFolder === undefined}
            onClick={onOpenDataFolder}
          >
            Open data folder
          </Button>
          <span className="settings-data-path">{dataFolderPath ?? MISSING}</span>
        </div>
        <p className="settings-section__hint">
          {onOpenDataFolder === undefined
            ? 'Only the desktop shell can open the folder. The path is shown as read-only text when the shell or backend reports it.'
            : 'The folder opens through the desktop shell. It contains backend settings, the journal and artifacts.'}
        </p>
      </SettingsGroup> : null}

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
