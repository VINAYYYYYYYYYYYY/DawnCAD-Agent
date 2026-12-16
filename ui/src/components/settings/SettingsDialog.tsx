import { useEffect, useId, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

import type { CadProviderRecord, HealthResponse, IntegrationRecord, ProviderRecord, SettingsResponse } from '../../api/types';
import type { Connection } from '../../api/connection';
import type { StoragePruneResult, StorageSnapshot } from '../../api/state';
import type { CredentialProvider } from '../../api/settings';
import type { Density, ThemePreference } from '../../state/preferences';
import type { MotionPreference } from '../../lib/motion';
import { Button } from '../shared/Button';
import { Dialog } from '../shared/Dialog';
import { AboutSection } from './AboutSection';
import { CadSection } from './CadSection';
import { ChatSection } from './ChatSection';
import { ConnectionSection } from './ConnectionSection';
import { DataSection } from './DataSection';
import { GeneralSection } from './GeneralSection';
import { GenerationSection } from './GenerationSection';
import { ModelsSection } from './ModelsSection';
import { ShortcutsSection } from './ShortcutsSection';
import {
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  matchingSettingsSections,
  sectionsInGroup,
  settingsGroupLabel,
  settingsSectionGroup,
  settingsSectionLabel,
} from './settings-sections';
import type { SettingsSection, SettingsSectionEntry } from './settings-sections';
import { KeyHint } from '../shared/KeyHint';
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
  /** Additive storage usage and safe artifact pruning for Data & privacy. */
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
  const [search, setSearch] = useState('');
  const visibleSections = matchingSettingsSections(search);

  useEffect(() => { if (!open) setSearch(''); }, [open]);

  useEffect(() => {
    if (!open) return;
    const node = contentRef.current;
    if (node) node.scrollTop = 0;
  }, [open, section]);

  const select = (next: SettingsSection): void => {
    onSectionChange(next);
    navRefs.current.get(next)?.focus();
  };

  /** Cross-links inside a section move the rail focus with the content. */
  const goToSection = (next: SettingsSection): void => {
    select(next);
  };

  const onNavKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    current: SettingsSection,
  ): void => {
    const index = visibleSections.findIndex((entry) => entry.id === current);
    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown') nextIndex = (index + 1) % visibleSections.length;
    else if (event.key === 'ArrowUp') {
      nextIndex = (index - 1 + visibleSections.length) % visibleSections.length;
    } else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = visibleSections.length - 1;
    if (nextIndex === null) return;
    const next = visibleSections[nextIndex];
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
      description="Tune the workspace, providers and privacy on this device."
      footer={
        <div className="settings-footer">
          <Button variant="primary" onClick={() => onOpenChange(false)}>
            Done
          </Button>
          <span className="settings-footer__version">
            Preferences save on this device
            <span className="settings-footer__escape">
              <KeyHint keys="escape" /> to close
            </span>
          </span>
        </div>
      }
    >
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          <div className="settings-search">
            <Search size={14} aria-hidden="true" />
            <input type="search" aria-label="Search settings" placeholder="Search settings…" value={search}
              onChange={(event) => {
                const query = event.target.value;
                setSearch(query);
                const matches = matchingSettingsSections(query);
                if (matches.length && !matches.some((entry) => entry.id === section)) {
                  onSectionChange(matches[0]!.id);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && search) {
                  event.preventDefault(); event.stopPropagation(); setSearch('');
                }
              }} />
          </div>
          {visibleSections.length === 0 ? <p className="settings-search-empty" role="status">No matching settings</p> : null}
          <div className="settings-nav__sections">
          {SETTINGS_GROUPS.map((group) => {
            const entries = sectionsInGroup(visibleSections, group.id);
            if (entries.length === 0) return null;
            return (
              <div className="settings-nav__group" role="presentation" key={group.id}>
                <p className="settings-nav__group-label" aria-hidden="true">
                  {group.label}
                </p>
                {entries.map((entry) => {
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
            <p className="settings-panel__eyebrow" aria-hidden="true">
              {settingsGroupLabel(settingsSectionGroup(section))}
            </p>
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
                onOpenSection={(next) => goToSection(next)}
              />
            ) : null}

            {section === 'chat' ? (
              <ChatSection onOpenGeneral={() => goToSection('general')} />
            ) : null}

            {section === 'generation' ? (
              <GenerationSection onOpenChat={() => goToSection('chat')} />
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
                integrations={integrations}
                cadProviderId={cadProviderId}
                onCadProviderChange={onCadProviderChange}
                cadProbedAt={cadProbedAt}
              />
            ) : null}

            {section === 'connection' ? (
              <ConnectionSection
                health={health}
                connection={connection}
                bridgeAvailable={bridgeAvailable}
                onReconnect={onReconnect}
                onDisconnect={onDisconnect}
                onRunSetup={onRunSetup}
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
