import { useEffect, useId, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

import type { AnalysisSolverRecord } from '../../api/analysis';
import type { CadProviderRecord, HealthResponse, IntegrationRecord, ProviderRecord, SettingsResponse } from '../../api/types';
import type { Connection } from '../../api/connection';
import type { StoragePruneResult, StorageSnapshot } from '../../api/state';
import type { CredentialProvider } from '../../api/settings';
import type { Density, ThemePreference } from '../../state/preferences';
import type { MotionPreference } from '../../lib/motion';
import { Dialog } from '../shared/Dialog';
import { AboutSection } from './AboutSection';
import { CadSection } from './CadSection';
import { DataSection } from './DataSection';
import { GeneralSection } from './GeneralSection';
import { ModelsSection } from './ModelsSection';
import { ShortcutsSection } from './ShortcutsSection';
import {
  SETTINGS_SECTIONS,
  settingsSectionLabel,
} from './settings-sections';
import type { SettingsSection, SettingsSectionEntry } from './settings-sections';
import '../../styles/settings.css';

export type { SettingsSection, SettingsSectionEntry };
export { SETTINGS_SECTIONS };

export interface SettingsDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  section: SettingsSection;
  onSectionChange(section: SettingsSection): void;
  health: HealthResponse | null;
  connection: Connection | null;
  bridgeAvailable: boolean;
  settings: SettingsResponse | null;
  settingsLoading: boolean;
  settingsError: string | null;
  onRefreshSettings(): void;
  onSaveKey(provider: CredentialProvider, apiKey: string): Promise<void>;
  onClearKey(provider: CredentialProvider): Promise<void>;
  /** Save provider options (region, resource, base URL) through `/settings`. */
  onSaveOptions?:
    | ((provider: string, options: Record<string, string | null>) => Promise<void>)
    | undefined;
  cadProviders: readonly CadProviderRecord[];
  cadLoading: boolean;
  cadError: string | null;
  onReprobeCad(): void;
  analysisSolvers?: readonly AnalysisSolverRecord[] | undefined;
  analysisLoading?: boolean | undefined;
  analysisError?: string | null | undefined;
  onReprobeAnalysis?: (() => void) | undefined;
  integrations: readonly IntegrationRecord[];
  onDisconnect(): void;
  onReconnect(): void;
  onRunSetup(): void;
  onResetPreferences(): void;
  onClearHistory(): void;
  onExportHistory?: (() => void) | undefined;
  conversationCount: number;
  localHistory: boolean;
  onLocalHistoryChange(enabled: boolean): void;
  theme: ThemePreference;
  density: Density;
  motion: MotionPreference;
  onThemeChange(theme: ThemePreference): void;
  onDensityChange(density: Density): void;
  onMotionChange(motion: MotionPreference): void;
  appVersion: string;

  /* Additive, optional integration props. The base contract above is frozen. */
  /** The persisted start-up choice, when the app shell owns it. */
  startup?: 'new' | 'restore' | undefined;
  onStartupChange?: ((startup: 'new' | 'restore') => void) | undefined;
  /** The session CAD target shared with the composer; never persisted. */
  cadProviderId?: string | null | undefined;
  onCadProviderChange?: ((providerId: string | null) => void) | undefined;
  /** ISO time of the last successful CAD probe, when the shell records one. */
  cadProbedAt?: string | null | undefined;
  /** Last-used model ids per provider, persisted by the app shell. */
  defaultModels?: Readonly<Record<string, string | null>> | undefined;
  onDefaultModelChange?:
    | ((providerId: string, modelId: string | null) => void)
    | undefined;
  /**
   * Ask for the clear-history confirmation inside this dialog. Default false:
   * the app shell already confirms `onClearHistory` today. Set true only when
   * the shell stops wrapping that callback.
   */
  confirmClearHistory?: boolean | undefined;
  /** Desktop bridge: reveal the backend data directory. */
  onOpenDataFolder?: (() => void) | undefined;
  dataFolderPath?: string | null | undefined;
  buildDate?: string | null | undefined;
  /** An error code only; never a message that might carry a secret. */
  lastErrorCode?: string | null | undefined;
  /** Stable platform override for the shortcut table. */
  platform?: 'mac' | 'other' | undefined;
  /** The live provider registry, so a saved key updates while the dialog is open. */
  providers?: readonly ProviderRecord[] | undefined;
  /** Open and scroll to one provider, e.g. from the composer's “Set up…” row. */
  focusProviderId?: string | null | undefined;
  /** Additive storage usage and safe artifact pruning for Data & storage. */
  storage?: StorageSnapshot | null | undefined;
  storageLoading?: boolean | undefined;
  storageError?: string | null | undefined;
  onRefreshStorage?: (() => void) | undefined;
  onPruneStorage?:
    | ((keepLatest: number, dryRun: boolean) => Promise<StoragePruneResult | null>)
    | undefined;
}

