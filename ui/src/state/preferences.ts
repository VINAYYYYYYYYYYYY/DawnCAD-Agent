/**
 * Persisted appearance and layout preferences. This is the only localStorage
 * writer in the product, and it stores no secret, prompt or geometry.
 */

import { create } from 'zustand';

import type { ProviderRecord } from '../api/types';
import { isCadProviderId, isLegacyChatProviderId } from '../lib/ids';
import { applyMotion } from '../lib/motion';
import type { MotionPreference } from '../lib/motion';

export type ReasoningEffort = 'auto' | 'off' | 'low' | 'medium' | 'high';
export type ThemePreference = 'light' | 'dark' | 'system';
export type Density = 'comfortable' | 'compact';
export type StartupPreference = 'new' | 'restore';
export type SendShortcut = 'enter' | 'mod-enter';
export type FreecadAfterBuild = 'files' | 'open' | 'live';
export type ChatTextSize = 'small' | 'default' | 'large';

export const PREFERENCES_STORAGE_KEY = 'dawn-cad-studio.preferences.v1';
export const PANEL_DEFAULT_WIDTH = 420;
export const PANEL_MIN_WIDTH = 320;
export const PANEL_MAX_WIDTH = 720;

export interface PreferencesState {
  reasoningEffort: ReasoningEffort;
  theme: ThemePreference;
  density: Density;
  motion: MotionPreference;
  sidebarCollapsed: boolean;
  panelWidth: number;
  localHistory: boolean;
  /** Start with a fresh chat or the last conversation (SPEC §5.10.1). */
  startup: StartupPreference;
  /** Last model chosen per provider. Model ids are public; no secret. */
  defaultModels: Readonly<Record<string, string>>;
  /** The last chat provider chosen, so a restart resumes the same route. */
  providerId: string | null;
  /** The last CAD tool chosen, so a restart or a new chat still builds. */
  cadProviderId: string | null;
  /** Whether the one-time removal of CLI provider ids has run. */
  providerMigrationDone: boolean;
  sendShortcut: SendShortcut;
  chatTextSize: ChatTextSize;
  showTimestamps: boolean;
  /** Animate incoming messages, the design card and thread transitions. */
  chatAnimations: boolean;
  /** Animate the waiting row while a model and a CAD tool are working. */
  generationAnimations: boolean;
  /** Keep the newest message in view while a reply arrives. */
  autoScroll: boolean;
  /** Show the real journal stage lines in the waiting row. */
  showStageLines: boolean;
  freecadAfterBuild: FreecadAfterBuild;
  /** Whether the one-time switch to building live in FreeCAD has run. */
  afterBuildLiveMigrated: boolean;
  setFreecadAfterBuild(value: FreecadAfterBuild): void;
  setReasoningEffort(value: ReasoningEffort): void;
  setTheme(theme: ThemePreference): void;
  setDensity(density: Density): void;
  setMotion(motion: MotionPreference): void;
  setSidebarCollapsed(collapsed: boolean): void;
  toggleSidebar(): void;
  setPanelWidth(width: number): void;
  setLocalHistory(enabled: boolean): void;
  setStartup(startup: StartupPreference): void;
  rememberModel(providerId: string, modelId: string | null): void;
  setProvider(providerId: string | null): void;
  setCadProvider(cadProviderId: string | null): void;
  migrateLegacyProvider(providers: readonly ProviderRecord[]): {
    providerId: string | null;
    migrated: boolean;
  };
  setSendShortcut(shortcut: SendShortcut): void;
  setChatTextSize(size: ChatTextSize): void;
  setShowTimestamps(show: boolean): void;
  setChatAnimations(enabled: boolean): void;
  setGenerationAnimations(enabled: boolean): void;
  setAutoScroll(enabled: boolean): void;
  setShowStageLines(enabled: boolean): void;
  reset(): void;
}

