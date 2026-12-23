/**
 * Persisted appearance and layout preferences. This is the only localStorage
 * writer in the product, and it stores no secret, prompt or geometry.
 */

import { create } from 'zustand';

import { getConnection } from '../api/connection';
import { getBackendPreferences, saveBackendPreferences } from '../api/state';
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
export const CURRENT_SAFETY_DISCLAIMER_VERSION = '2026-04-v1';
export const PANEL_DEFAULT_WIDTH = 480;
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
  /** Default structural FEA material when a part does not declare one. */
  defaultAnalysisMaterial: string;
  /** Default target safety factor for FEA pass/fail checks. */
  defaultSafetyFactor: number;
  /** Attach completed FEA metrics to chat revisions for closed-loop redesigns. */
  analysisAutoFeedback: boolean;
  /** The accepted engineering safety notice version, or null until accepted. */
  safetyDisclaimerVersion: string | null;
  safetyDisclaimerAcceptedAt: string | null;
  setFreecadAfterBuild(value: FreecadAfterBuild): void;
  setDefaultAnalysisMaterial(material: string): void;
  setDefaultSafetyFactor(factor: number): void;
  setAnalysisAutoFeedback(enabled: boolean): void;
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
  /** Record that the user explicitly accepted the engineering safety notice. */
  acceptSafetyDisclaimer(): void;
  /** Pull persisted preferences from backend SQLite (no-op when disconnected). */
  hydrateFromBackend(): Promise<void>;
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
  defaultAnalysisMaterial: string;
  defaultSafetyFactor: number;
  analysisAutoFeedback: boolean;
  safetyDisclaimerVersion: string | null;
  safetyDisclaimerAcceptedAt: string | null;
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
  defaultAnalysisMaterial: '6061-T6',
  defaultSafetyFactor: 2.0,
  analysisAutoFeedback: true,
  safetyDisclaimerVersion: null,
  safetyDisclaimerAcceptedAt: null,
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
      defaultAnalysisMaterial:
        typeof record['defaultAnalysisMaterial'] === 'string' && record['defaultAnalysisMaterial'].trim().length > 0
          ? record['defaultAnalysisMaterial'].trim()
          : DEFAULTS.defaultAnalysisMaterial,
      defaultSafetyFactor:
        typeof record['defaultSafetyFactor'] === 'number' &&
        Number.isFinite(record['defaultSafetyFactor']) &&
        record['defaultSafetyFactor'] >= 0.5 &&
        record['defaultSafetyFactor'] <= 20
          ? record['defaultSafetyFactor']
          : DEFAULTS.defaultSafetyFactor,
      analysisAutoFeedback:
        typeof record['analysisAutoFeedback'] === 'boolean'
          ? record['analysisAutoFeedback']
          : DEFAULTS.analysisAutoFeedback,
      safetyDisclaimerVersion: typeof record['safetyDisclaimerVersion'] === 'string'
        ? record['safetyDisclaimerVersion'] : null,
      safetyDisclaimerAcceptedAt: typeof record['safetyDisclaimerAcceptedAt'] === 'string'
        ? record['safetyDisclaimerAcceptedAt'] : null,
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

function persistedFromState(state: PreferencesState): PersistedPreferences {
  return {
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
    defaultAnalysisMaterial: state.defaultAnalysisMaterial,
    defaultSafetyFactor: state.defaultSafetyFactor,
    analysisAutoFeedback: state.analysisAutoFeedback,
    safetyDisclaimerVersion: state.safetyDisclaimerVersion,
    safetyDisclaimerAcceptedAt: state.safetyDisclaimerAcceptedAt,
  };
}

/** Push the browser preference document to backend SQLite, best effort. */
function syncPreferencesToBackend(state: PreferencesState): void {
  if (getConnection() === null) return;
  const payload = { ...persistedFromState(state) } as Record<string, unknown>;
  // Never let a backend failure surface as an unhandled rejection: the local
  // copy remains authoritative when the older backend has no preferences route.
  void saveBackendPreferences(payload).catch(() => undefined);
}