export function SettingsDialog(props: SettingsDialogProps) {
  const {
    open,
    onOpenChange,
    section,
    onSectionChange,
    health,
    connection,
    bridgeAvailable,
    settings,
    settingsLoading,
    settingsError,
    onRefreshSettings,
    onSaveKey,
    onClearKey,
    onSaveOptions,
    cadProviders,
    cadLoading,
    cadError,
    onReprobeCad,
    analysisSolvers,
    analysisLoading,
    analysisError,
    onReprobeAnalysis,
    integrations,
    onDisconnect,
    onReconnect,
    onRunSetup,
    onResetPreferences,
    onClearHistory,
    onExportHistory,
    conversationCount,
    localHistory,
    onLocalHistoryChange,
    theme,
    density,
    motion,
    onThemeChange,
    onDensityChange,
    onMotionChange,
    appVersion,
    startup,
    onStartupChange,
    cadProviderId,
    onCadProviderChange,
    cadProbedAt,
    defaultModels,
    onDefaultModelChange,
    confirmClearHistory = false,
    onOpenDataFolder,
    dataFolderPath,
    buildDate,
    lastErrorCode,
    platform,
    providers: liveProviders,
    focusProviderId,
    storage,
    storageLoading,
    storageError,
    onRefreshStorage,
    onPruneStorage,
  } = props;

  const navRefs = useRef(new Map<SettingsSection, HTMLButtonElement>());
  const contentRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();
  const providers = settings?.providers ?? [];

  useEffect(() => {
    if (!open) return;
    const node = contentRef.current;
    if (node) node.scrollTop = 0;
  }, [open, section]);

  const select = (next: SettingsSection): void => {
    onSectionChange(next);
    navRefs.current.get(next)?.focus();
  };

  const onNavKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    current: SettingsSection,
  ): void => {
    const index = SETTINGS_SECTIONS.findIndex((entry) => entry.id === current);
    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown') nextIndex = (index + 1) % SETTINGS_SECTIONS.length;
    else if (event.key === 'ArrowUp') {
      nextIndex = (index - 1 + SETTINGS_SECTIONS.length) % SETTINGS_SECTIONS.length;
    } else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = SETTINGS_SECTIONS.length - 1;
    if (nextIndex === null) return;
    const next = SETTINGS_SECTIONS[nextIndex];
    if (!next) return;
    event.preventDefault();
    select(next.id);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Settings"
      className="settings-dialog"
    >
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          <div className="settings-nav__sections">
            {SETTINGS_SECTIONS.map((entry) => {
              const Icon = entry.icon;
              const active = section === entry.id;
              return (
                <button
                  key={entry.id}
                  ref={(node) => {
                    if (node) navRefs.current.set(entry.id, node);
                    else navRefs.current.delete(entry.id);
                  }}
                  type="button"
                  className="settings-nav__row"
                  id={`settings-nav-${entry.id}`}
                  aria-current={active ? 'page' : undefined}
                  aria-controls={panelId}
                  tabIndex={active ? 0 : -1}
                  onClick={() => onSectionChange(entry.id)}
                  onKeyDown={(event) => onNavKeyDown(event, entry.id)}
                >
                  <Icon size={18} strokeWidth={1.5} aria-hidden="true" />
                  <span>{entry.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        <div
          ref={contentRef}
          className="settings-content"
          id={panelId}
          role="region"
          aria-label={`${settingsSectionLabel(section)} settings`}
        >
          <div className="settings-panel" key={section}>
            <span className="visually-hidden" role="status">
              {settingsSectionLabel(section)} settings
            </span>
            {section === 'general' ? (
              <GeneralSection
                theme={theme}
                density={density}
                motion={motion}
                onThemeChange={onThemeChange}
                onDensityChange={onDensityChange}
                onMotionChange={onMotionChange}
                onResetPreferences={onResetPreferences}
                startup={startup}
                onStartupChange={onStartupChange}
              />
            ) : null}

            {section === 'models' ? (
              <ModelsSection
                settings={settings}
                settingsLoading={settingsLoading}
                settingsError={settingsError}
                onRefreshSettings={onRefreshSettings}
                onSaveKey={onSaveKey}
                onClearKey={onClearKey}
                onSaveOptions={onSaveOptions}
                defaultModels={defaultModels}
                onDefaultModelChange={onDefaultModelChange}
                providers={liveProviders}
                focusProviderId={focusProviderId}
              />
            ) : null}

            {section === 'cad' ? (
              <CadSection
                cadProviders={cadProviders}
                cadLoading={cadLoading}
                cadError={cadError}
                onReprobeCad={onReprobeCad}
                analysisSolvers={analysisSolvers}
                analysisLoading={analysisLoading}
                analysisError={analysisError}
                onReprobeAnalysis={onReprobeAnalysis}
                integrations={integrations}
                cadProviderId={cadProviderId}
                onCadProviderChange={onCadProviderChange}
                cadProbedAt={cadProbedAt}
              />
            ) : null}

            {section === 'data' ? (
              <DataSection
                conversationCount={conversationCount}
                localHistory={localHistory}
                onLocalHistoryChange={onLocalHistoryChange}
                onClearHistory={onClearHistory}
                onExportHistory={onExportHistory}
                confirmClearHistory={confirmClearHistory}
                onOpenDataFolder={onOpenDataFolder}
                dataFolderPath={dataFolderPath}
                storage={storage}
                storageLoading={storageLoading}
                storageError={storageError}
                onRefreshStorage={onRefreshStorage}
                onPruneStorage={onPruneStorage}
              />
            ) : null}

            {section === 'shortcuts' ? <ShortcutsSection platform={platform} /> : null}

            {section === 'about' ? (
              <AboutSection
                appVersion={appVersion}
                health={health}
                providers={liveProviders ?? providers}
                cadProviders={cadProviders}
                connection={connection}
                bridgeAvailable={bridgeAvailable}
                onReconnect={onReconnect}
                onDisconnect={onDisconnect}
                onRunSetup={onRunSetup}
                buildDate={buildDate}
                lastErrorCode={lastErrorCode}
              />
            ) : null}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