interface PersistedPreferences {
  reasoningEffort: ReasoningEffort;
  theme: ThemePreference;
  density: Density;
  motion: MotionPreference;
  sidebarCollapsed: boolean;
  panelWidth: number;
  localHistory: boolean;
  startup: StartupPreference;
  defaultModels: Record<string, string>;
  providerId: string | null;
  cadProviderId: string | null;
  providerMigrationDone: boolean;
  sendShortcut: SendShortcut;
  chatTextSize: ChatTextSize;
  showTimestamps: boolean;
  chatAnimations: boolean;
  generationAnimations: boolean;
  autoScroll: boolean;
  showStageLines: boolean;
  freecadAfterBuild: FreecadAfterBuild;
  /** Whether the one-time switch to building live in FreeCAD has run. */
  afterBuildLiveMigrated: boolean;
}

const DEFAULTS: PersistedPreferences = {
  reasoningEffort: 'auto',
  theme: 'system',
  density: 'comfortable',
  motion: 'system',
  sidebarCollapsed: false,
  panelWidth: PANEL_DEFAULT_WIDTH,
  localHistory: true,
  startup: 'new',
  defaultModels: {},
  providerId: null,
  cadProviderId: null,
  providerMigrationDone: false,
  sendShortcut: 'enter',
  chatTextSize: 'default',
  showTimestamps: false,
  chatAnimations: true,
  generationAnimations: true,
  autoScroll: true,
  showStageLines: true,
  freecadAfterBuild: 'live',
  afterBuildLiveMigrated: true,
};

function clampWidth(width: number): number {
  if (!Number.isFinite(width)) return PANEL_DEFAULT_WIDTH;
  return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, Math.round(width)));
}

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return value === 'auto' || value === 'off' || value === 'low' || value === 'medium' || value === 'high';
}

function isTheme(value: unknown): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system';
}

function isDensity(value: unknown): value is Density {
  return value === 'comfortable' || value === 'compact';
}

function isMotion(value: unknown): value is MotionPreference {
  return value === 'system' || value === 'reduced' || value === 'full';
}

function isStartup(value: unknown): value is StartupPreference {
  return value === 'new' || value === 'restore';
}

function readDefaultModels(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const models: Record<string, string> = {};
  for (const [provider, modelId] of Object.entries(value)) {
    if (typeof modelId === 'string' && modelId.length > 0) models[provider] = modelId;
  }
  return models;
}