function persistCurrent(): void {
  const state = usePreferences.getState();
  writePersisted(persistedFromState(state));
  syncPreferencesToBackend(state);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** Whether the current in-memory document differs from the factory defaults. */
function hasNonDefaultPreferences(state: PreferencesState): boolean {
  const persisted = persistedFromState(state);
  return (
    persisted.reasoningEffort !== DEFAULTS.reasoningEffort ||
    persisted.theme !== DEFAULTS.theme ||
    persisted.density !== DEFAULTS.density ||
    persisted.motion !== DEFAULTS.motion ||
    persisted.sidebarCollapsed !== DEFAULTS.sidebarCollapsed ||
    persisted.panelWidth !== DEFAULTS.panelWidth ||
    persisted.localHistory !== DEFAULTS.localHistory ||
    persisted.startup !== DEFAULTS.startup ||
    Object.keys(persisted.defaultModels).length > 0 ||
    persisted.providerId !== DEFAULTS.providerId ||
    persisted.cadProviderId !== DEFAULTS.cadProviderId ||
    persisted.sendShortcut !== DEFAULTS.sendShortcut ||
    persisted.chatTextSize !== DEFAULTS.chatTextSize ||
    persisted.showTimestamps !== DEFAULTS.showTimestamps ||
    persisted.chatAnimations !== DEFAULTS.chatAnimations ||
    persisted.generationAnimations !== DEFAULTS.generationAnimations ||
    persisted.autoScroll !== DEFAULTS.autoScroll ||
    persisted.showStageLines !== DEFAULTS.showStageLines ||
    persisted.freecadAfterBuild !== DEFAULTS.freecadAfterBuild ||
    persisted.defaultAnalysisMaterial !== DEFAULTS.defaultAnalysisMaterial ||
    persisted.defaultSafetyFactor !== DEFAULTS.defaultSafetyFactor ||
    persisted.analysisAutoFeedback !== DEFAULTS.analysisAutoFeedback ||
    persisted.safetyDisclaimerVersion !== null ||
    persisted.safetyDisclaimerAcceptedAt !== null
  );
}

/** Validate the known preference fields from a backend preferences document. */
function parseBackendPreferencesPatch(
  record: Record<string, unknown>,
): Partial<PreferencesState> {
  const patch: Partial<PreferencesState> = {};
  if (hasOwn(record, 'reasoningEffort') && isReasoningEffort(record['reasoningEffort'])) {
    patch.reasoningEffort = record['reasoningEffort'];
  }
  if (hasOwn(record, 'theme') && isTheme(record['theme'])) patch.theme = record['theme'];
  if (hasOwn(record, 'density') && isDensity(record['density'])) {
    patch.density = record['density'];
  }
  if (hasOwn(record, 'motion') && isMotion(record['motion'])) patch.motion = record['motion'];
  if (hasOwn(record, 'sidebarCollapsed') && typeof record['sidebarCollapsed'] === 'boolean') {
    patch.sidebarCollapsed = record['sidebarCollapsed'];
  }
  if (hasOwn(record, 'panelWidth') && typeof record['panelWidth'] === 'number') {
    patch.panelWidth = clampWidth(record['panelWidth']);
  }
  if (hasOwn(record, 'localHistory') && typeof record['localHistory'] === 'boolean') {
    patch.localHistory = record['localHistory'];
  }
  if (hasOwn(record, 'startup') && isStartup(record['startup'])) {
    patch.startup = record['startup'];
  }
  if (hasOwn(record, 'defaultModels')) {
    patch.defaultModels = readDefaultModels(record['defaultModels']);
  }
  if (hasOwn(record, 'providerId')) {
    const value = record['providerId'];
    if (value === null) patch.providerId = null;
    else if (typeof value === 'string' && value.length > 0) patch.providerId = value;
  }
  if (hasOwn(record, 'cadProviderId')) {
    const value = record['cadProviderId'];
    if (value === null) patch.cadProviderId = null;
    else if (typeof value === 'string' && isCadProviderId(value)) patch.cadProviderId = value;
  }
  if (
    hasOwn(record, 'providerMigrationDone') &&
    typeof record['providerMigrationDone'] === 'boolean'
  ) {
    patch.providerMigrationDone = record['providerMigrationDone'];
  }
  if (hasOwn(record, 'freecadAfterBuild')) {
    const value = record['freecadAfterBuild'];
    if (record['afterBuildLiveMigrated'] !== true) {
      patch.freecadAfterBuild = 'live';
    } else if (value === 'files' || value === 'open' || value === 'live') {
      patch.freecadAfterBuild = value;
    }
    patch.afterBuildLiveMigrated = true;
  }
  if (hasOwn(record, 'sendShortcut')) {
    patch.sendShortcut = record['sendShortcut'] === 'mod-enter' ? 'mod-enter' : 'enter';
  }
  if (hasOwn(record, 'chatTextSize')) {
    patch.chatTextSize =
      record['chatTextSize'] === 'small' || record['chatTextSize'] === 'large'
        ? record['chatTextSize']
        : 'default';
  }
  if (hasOwn(record, 'showTimestamps') && typeof record['showTimestamps'] === 'boolean') {
    patch.showTimestamps = record['showTimestamps'];
  }
  if (hasOwn(record, 'chatAnimations') && typeof record['chatAnimations'] === 'boolean') {
    patch.chatAnimations = record['chatAnimations'];
  }
  if (
    hasOwn(record, 'generationAnimations') &&
    typeof record['generationAnimations'] === 'boolean'
  ) {
    patch.generationAnimations = record['generationAnimations'];
  }
  if (hasOwn(record, 'autoScroll') && typeof record['autoScroll'] === 'boolean') {
    patch.autoScroll = record['autoScroll'];
  }
  if (hasOwn(record, 'showStageLines') && typeof record['showStageLines'] === 'boolean') {
    patch.showStageLines = record['showStageLines'];
  }
  if (
    hasOwn(record, 'defaultAnalysisMaterial') &&
    typeof record['defaultAnalysisMaterial'] === 'string' &&
    record['defaultAnalysisMaterial'].trim().length > 0
  ) {
    patch.defaultAnalysisMaterial = record['defaultAnalysisMaterial'].trim();
  }
  if (
    hasOwn(record, 'defaultSafetyFactor') &&
    typeof record['defaultSafetyFactor'] === 'number' &&
    Number.isFinite(record['defaultSafetyFactor']) &&
    record['defaultSafetyFactor'] >= 0.5 &&
    record['defaultSafetyFactor'] <= 20
  ) {
    patch.defaultSafetyFactor = record['defaultSafetyFactor'];
  }
  if (hasOwn(record, 'analysisAutoFeedback') && typeof record['analysisAutoFeedback'] === 'boolean') {
    patch.analysisAutoFeedback = record['analysisAutoFeedback'];
  }
  if (hasOwn(record, 'safetyDisclaimerVersion')) {
    const value = record['safetyDisclaimerVersion'];
    if (value === null || typeof value === 'string') {
      patch.safetyDisclaimerVersion = value;
    }
  }
  if (hasOwn(record, 'safetyDisclaimerAcceptedAt')) {
    const value = record['safetyDisclaimerAcceptedAt'];
    if (value === null || typeof value === 'string') {
      patch.safetyDisclaimerAcceptedAt = value;
    }
  }
  return patch;
}

let preferenceMigrationAttempted = false;

/** The theme, density and motion preferences (SPEC §2.1, §3.7, §8.4). */
export const usePreferences = create<PreferencesState>()((set, get) => ({
  ...initial,
  setReasoningEffort: (reasoningEffort) => { set({ reasoningEffort }); persistCurrent(); },
  setFreecadAfterBuild: (freecadAfterBuild) => { set({ freecadAfterBuild }); persistCurrent(); },
  setDefaultAnalysisMaterial: (defaultAnalysisMaterial) => {
    set({ defaultAnalysisMaterial });
    persistCurrent();
  },
  setDefaultSafetyFactor: (defaultSafetyFactor) => {
    const clamped = Math.min(20, Math.max(0.5, Number(defaultSafetyFactor) || 2.0));
    set({ defaultSafetyFactor: clamped });
    persistCurrent();
  },
  setAnalysisAutoFeedback: (analysisAutoFeedback) => {
    set({ analysisAutoFeedback });
    persistCurrent();
  },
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
  acceptSafetyDisclaimer: () => {
    set({
      safetyDisclaimerVersion: CURRENT_SAFETY_DISCLAIMER_VERSION,
      safetyDisclaimerAcceptedAt: new Date().toISOString(),
    });
    persistCurrent();
  },
  hydrateFromBackend: async () => {
    if (getConnection() === null) return;
    let envelope: { preferences: Record<string, unknown>; updated_at: number | null };
    try {
      envelope = await getBackendPreferences();
    } catch {
      // Older backends answer 404; unit tests may have no route at all.
      return;
    }
    if (Object.keys(envelope.preferences).length === 0) {
      if (!preferenceMigrationAttempted && hasNonDefaultPreferences(get())) {
        preferenceMigrationAttempted = true;
        syncPreferencesToBackend(get());
      }
      return;
    }
    const patch = parseBackendPreferencesPatch(envelope.preferences);
    if (Object.keys(patch).length === 0) return;
    set(patch);
    writePersisted(persistedFromState(get()));
    applyAppearance();
  },
  reset: () => {
    const current = get();
    set({
      ...DEFAULTS,
      providerId: null,
      providerMigrationDone: true,
      localHistory: current.localHistory,
      safetyDisclaimerVersion: current.safetyDisclaimerVersion,
      safetyDisclaimerAcceptedAt: current.safetyDisclaimerAcceptedAt,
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