function readPersisted(): PersistedPreferences {
  if (typeof window === 'undefined' || !window.localStorage) return { ...DEFAULTS };
  try {
    const raw = window.localStorage.getItem(PREFERENCES_STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return { ...DEFAULTS };
    const record = value as Record<string, unknown>;
    return {
      reasoningEffort: isReasoningEffort(record['reasoningEffort']) ? record['reasoningEffort'] : 'auto',
      // 2026-11-12: the user asked for FreeCAD to open and show each build,
      // so a saved 'files only' from before this release switches to live
      // once; a choice made after the switch is kept.
      freecadAfterBuild:
        record['afterBuildLiveMigrated'] !== true
          ? 'live'
          : record['freecadAfterBuild'] === 'files' || record['freecadAfterBuild'] === 'open' || record['freecadAfterBuild'] === 'live'
            ? record['freecadAfterBuild']
            : DEFAULTS.freecadAfterBuild,
      afterBuildLiveMigrated: true,
      theme: isTheme(record['theme']) ? record['theme'] : DEFAULTS.theme,
      density: isDensity(record['density']) ? record['density'] : DEFAULTS.density,
      motion: isMotion(record['motion']) ? record['motion'] : DEFAULTS.motion,
      sidebarCollapsed:
        typeof record['sidebarCollapsed'] === 'boolean'
          ? record['sidebarCollapsed']
          : DEFAULTS.sidebarCollapsed,
      panelWidth:
        typeof record['panelWidth'] === 'number'
          ? clampWidth(record['panelWidth'])
          : DEFAULTS.panelWidth,
      localHistory:
        typeof record['localHistory'] === 'boolean'
          ? record['localHistory']
          : DEFAULTS.localHistory,
      startup: isStartup(record['startup']) ? record['startup'] : DEFAULTS.startup,
      defaultModels: readDefaultModels(record['defaultModels']),
      providerId:
        typeof record['providerId'] === 'string' && record['providerId'].length > 0
          ? record['providerId']
          : DEFAULTS.providerId,
      cadProviderId:
        typeof record['cadProviderId'] === 'string' && isCadProviderId(record['cadProviderId'])
          ? record['cadProviderId']
          : DEFAULTS.cadProviderId,
      providerMigrationDone:
        typeof record['providerMigrationDone'] === 'boolean'
          ? record['providerMigrationDone']
          : DEFAULTS.providerMigrationDone,
      sendShortcut: record['sendShortcut'] === 'mod-enter' ? 'mod-enter' : DEFAULTS.sendShortcut,
      chatTextSize: record['chatTextSize'] === 'small' || record['chatTextSize'] === 'large'
        ? record['chatTextSize'] : DEFAULTS.chatTextSize,
      showTimestamps: typeof record['showTimestamps'] === 'boolean'
        ? record['showTimestamps'] : DEFAULTS.showTimestamps,
      chatAnimations: typeof record['chatAnimations'] === 'boolean'
        ? record['chatAnimations'] : DEFAULTS.chatAnimations,
      generationAnimations: typeof record['generationAnimations'] === 'boolean'
        ? record['generationAnimations'] : DEFAULTS.generationAnimations,
      autoScroll: typeof record['autoScroll'] === 'boolean'
        ? record['autoScroll'] : DEFAULTS.autoScroll,
      showStageLines: typeof record['showStageLines'] === 'boolean'
        ? record['showStageLines'] : DEFAULTS.showStageLines,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function writePersisted(preferences: PersistedPreferences): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    /* A full or blocked storage keeps the in-memory preference. */
  }
}

/** Resolve and write the theme, density, motion and animation attributes. */
export function applyAppearance(): void {
  if (typeof document === 'undefined') return;
  const {
    theme,
    density,
    motion,
    chatTextSize,
    chatAnimations,
    generationAnimations,
  } = usePreferences.getState();
  const systemDark =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const resolved = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;
  const root = document.documentElement;
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-theme-preference', theme);
  root.setAttribute('data-density', density);
  root.setAttribute('data-chat-size', chatTextSize);
  root.setAttribute('data-chat-animations', chatAnimations ? 'on' : 'off');
  root.setAttribute('data-generation-animations', generationAnimations ? 'on' : 'off');
  applyMotion(motion);
}

let systemThemeListening = false;

/** Follow the OS theme live while the preference is System (SPEC §2.1). */
export function installSystemThemeListener(): void {
  if (systemThemeListening || typeof window === 'undefined') return;
  if (typeof window.matchMedia !== 'function') return;
  systemThemeListening = true;
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = (): void => {
    if (usePreferences.getState().theme === 'system') applyAppearance();
  };
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', onChange);
  } else if (typeof query.addListener === 'function') {
    query.addListener(onChange);
  }
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const onMotion = (): void => {
    if (usePreferences.getState().motion === 'system') applyAppearance();
  };
  if (typeof motionQuery.addEventListener === 'function') {
    motionQuery.addEventListener('change', onMotion);
  } else if (typeof motionQuery.addListener === 'function') {
    motionQuery.addListener(onMotion);
  }
}

const initial = readPersisted();

/**
 * Resolve a removed CLI provider id to one the product still has: the first
 * configured API-key provider, else OpenCode Go, else the local helper.
 */
export function resolveLegacyProvider(
  legacyId: string,
  providers: readonly ProviderRecord[],
): string {
  if (!isLegacyChatProviderId(legacyId)) return legacyId;
  const firstConfigured = providers.find(
    (provider) => provider.kind === 'api_key' && provider.configured,
  );
  if (firstConfigured) return firstConfigured.id;
  if (providers.some((provider) => provider.id === 'opencode_go')) return 'opencode_go';
  return 'local';
}

function persistCurrent(): void {
  const state = usePreferences.getState();
  writePersisted({
    reasoningEffort: state.reasoningEffort,
    freecadAfterBuild: state.freecadAfterBuild,
    afterBuildLiveMigrated: true,
    theme: state.theme,
    density: state.density,
    motion: state.motion,
    sidebarCollapsed: state.sidebarCollapsed,
    panelWidth: state.panelWidth,
    localHistory: state.localHistory,
    startup: state.startup,
    defaultModels: { ...state.defaultModels },
    providerId: state.providerId,
    cadProviderId: state.cadProviderId,
    providerMigrationDone: state.providerMigrationDone,
    sendShortcut: state.sendShortcut,
    chatTextSize: state.chatTextSize,
    showTimestamps: state.showTimestamps,
    chatAnimations: state.chatAnimations,
    generationAnimations: state.generationAnimations,
    autoScroll: state.autoScroll,
    showStageLines: state.showStageLines,
  });
}

/** The theme, density and motion preferences (SPEC §2.1, §3.7, §8.4). */
export const usePreferences = create<PreferencesState>()((set, get) => ({
  ...initial,
  setReasoningEffort: (reasoningEffort) => { set({ reasoningEffort }); persistCurrent(); },
  setFreecadAfterBuild: (freecadAfterBuild) => { set({ freecadAfterBuild }); persistCurrent(); },
  setTheme: (theme) => {
    set({ theme });
    persistCurrent();
    applyAppearance();
  },
  setDensity: (density) => {
    set({ density });
    persistCurrent();
    applyAppearance();
  },
  setMotion: (motion) => {
    set({ motion });
    persistCurrent();
    applyAppearance();
  },
  setSidebarCollapsed: (sidebarCollapsed) => {
    set({ sidebarCollapsed });
    persistCurrent();
  },
  toggleSidebar: () => {
    set({ sidebarCollapsed: !get().sidebarCollapsed });
    persistCurrent();
  },
  setPanelWidth: (panelWidth) => {
    set({ panelWidth: clampWidth(panelWidth) });
    persistCurrent();
  },
  setLocalHistory: (localHistory) => {
    set({ localHistory });
    persistCurrent();
  },
  setStartup: (startup) => {
    set({ startup });
    persistCurrent();
  },
  rememberModel: (providerId, modelId) => {
    const defaultModels = { ...get().defaultModels };
    if (modelId && modelId.length > 0) defaultModels[providerId] = modelId;
    else delete defaultModels[providerId];
    set({ defaultModels });
    persistCurrent();
  },
  setProvider: (providerId) => {
    set({ providerId });
    persistCurrent();
  },
  setCadProvider: (cadProviderId) => {
    set({ cadProviderId });
    persistCurrent();
  },
  migrateLegacyProvider: (providers) => {
    if (get().providerMigrationDone) {
      return { providerId: get().providerId, migrated: false };
    }
    const current = get().providerId;
    const legacy = current !== null && isLegacyChatProviderId(current);
    const providerId = legacy && current !== null
      ? resolveLegacyProvider(current, providers)
      : current;
    // Stale model choices keyed by a removed id cannot mean anything for a
    // new provider; drop them without inventing a replacement.
    const defaultModels = { ...get().defaultModels };
    for (const key of Object.keys(defaultModels)) {
      if (isLegacyChatProviderId(key)) delete defaultModels[key];
    }
    set({ providerId, defaultModels, providerMigrationDone: true });
    persistCurrent();
    return { providerId, migrated: legacy && providerId !== current };
  },
  setSendShortcut: (sendShortcut) => {
    set({ sendShortcut });
    persistCurrent();
  },
  setChatTextSize: (chatTextSize) => {
    set({ chatTextSize });
    persistCurrent();
    applyAppearance();
  },
  setShowTimestamps: (showTimestamps) => {
    set({ showTimestamps });
    persistCurrent();
  },
  setChatAnimations: (chatAnimations) => {
    set({ chatAnimations });
    persistCurrent();
    applyAppearance();
  },
  setGenerationAnimations: (generationAnimations) => {
    set({ generationAnimations });
    persistCurrent();
    applyAppearance();
  },
  setAutoScroll: (autoScroll) => {
    set({ autoScroll });
    persistCurrent();
  },
  setShowStageLines: (showStageLines) => {
    set({ showStageLines });
    persistCurrent();
  },
  reset: () => {
    set({
      ...DEFAULTS,
      providerId: null,
      providerMigrationDone: true,
      localHistory: get().localHistory,
    });
    persistCurrent();
    applyAppearance();
  },
}));

/** Cycle Light → Dark → System for the sidebar's quick switch. */
export function nextTheme(theme: ThemePreference): ThemePreference {
  if (theme === 'light') return 'dark';
  if (theme === 'dark') return 'system';
  return 'light';
}
