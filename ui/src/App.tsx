import { ActivityPanel } from './components/activity/ActivityPanel';
import { activeTurn } from './components/activity/activity';
import { useWorkspaces } from './state/workspaces';
import { prepareBase, STALE_DESIGN_DETAIL } from './state/reviseBase';
import { selectionCount, useSelection } from './state/selection';
import { StudioDrawer } from './components/shared/Drawer';
import { ShortcutsSection } from './components/settings/ShortcutsSection';
import {
  Boxes,
  Download,
  FlaskConical,
  Plus,
  Settings2,
  SunMoon,
  Terminal,
} from 'lucide-react';
import { lazy, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';

import { getArtifact, openInFreecad } from './api/design';
import { sendChat } from './api/chat';
import type { ChatStageEvent } from './api/chat';
import { sendWorkspaceChat } from './api/workspace';
import {
  exportDesign as exportDesignBytes,
  exportPrimitive,
  handoff,
} from './api/export';
import { getHealth } from './api/health';
import { importStep } from './api/import';
import { previewPrimitive } from './api/preview';
import { saveProviderKey, saveProviderOptions } from './api/settings';
import { getStorageSnapshot, pruneStorageArtifacts } from './api/state';
import type { StoragePruneResult, StorageSnapshot } from './api/state';
import { formatApiError, isApiError } from './api/errors';
import { pageOrigin } from './api/connection';
import type {
  ChatHistoryMessage,
  ChatRequest,
  DesignResult,
  HandoffRequest,
  ImportResponse,
  PreviewResponse,
  PrimitiveRequest,
  ReferenceStepContext,
} from './api/types';
import { downloadBytes, downloadText, extensionForKind, sanitizeFilename } from './lib/download';
import {
  expectedArtifactDigest,
  expectedExportDigest,
  verifyBytesDigest,
} from './lib/artifact-integrity';
import { formatBytes } from './lib/format';
import { copyText } from './lib/clipboard';
import { conversationArchive } from './lib/conversationExport';
import { prefersReducedMotion } from './lib/motion';
import { isDesignId, shortId } from './lib/ids';
import { isLocalProviderId, providerDisplayName } from './lib/providerNames';
import { providerReadiness } from './lib/providerReadiness';
import { modelCatalogNeedsConsent } from './lib/modelCatalog';
import {
  CURRENT_SAFETY_DISCLAIMER_VERSION,
  PANEL_DEFAULT_WIDTH,
  applyAppearance,
  installSystemThemeListener,
  nextTheme,
  usePreferences,
} from './state/preferences';
import type { ThemePreference } from './state/preferences';
import { useSession, startSession, startHealthPoller } from './state/session';
import { useConversations, transcriptMarkdown } from './state/conversations';
import { useDesigns } from './state/designs';
import { deriveBuildRows, startJournalPoller, useJournal, wakeJournal, runningBuildCount } from './state/journal';
import { useRouting } from './state/routing';
import {
  useCadProvidersQuery,
  useIntegrationsQuery,
  useModelsQuery,
  useProvidersQuery,
  useSettingsQuery,
} from './state/queries';
import {
  buildConversationHistory,
  failureIsRetryable,
  useActiveTurnElapsedMs,
  useChatTurns,
} from './state/chatTurns';
import type { TurnFailureRecord, TurnRequestContext } from './state/chatTurns';
import {
  startBackendLogPoller,
  stopBackendLogPoller,
  useBackendLog,
} from './state/backendLog';
import { useShellShortcuts } from './components/shell/useShellShortcuts';
import { Sidebar } from './components/shell/Sidebar';
import type { ShellRoute } from './components/shell/Sidebar';
import { StatusBar } from './components/shell/StatusBar';
import { Splitter } from './components/shell/Splitter';
import { Banner } from './components/shell/Banner';
import { BootCard } from './components/shell/BootCard';
import { useMediaQuery } from './components/shell/useMediaQuery';
import { panelWidthForWindow, useWindowWidth } from './components/shell/useWindowWidth';
import { useOverlayFocus, useOverlayInert } from './components/shell/useOverlayFocus';
import { ConversationView } from './components/chat/ConversationView';
import { WorkspaceControls } from './components/chat/WorkspaceControls';
import { PromptComposer } from './components/chat/PromptComposer';
import type { PromptComposerProps } from './components/chat/PromptComposer';
import { WelcomeFlow } from './components/chat/WelcomeFlow';
import type { WelcomeDestination } from './components/chat/WelcomeFlow';
import type { ResultTab } from './components/result/ResultPanel';
import { BuildsScreen } from './components/builds/BuildsScreen';
import { buildRowsToCsv } from './components/builds/buildFilters';
import { LogsScreen } from './components/logs/LogsScreen';
import { SettingsDialog } from './components/settings/SettingsDialog';
import type { SettingsSection } from './components/settings/SettingsDialog';
import { CommandPalette } from './components/settings/CommandPalette';
import type { PaletteAction, PaletteDesign } from './components/settings/CommandPalette';
import {
  ExportWorkspace,
  PrimitiveExportSection,
} from './components/exports/ExportWorkspace';
import type { ExportReceipt } from './components/exports/export-types';
import { Confirm } from './components/shared/Confirm';
import { SafetyDisclaimerDialog } from './components/shared/SafetyDisclaimerDialog';
import { LazyBoundary } from './components/shared/LazyBoundary';
import { Skeleton } from './components/shared/Skeleton';
import {
  ToastHost,
  dismissToast,
  pushToast,
  toastError,
  toastInfo,
  toastSuccess,
  toastWarning,
} from './components/shared/Toast';
import { APP_VERSION } from './lib/app';
import type { ArtifactKind, ExportFormat } from './lib/ids';

/**
 * Deferred feature bundles. The playground and the result workspace both pull
 * in Three.js; loading them on demand keeps the chat shell's initial chunk
 * small without making either feature unreachable.
 */
const Playground = lazy(async () => {
  const module = await import('./components/playground/Playground');
  return { default: module.Playground };
});

const ResultWorkspace = lazy(async () => {
  const module = await import('./components/result/ResultWorkspace');
  return { default: module.ResultWorkspace };
});

type ConfirmState =
  | { kind: 'conversation'; conversationId: string }
  | { kind: 'clear-history' }
  | { kind: 'disconnect' }
  | null;

type PendingSafetyAction =
  | { kind: 'turn'; conversationId: string }
  | {
      kind: 'preview';
      primitiveKind: 'box' | 'cylinder' | 'sphere';
      parameters: Record<string, number>;
    }
  | { kind: 'primitive-export'; request: PrimitiveRequest; format: ExportFormat }
  | {
      kind: 'open-handoff';
      primitiveKind: 'box' | 'cylinder' | 'sphere';
      parameters: Record<string, number>;
    };

interface ManualPanel {
  designId: string;
  conversationId: string | null;
}

function focusElement(selector: string): void {
  window.setTimeout(() => {
    const element = document.querySelector<HTMLElement>(selector);
    element?.focus();
  }, 0);
}

function noop(): void {
  /* A null conversation has no actions. */
}

function stageLine(event: ChatStageEvent): string {
  const stage = event.stage.trim();
  const part = event.part?.trim();
  if (part) return stage ? `${stage}: ${part}` : part;
  const note = event.note?.trim();
  if (note) return note;
  return stage;
}

function failureCode(error: unknown): string {
  return isApiError(error) ? error.code : 'error';
}

function failureMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function failureDetails(error: unknown): string[] {
  return isApiError(error) ? error.details : [];
}

/** The routing context for a reference-STEP turn, matching chatTurns.buildContext. */
function buildReferenceTurnContext(): TurnRequestContext | null {
  const routing = useRouting.getState();
  if (routing.providerId === null) return null;
  const allowRemote =
    !isLocalProviderId(routing.providerId) &&
    routing.consentProviderId === routing.providerId;
  if (!isLocalProviderId(routing.providerId) && !allowRemote) return null;
  if (routing.baseDesignId !== null && !isDesignId(routing.baseDesignId)) return null;
  if (routing.baseDesignId !== null && routing.providerId === 'local') return null;
  if (routing.baseDesignId !== null && routing.cadProviderId === null) return null;
  return {
    providerId: routing.providerId,
    modelId: routing.modelId,
    cadProviderId: routing.cadProviderId,
    baseDesignId: routing.baseDesignId,
    focus: routing.focus,
    parts: routing.parts,
    allowRemote,
  };
}

function referenceRequest(
  conversationId: string,
  context: TurnRequestContext,
  prompt: string,
  history: readonly ChatHistoryMessage[],
  referenceStep: ReferenceStepContext,
): ChatRequest {
  const request: ChatRequest = {
    provider: context.providerId,
    prompt,
    allow_remote: context.allowRemote,
    reference_step: referenceStep,
  };
  const reasoning = usePreferences.getState().reasoningEffort;
  if (reasoning !== 'auto') request.reasoning = reasoning;
  if (/^[A-Za-z0-9._:-]{1,128}$/.test(conversationId)) {
    request.conversation_id = conversationId;
  }
  if (context.modelId !== null) request.model = context.modelId;
  if (context.cadProviderId !== null) request.cad_provider = context.cadProviderId;
  if (context.baseDesignId !== null) {
    request.base_design_id = context.baseDesignId;
    if (context.parts.length) request.parts = context.parts;
    if (context.retryParts) request.retry_parts = context.retryParts;
    const focus = context.focus?.trim();
    if (focus) request.focus = focus;
  }
  if (history.length > 0) {
    request.history = history.map((message) => ({ ...message }));
  }
  return request;
}

export default function App() {
  const started = useRef(false);
  const welcomeChecked = useRef(false);
  const startupApplied = useRef(false);
  const providerMigrationChecked = useRef(false);
  const providerRestored = useRef(false);
  /** Whether there were no conversations when the store loaded (first run). */
  const emptyAtLoad = useRef<boolean | null>(null);
  const [route, setRoute] = useState<ShellRoute>('chat');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general');
  /** The provider a “Set up…” action asked the AI-providers screen to open. */
  const [settingsProviderFocus, setSettingsProviderFocus] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportDesignId, setExportDesignId] = useState<string | null>(null);
  const [exportFormat, setExportFormat] = useState<ExportFormat>('step');
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportReceipt, setExportReceipt] = useState<ExportReceipt | null>(null);
  const [downloadingArtifact, setDownloadingArtifact] = useState<ArtifactKind | null>(null);
  const [artifactError, setArtifactError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const [panelTab, setPanelTab] = useState<ResultTab>('3d');
  const [activitySelection, setActivitySelection] = useState<{ turn: string; conversation: string; follow: boolean } | null>(null);
  const [selectedDesign, setSelectedDesign] = useState<Record<string, string>>({});
  const [manualPanel, setManualPanel] = useState<ManualPanel | null>(null);
  const [searchFocusToken, setSearchFocusToken] = useState(0);
  const [narrowSidebarOpen, setNarrowSidebarOpen] = useState(false);
  const [dismissedBanners, setDismissedBanners] = useState<Record<string, true>>({});
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [welcomeStep, setWelcomeStep] = useState(0);
  const [welcomeSkipped, setWelcomeSkipped] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [cadPickerOpenToken, setCadPickerOpenToken] = useState(0);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [imported, setImported] = useState<ImportResponse | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [referenceStep, setReferenceStep] = useState<ReferenceStepContext | null>(null);
  const [attachingStep, setAttachingStep] = useState(false);
  const [referenceStepError, setReferenceStepError] = useState<string | null>(null);
  const referenceTurnController = useRef<AbortController | null>(null);
  const [primitiveHandoff, setPrimitiveHandoff] = useState<{
    kind: 'box' | 'cylinder' | 'sphere';
    parameters: Record<string, number>;
  } | null>(null);
  const [primitiveReceipt, setPrimitiveReceipt] = useState<ExportReceipt | null>(null);
  const [primitiveExporting, setPrimitiveExporting] = useState(false);
  const [primitiveError, setPrimitiveError] = useState<string | null>(null);
  const [dataStorage, setDataStorage] = useState<StorageSnapshot | null>(null);
  const [dataStorageLoading, setDataStorageLoading] = useState(false);
  const [dataStorageError, setDataStorageError] = useState<string | null>(null);
  const [safetyOpen, setSafetyOpen] = useState(false);
  const pendingSafetyAction = useRef<PendingSafetyAction | null>(null);
  const previewController = useRef<AbortController | null>(null);

  const safetyAccepted = (): boolean =>
    usePreferences.getState().safetyDisclaimerVersion === CURRENT_SAFETY_DISCLAIMER_VERSION;

  const requestSafetyAcceptance = (action: PendingSafetyAction): void => {
    pendingSafetyAction.current = action;
    setSafetyOpen(true);
  };

  const narrow = useMediaQuery('(max-width: 1199px)');
  const windowWidth = useWindowWidth();
  const medium = useMediaQuery('(max-width: 1359px)');

  const boot = useSession((state) => state.boot);
  const bootError = useSession((state) => state.bootError);
  const authLost = useSession((state) => state.authLost);
  const connection = useSession((state) => state.connection);
  const bridgeAvailable = useSession((state) => state.bridgeAvailable);
  const status = useSession((state) => state.status);
  const health = useSession((state) => state.health);
  const healthError = useSession((state) => state.healthError);

  const items = useConversations((state) => state.items);
  // Every prompt the user sent, oldest first, repeats collapsed, for the
  // composer's up and down arrows.
  const promptHistory = useMemo(() => {
    const sent = items
      .flatMap((item) => item.messages)
      .filter((message) => message.role === 'user' && message.text.trim())
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((message) => message.text);
    return sent.filter((text, index) => text !== sent[index - 1]).slice(-200);
  }, [items]);
  const activeId = useConversations((state) => state.activeId);
  const conversationsLoaded = useConversations((state) => state.loaded);
  const storageError = useConversations((state) => state.storageError);
  const loadConversations = useConversations((state) => state.load);
  const createConversation = useConversations((state) => state.create);
  const renameConversation = useConversations((state) => state.rename);
  const togglePin = useConversations((state) => state.togglePin);
  const removeConversation = useConversations((state) => state.remove);
  const clearAllConversations = useConversations((state) => state.clearAll);
  const setActiveConversation = useConversations((state) => state.setActive);
  const setDraft = useConversations((state) => state.setDraft);
  const setPanelOpen = useConversations((state) => state.setPanelOpen);
  const syncLocalHistory = useConversations((state) => state.syncLocalHistory);

  const designs = useDesigns((state) => state.byId);
  const designCount = useDesigns((state) => state.sessionDesignCount);
  const forgetConversationDesigns = useDesigns((state) => state.forgetConversation);

  const journalEvents = useJournal((state) => state.events);
  const verification = useJournal((state) => state.verification);
  const verifying = useJournal((state) => state.verifying);
  const verifyError = useJournal((state) => state.verifyError);
  const journalError = useJournal((state) => state.error);
  const journalPolling = useJournal((state) => state.polling);

  const theme = usePreferences((state) => state.theme);
  const density = usePreferences((state) => state.density);
  const motion = usePreferences((state) => state.motion);
  const collapsed = usePreferences((state) => state.sidebarCollapsed);
  const panelWidth = usePreferences((state) => state.panelWidth);
  const localHistory = usePreferences((state) => state.localHistory);
  const startup = usePreferences((state) => state.startup);
  const defaultModels = usePreferences((state) => state.defaultModels);
  const setTheme = usePreferences((state) => state.setTheme);
  const setDensity = usePreferences((state) => state.setDensity);
  const setMotion = usePreferences((state) => state.setMotion);
  const toggleSidebar = usePreferences((state) => state.toggleSidebar);
  const setPanelWidth = usePreferences((state) => state.setPanelWidth);
  const setLocalHistory = usePreferences((state) => state.setLocalHistory);
  const setStartup = usePreferences((state) => state.setStartup);
  const resetPreferences = usePreferences((state) => state.reset);

  const providerId = useRouting((state) => state.providerId);
  const modelId = useRouting((state) => state.modelId);
  const consentProviderId = useRouting((state) => state.consentProviderId);
  const cadProviderId = useRouting((state) => state.cadProviderId);
  const baseDesignId = useRouting((state) => state.baseDesignId);
  const reviseParts = useRouting((state) => state.parts);
  const focus = useRouting((state) => state.focus);
  const setProvider = useRouting((state) => state.setProvider);
  const setModel = useRouting((state) => state.setModel);
  const grantConsent = useRouting((state) => state.grantConsent);
  const revokeConsent = useRouting((state) => state.revokeConsent);
  const setCadProvider = useRouting((state) => state.setCadProvider);
  const setFocus = useRouting((state) => state.setFocus);
  const beginEdit = useRouting((state) => state.beginEdit);
  const clearEdit = useRouting((state) => state.clearEdit);

  const activeTurnConversationId = useChatTurns((state) => state.activeConversationId);
  const turnStopping = useChatTurns((state) => state.stopping);
  const failuresByConversation = useChatTurns((state) => state.failures);
  const turnElapsedMs = useActiveTurnElapsedMs();

  const backendLogAvailable = useBackendLog((state) => state.available);
  const backendLogTail = useBackendLog((state) => state.tail);

  const providersQuery = useProvidersQuery(boot === 'ready');
  const cadQuery = useCadProvidersQuery(boot === 'ready');
  const settingsQuery = useSettingsQuery(settingsOpen || welcomeOpen);
  const integrationsQuery = useIntegrationsQuery(
    settingsOpen || (exportOpen && primitiveHandoff !== null),
  );
  const consentGranted =
    providerId !== null && !isLocalProviderId(providerId) && consentProviderId === providerId;
  const modelsQuery = useModelsQuery(
    providerId,
    consentGranted,
    boot === 'ready' && providerId !== null,
  );

  const providers = providersQuery.data ?? [];
  const cadProviders = cadQuery.data ?? [];
  const cadError = cadQuery.error ? formatApiError(cadQuery.error) : null;
  const settingsError = settingsQuery.error ? formatApiError(settingsQuery.error) : null;
  const modelsError = modelsQuery.error ? formatApiError(modelsQuery.error) : null;
  const selectedProvider =
    providerId === null
      ? null
      : (providers.find((provider) => provider.id === providerId) ?? null);
  const selectedProviderReadiness =
    selectedProvider === null ? null : providerReadiness(selectedProvider);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    applyAppearance();
    installSystemThemeListener();
    void startSession();
  }, []);

  useEffect(() => {
    if (boot !== 'ready') return;
    startHealthPoller();
    startJournalPoller();
    void usePreferences.getState().hydrateFromBackend();
    if (!useConversations.getState().loaded && !useConversations.getState().loading) {
      void loadConversations();
    }
  }, [boot, loadConversations]);

  useEffect(() => {
    if (boot !== 'ready') return;
    wakeJournal();
  }, [boot]);

  // One-time, quiet migration of a saved CLI provider id. The notice is the
  // only visible trace: the replacement itself is chosen from real records.
  useEffect(() => {
    if (boot !== 'ready' || providers.length === 0 || providerMigrationChecked.current) return;
    providerMigrationChecked.current = true;
    const { providerId: migratedId, migrated } =
      usePreferences.getState().migrateLegacyProvider(providers);
    if (!migrated) return;
    if (migratedId !== null) {
      setProvider(migratedId);
      const record = providers.find((provider) => provider.id === migratedId) ?? null;
      const remembered = usePreferences.getState().defaultModels[migratedId];
      setModel(remembered ?? record?.default_model ?? null);
    }
    toastInfo('CLI providers were removed. Choose an API-key provider.');
  }, [boot, providers]);

  // Resume the last provider choice once the registry is available.
  useEffect(() => {
    if (boot !== 'ready' || providers.length === 0 || providerRestored.current) return;
    providerRestored.current = true;
    if (providerId !== null) return;
    const saved = usePreferences.getState().providerId;
    if (saved === null) return;
    const record = providers.find((provider) => provider.id === saved) ?? null;
    if (record === null) return;
    setProvider(saved);
    const remembered = usePreferences.getState().defaultModels[saved];
    setModel(remembered ?? record.default_model ?? null);
  }, [boot, providerId, providers]);

  // Resume the last CAD tool, so a design request builds after a restart.
  const cadRestored = useRef(false);
  useEffect(() => {
    if (boot !== 'ready' || cadRestored.current) return;
    cadRestored.current = true;
    if (useRouting.getState().cadProviderId !== null) return;
    const saved = usePreferences.getState().cadProviderId;
    if (saved !== null) setCadProvider(saved);
  }, [boot]);

  useEffect(() => {
    if (route !== 'logs') {
      stopBackendLogPoller();
      return;
    }
    startBackendLogPoller();
    return () => stopBackendLogPoller();
  }, [route]);

  useEffect(() => {
    if (boot !== 'ready' || !conversationsLoaded || welcomeChecked.current) return;
    welcomeChecked.current = true;
    // The start-up effect may already have opened a fresh chat, so first run
    // is judged by what the store held when it loaded.
    if (emptyAtLoad.current ?? items.length === 0) {
      setWelcomeStep(0);
      setWelcomeOpen(true);
    }
  }, [boot, conversationsLoaded, items.length]);

  useEffect(() => {
    if (!conversationsLoaded || startupApplied.current) return;
    startupApplied.current = true;
    emptyAtLoad.current = items.length === 0;
    // Open on a ready composer: restore the last chat when asked to and it
    // still exists; otherwise reuse an empty chat or start a new one.
    if (startup === 'restore' && items.some((item) => item.id === activeId)) return;
    const current = items.find((item) => item.id === activeId);
    if (current && current.messages.length === 0 && current.draft.length === 0) return;
    createConversation();
  }, [conversationsLoaded, items, activeId, startup, createConversation]);

  const conversation = items.find((item) => item.id === activeId) ?? null;
  const workspace = useWorkspaces((state) => activeId ? state.byId[activeId] : undefined);
  const selectedCount = useSelection(selectionCount);
  const conversationDesignId =
    conversation === null
      ? null
      : (selectedDesign[conversation.id] ?? conversation.latestDesign?.id ?? null);

  useEffect(() => {
    if (!conversation) return;
    const latest = conversation.latestDesign?.id;
    if (!latest) return;
    setSelectedDesign((current) =>
      current[conversation.id] === latest ? current : { ...current, [conversation.id]: latest },
    );
  }, [conversation?.id, conversation?.latestDesign?.id]);

  const manualOwner =
    manualPanel === null
      ? null
      : items.find((item) => item.designIds.includes(manualPanel.designId)) ?? null;
  const panelDesignId = manualPanel?.designId ?? conversationDesignId;
  const panelDesign: DesignResult | null =
    panelDesignId === null ? null : (designs[panelDesignId] ?? null);
  const panelDesignIds =
    manualPanel === null
      ? (conversation?.designIds ?? [])
      : (manualOwner?.designIds ?? [manualPanel.designId]);
  const panelMissingDesignId =
    panelDesign === null && panelDesignId !== null ? panelDesignId : null;
  const panelOpen =
    manualPanel !== null || (route === 'chat' && (conversation?.panelOpen ?? false));
  const showingActivity = !!activitySelection && activitySelection.conversation === conversation?.id && !manualPanel;
  const narrowPanelOpen = narrow && panelOpen;
  const narrowSidebarOverlay = narrow && narrowSidebarOpen;
  useOverlayInert({
    active: narrowPanelOpen || narrowSidebarOverlay,
    overlaySelector: narrowPanelOpen ? '.result-region' : narrowSidebarOverlay ? '.sidebar' : null,
  });
  useOverlayFocus({
    active: narrowPanelOpen,
    selector: '.result-region',
    initialSelector: '[aria-label="Close result panel"]',
    restoreSelector: '[aria-label="Open result panel"]',
  });
  useOverlayFocus({
    active: narrowSidebarOverlay,
    selector: '.sidebar',
    initialSelector: '[aria-label="Collapse sidebar"]',
    restoreSelector: '[aria-label="Expand sidebar"]',
  });
  const effectiveCollapsed = narrow ? !narrowSidebarOpen : collapsed;
  const requestedPanelWidth = medium && panelWidth === PANEL_DEFAULT_WIDTH ? 360 : panelWidth;
  const panelDisplayWidth = narrow ? requestedPanelWidth : panelWidthForWindow(
    requestedPanelWidth, windowWidth, effectiveCollapsed ? 64 : 256,
  );
  const panelMaxWidth = panelWidthForWindow(720, windowWidth, effectiveCollapsed ? 64 : 256);

  useEffect(() => {
    if (!narrow) setNarrowSidebarOpen(false);
  }, [narrow]);
  const runningRows = deriveBuildRows(journalEvents, designs);
  const runningDesignIds = runningRows
    .filter((row) => row.status === 'building')
    .map((row) => row.designId);
  const running = runningBuildCount(journalEvents);

  const conversationSending =
    conversation !== null && activeTurnConversationId === conversation.id;
  const conversationStopping = conversationSending && turnStopping;
  const otherTurnConversation =
    activeTurnConversationId !== null && activeTurnConversationId !== conversation?.id
      ? (items.find((item) => item.id === activeTurnConversationId) ?? null)
      : null;
  const failures = conversation ? (failuresByConversation[conversation.id] ?? []) : [];

  const openSettings = (
    section: SettingsSection = 'general',
    providerFocus: string | null = null,
  ): void => {
    setSettingsProviderFocus(providerFocus);
    setSettingsSection(section);
    setSettingsOpen(true);
  };

  /** Refresh the saved settings rows and the live provider registry together. */
  const refreshSettingsAndProviders = (): void => {
    void providersQuery.refetch();
    void settingsQuery.refetch();
  };

  const refreshStorage = async (): Promise<void> => {
    setDataStorageLoading(true);
    setDataStorageError(null);
    try {
      const snapshot = await getStorageSnapshot();
      setDataStorage(snapshot);
    } catch (error) {
      setDataStorageError(formatApiError(error));
    } finally {
      setDataStorageLoading(false);
    }
  };

  const pruneStorage = async (
    keepLatest: number,
    dryRun: boolean,
  ): Promise<StoragePruneResult | null> => {
    setDataStorageError(null);
    try {
      const result = await pruneStorageArtifacts({
        keep_latest: keepLatest,
        dry_run: dryRun,
      });
      setDataStorage(result.storage);
      if (!dryRun) {
        toastSuccess(
          `Reclaimed ${formatBytes(result.reclaimed_bytes)} from ${result.removed_blobs} binary artifacts`,
        );
      }
      return result;
    } catch (error) {
      setDataStorageError(formatApiError(error));
      return null;
    }
  };

  useEffect(() => {
    if (boot !== 'ready' || !settingsOpen || settingsSection !== 'data') return;
    void refreshStorage();
  }, [boot, settingsOpen, settingsSection]);

  const navigate = (next: ShellRoute): void => {
    setManualPanel(null);
    setRoute(next);
    if (narrow) setNarrowSidebarOpen(false);
  };

  const changeLocalHistory = (enabled: boolean): void => {
    setLocalHistory(enabled);
    if (!enabled) return;
    if (items.length === 0) void loadConversations();
    else void syncLocalHistory(true);
  };

  const expandSidebar = (): void => {
    if (narrow) {
      setNarrowSidebarOpen(true);
    } else if (collapsed) {
      toggleSidebar();
    }
  };

  const newChat = (): void => {
    const current = useConversations.getState();
    const active = current.items.find((item) => item.id === current.activeId);
    setManualPanel(null);
    if (active && active.messages.length === 0 && active.draft.length === 0) {
      setActiveConversation(active.id);
    } else {
      createConversation();
    }
    setRoute('chat');
    focusElement('[data-composer-input]');
  };

  const togglePanel = (): void => {
    if (manualPanel) {
      setManualPanel(null);
      return;
    }
    if (!conversation) return;
    if (!conversation.panelOpen && narrow) setNarrowSidebarOpen(false);
    setPanelOpen(conversation.id, !conversation.panelOpen);
    if (!conversation.panelOpen) setRoute('chat');
  };

  const openDesignPanel = (designId: string, tab: ResultTab = '3d'): void => {
    setNarrowSidebarOpen(false);
    setPanelTab(tab);
    const owner = items.find((item) => item.designIds.includes(designId));
    if (owner) {
      setActiveConversation(owner.id);
      setSelectedDesign((current) => ({ ...current, [owner.id]: designId }));
      setPanelOpen(owner.id, true);
      setManualPanel(null);
      setRoute('chat');
      return;
    }
    // Journal-only build: the store may still hold the result from this
    // session. There is no GET /design/{id}; a missing result stays missing.
    setManualPanel({ designId, conversationId: null });
  };

  const openBuildPanel = (designId: string): void => {
    const owner = items.find((item) => item.designIds.includes(designId));
    if (owner) {
      openDesignPanel(designId, '3d');
      return;
    }
    setPanelTab('3d');
    setManualPanel({ designId, conversationId: null });
  };

  const openBuildConversation = (designId: string): void => {
    const owner = items.find((item) => item.designIds.includes(designId));
    if (!owner) return;
    openDesignPanel(designId, '3d');
  };

  const openExport = (designId: string, format: ExportFormat = 'step'): void => {
    setPrimitiveHandoff(null);
    setPrimitiveReceipt(null);
    setPrimitiveError(null);
    setExportDesignId(designId);
    setExportFormat(format);
    setExportError(null);
    setExportReceipt(null);
    setExportOpen(true);
  };

  const performOpenPrimitiveHandoff = (
    kind: 'box' | 'cylinder' | 'sphere',
    parameters: Record<string, number>,
  ): void => {
    setExportDesignId(null);
    setExportError(null);
    setExportReceipt(null);
    setPrimitiveHandoff({ kind, parameters });
    setPrimitiveReceipt(null);
    setPrimitiveError(null);
    setExportOpen(true);
  };

  const openPrimitiveHandoff = (
    kind: 'box' | 'cylinder' | 'sphere',
    parameters: Record<string, number>,
  ): void => {
    if (!safetyAccepted()) {
      requestSafetyAcceptance({
        kind: 'open-handoff',
        primitiveKind: kind,
        parameters: { ...parameters },
      });
      return;
    }
    performOpenPrimitiveHandoff(kind, parameters);
  };

  const copyValue = async (value: string, message: string): Promise<void> => {
    try {
      await copyText(value);
      toastSuccess(message);
    } catch (error) {
      toastError(`Copy failed: ${formatApiError(error)}`);
    }
  };

  const exportTranscript = (conversationId: string): void => {
    const target = items.find((item) => item.id === conversationId);
    if (!target) return;
    const title = sanitizeFilename(target.title.trim() || 'dawn-cad-studio-transcript', 'transcript');
    downloadText(transcriptMarkdown(target), `${title}.md`, 'text/markdown;charset=utf-8');
    toastSuccess('Saved transcript');
  };

  const downloadArtifact = async (designId: string, kind: ArtifactKind): Promise<void> => {
    if (downloadingArtifact !== null) return;
    setDownloadingArtifact(kind);
    setArtifactError(null);
    try {
      const response = await getArtifact(designId, kind);
      verifyBytesDigest({
        bytes: response.bytes,
        headerDigest: response.digest,
        expectedDigest: expectedArtifactDigest(
          designs[designId] ?? null,
          journalEvents,
          kind,
        ),
        label: `${kind} artifact`,
      });
      const fallback = `dawn-cad-studio-${shortId(designId)}.${extensionForKind(kind)}`;
      const filename = response.filename || fallback;
      downloadBytes(
        response.bytes,
        filename,
        response.contentType ?? 'application/octet-stream',
      );
      toastSuccess(`Saved ${filename} · ${formatBytes(response.bytes.length)}`);
    } catch (error) {
      setArtifactError(formatApiError(error));
      toastError(`Download failed: ${formatApiError(error)}`);
    } finally {
      setDownloadingArtifact(null);
    }
  };

  const runExport = async (format: ExportFormat): Promise<ExportReceipt | void> => {
    if (!exportDesignId) return;
    setExporting(format);
    setExportError(null);
    setExportReceipt(null);
    try {
      const response = await exportDesignBytes(exportDesignId, format);
      verifyBytesDigest({
        bytes: response.bytes,
        headerDigest: response.digest,
        expectedDigest: expectedExportDigest(designs[exportDesignId] ?? null, format),
        label: `${format} export`,
      });
      const fallback = `dawn-cad-studio-${shortId(exportDesignId)}.${format}`;
      const filename = response.filename || fallback;
      downloadBytes(
        response.bytes,
        filename,
        response.contentType ?? 'application/octet-stream',
      );
      const receipt: ExportReceipt = {
        format,
        filename,
        byteLength: response.bytes.length,
        digest: response.digest,
        designId: response.designId ?? exportDesignId,
        artifactKind: response.artifactKind,
        handoff: response.handoff,
      };
      setExportReceipt(receipt);
      toastSuccess(`Saved ${filename} · ${formatBytes(response.bytes.length)}`);
      return receipt;
    } catch (error) {
      setExportError(formatApiError(error));
      return undefined;
    } finally {
      setExporting(null);
    }
  };

  const executePrimitiveExport = async (
    request: PrimitiveRequest,
    format: ExportFormat,
  ): Promise<ExportReceipt | void> => {
    setPrimitiveExporting(true);
    setPrimitiveError(null);
    setPrimitiveReceipt(null);
    try {
      const response = await exportPrimitive(request, format);
      verifyBytesDigest({
        bytes: response.bytes,
        headerDigest: response.digest,
        expectedDigest: null,
        label: `primitive ${format} export`,
      });
      const fallback = `dawn-cad-playground-${request.kind}.${format}`;
      const filename = response.filename || fallback;
      downloadBytes(
        response.bytes,
        filename,
        response.contentType ?? 'application/octet-stream',
      );
      const receipt: ExportReceipt = {
        format,
        filename,
        byteLength: response.bytes.length,
        digest: response.digest,
        designId: response.designId,
        artifactKind: response.artifactKind,
        handoff: response.handoff,
      };
      setPrimitiveReceipt(receipt);
      toastSuccess(`Saved ${filename} · ${formatBytes(response.bytes.length)}`);
      return receipt;
    } catch (error) {
      setPrimitiveError(formatApiError(error));
      return undefined;
    } finally {
      setPrimitiveExporting(false);
    }
  };

  const runPrimitiveExport = async (
    request: PrimitiveRequest,
    format: ExportFormat,
  ): Promise<ExportReceipt | void> => {
    if (!safetyAccepted()) {
      requestSafetyAcceptance({ kind: 'primitive-export', request, format });
      return undefined;
    }
    return executePrimitiveExport(request, format);
  };

  const runPrimitiveHandoff = async (
    request: HandoffRequest,
  ): Promise<ExportReceipt | void> => {
    setPrimitiveExporting(true);
    setPrimitiveError(null);
    setPrimitiveReceipt(null);
    try {
      const response = await handoff(request);
      verifyBytesDigest({
        bytes: response.bytes,
        headerDigest: response.digest,
        expectedDigest: null,
        label: 'primitive hand-off',
      });
      const fallback = `dawn-cad-handoff-${request.integration_id}.${request.format}`;
      const filename = response.filename || fallback;
      downloadBytes(
        response.bytes,
        filename,
        response.contentType ?? 'application/octet-stream',
      );
      const receipt: ExportReceipt = {
        format: request.format,
        filename,
        byteLength: response.bytes.length,
        digest: response.digest,
        designId: response.designId,
        artifactKind: response.artifactKind,
        handoff: response.handoff,
      };
      setPrimitiveReceipt(receipt);
      toastSuccess(`Saved ${filename} · ${formatBytes(response.bytes.length)}`);
      return receipt;
    } catch (error) {
      setPrimitiveError(formatApiError(error));
      return undefined;
    } finally {
      setPrimitiveExporting(false);
    }
  };

  const saveKey = async (provider: string, key: string): Promise<void> => {
    await saveProviderKey(provider, key);
    await Promise.all([settingsQuery.refetch(), providersQuery.refetch()]);
    toastSuccess('Key saved');
  };

  const clearKey = async (provider: string): Promise<void> => {
    await saveProviderKey(provider, null);
    await Promise.all([settingsQuery.refetch(), providersQuery.refetch()]);
    toastSuccess('Key cleared');
  };

  const saveOptions = async (
    provider: string,
    options: Record<string, string | null>,
  ): Promise<void> => {
    await saveProviderOptions(provider, options);
    await Promise.all([settingsQuery.refetch(), providersQuery.refetch()]);
    toastSuccess('Provider options saved');
  };

  const disconnect = (): void => {
    useSession.getState().disconnect();
    setSettingsOpen(false);
    toastInfo('Disconnected', 'The token was cleared from this window.');
  };

  const reconnect = async (): Promise<void> => {
    const before = useSession.getState().status;
    await useSession.getState().reconnect();
    if (useSession.getState().boot === 'ready' && before !== 'connected') {
      toastSuccess('Reconnected');
    }
  };

  const testConnection = async (): Promise<void> => {
    setTestingConnection(true);
    setConnectionError(null);
    try {
      const next = await getHealth();
      useSession.setState({
        health: next,
        status: 'connected',
        healthError: null,
        lastHealthAt: Date.now(),
      });
      toastSuccess('Connection ok');
    } catch (error) {
      setConnectionError(formatApiError(error));
    } finally {
      setTestingConnection(false);
    }
  };

  // The CAD tool is remembered like the model: a restart or a new chat keeps
  // building with it instead of silently falling back to plain chat.
  const changeCadProvider = (id: string | null): void => {
    setCadProvider(id);
    usePreferences.getState().setCadProvider(id);
  };

  const changeProvider = (id: string): void => {
    setProvider(id);
    usePreferences.getState().setProvider(id);
    const record = providers.find((provider) => provider.id === id) ?? null;
    const remembered = usePreferences.getState().defaultModels[id];
    setModel(remembered ?? record?.default_model ?? null);
  };

  const changeModel = (id: string | null): void => {
    setModel(id);
    if (providerId !== null) usePreferences.getState().rememberModel(providerId, id);
  };

  const changeDefaultModel = (provider: string, id: string | null): void => {
    usePreferences.getState().rememberModel(provider, id);
    if (provider === providerId) setModel(id);
  };

  const changeConsent = (granted: boolean): void => {
    if (granted) grantConsent();
    else revokeConsent();
  };

  const switchTheme = (next: ThemePreference): void => {
    const viewTransition = (
      document as Document & {
        startViewTransition?: (callback: () => void) => void;
      }
    ).startViewTransition;
    if (viewTransition && !prefersReducedMotion()) {
      viewTransition.call(document, () => setTheme(next));
      return;
    }
    setTheme(next);
  };

  const reloadModels = (): void => {
    if (providerId === null) return;
    if (!isLocalProviderId(providerId) && !consentGranted) {
      toastInfo(
        'Consent required',
        'Grant this provider consent before loading its remote model catalogue.',
      );
      return;
    }
    void modelsQuery.refetch();
  };

  const attachReferenceStep = async (file: File): Promise<void> => {
    setAttachingStep(true);
    setReferenceStepError(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await importStep({ name: file.name, bytes });
      const min = result.min_mm ?? result.view.bounds.min;
      const max = result.max_mm ?? result.view.bounds.max;
      const computedSize: [number, number, number] = [
        max[0] - min[0],
        max[1] - min[1],
        max[2] - min[2],
      ];
      const size = result.size_mm ?? computedSize;
      setReferenceStep({
        filename: file.name,
        min_mm: [min[0], min[1], min[2]],
        max_mm: [max[0], max[1], max[2]],
        size_mm: [size[0], size[1], size[2]],
        centroid_mm: result.centroid_mm ?? null,
        volume_mm3: result.volume_mm3 ?? null,
        solids: result.solids,
        notes: null,
      });
    } catch (error) {
      setReferenceStepError(formatApiError(error));
    } finally {
      setAttachingStep(false);
    }
  };

  const clearReferenceStep = (): void => {
    setReferenceStep(null);
    setReferenceStepError(null);
  };

  const sendReferenceTurn = async (
    conversationId: string,
    attachedStep: ReferenceStepContext,
  ): Promise<boolean> => {
    if (useChatTurns.getState().activeConversationId !== null) return false;
    const conversationRecord = useConversations
      .getState()
      .items.find((item) => item.id === conversationId);
    if (!conversationRecord) return false;
    const text = conversationRecord.draft.trim();
    if (text.length === 0) return false;
    const context = buildReferenceTurnContext();
    if (!context) return false;
    if (
      !isLocalProviderId(context.providerId) &&
      useRouting.getState().consentProviderId !== context.providerId
    ) {
      return false;
    }
    const history = buildConversationHistory(conversationRecord.messages);
    const userMessage = useConversations.getState().addMessage(conversationId, {
      role: 'user',
      text,
      provider: context.providerId,
      model: context.modelId,
    });
    if (!userMessage) return false;
    useConversations.getState().setProviderModel(
      conversationId,
      context.providerId,
      context.modelId,
    );
    useConversations.getState().setCadProvider(conversationId, context.cadProviderId);
    useConversations.getState().setDraft(conversationId, '');
    const replyToMessageId = userMessage.id;
    const startedAt = Date.now();
    const controller = new AbortController();
    referenceTurnController.current = controller;
    useChatTurns.setState({
      activeConversationId: conversationId,
      activeStartedAt: startedAt,
      stopping: false,
      streamingText: '',
      streamingReasoning: '',
      streamingStages: [],
    });
    useSession.getState().beginTurn(conversationId);
    wakeJournal();
    try {
      const request = referenceRequest(conversationId, context, text, history, attachedStep);
      const workspaceOptions = {
        signal: controller.signal,
        designTurnBudgetSeconds: useSession.getState().health?.design_turn_budget_seconds,
      };
      const chatOptions = {
        ...workspaceOptions,
        onDelta: (chunk: string) => {
          useChatTurns.setState((state) => ({ streamingText: state.streamingText + chunk }));
        },
        onReasoning: (chunk: string) => {
          useChatTurns.setState((state) => ({
            streamingReasoning: state.streamingReasoning + chunk,
          }));
        },
        onStage: (event: ChatStageEvent) => {
          const line = stageLine(event);
          if (!line) return;
          useChatTurns.setState((state) => ({
            streamingStages: [...state.streamingStages, line],
          }));
        },
      };
      const review =
        useSession.getState().health?.workspace_api_version === 1
          ? await sendWorkspaceChat(conversationId, request, workspaceOptions)
          : null;
      const response = review?.chat ?? (await sendChat(request, chatOptions));
      if (review) useWorkspaces.getState().put(review.workspace);
      if (review?.preview) useDesigns.getState().put(review.preview, conversationId);
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      if (response.design) {
        useDesigns.getState().put(response.design, conversationId);
        useConversations.getState().appendDesign(conversationId, response.design);
        const mode = usePreferences.getState().freecadAfterBuild;
        if (
          !response.design.cached &&
          response.design.provider.toLowerCase() === 'freecad' &&
          mode !== 'files'
        ) {
          const designId = response.design.design_id;
          const launch = () => {
            const pending = pushToast({
              title: 'Opening in FreeCAD…',
              tone: 'info',
              durationMs: Infinity,
            });
            void openInFreecad(designId, mode).then(
              () => {
                dismissToast(pending);
                toastSuccess('FreeCAD launched');
              },
              (error: unknown) => {
                dismissToast(pending);
                pushToast({
                  title: 'Could not open FreeCAD',
                  detail: error instanceof Error ? error.message : String(error),
                  tone: 'error',
                  action: { label: 'Retry', onClick: launch },
                });
              },
            );
          };
          launch();
        }
        wakeJournal();
      }
      useConversations.getState().addMessage(conversationId, {
        role: 'assistant',
        text: review?.preview
          ? response.text +
            '\n\nPreview ready. Review the feature plan and approve or reject it in the workspace controls.'
          : response.text,
        provider: response.provider,
        model: response.model,
        usage: response.usage,
        designId: review?.preview?.design_id ?? response.design?.design_id ?? null,
        elapsedMs,
        cancelled: false,
        offline: response.offline,
        ...(response.suggestions ? { suggestions: response.suggestions } : {}),
        ...(response.missing_parts ? { missingParts: response.missing_parts } : {}),
        ...(response.clarification ? { clarification: response.clarification } : {}),
        ...(response.calculations ? { calculations: response.calculations } : {}),
        replyToMessageId,
      });
      const routing = useRouting.getState();
      if (context.baseDesignId !== null && routing.baseDesignId === context.baseDesignId) {
        routing.clearEdit();
      }
      return true;
    } catch (error) {
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      if (isApiError(error) && error.kind === 'cancelled') {
        useConversations.getState().addMessage(conversationId, {
          role: 'assistant',
          text: '',
          provider: context.providerId,
          model: context.modelId,
          designId: null,
          elapsedMs,
          cancelled: true,
          replyToMessageId,
        });
        return false;
      }
      const record: TurnFailureRecord = {
        id: `${conversationId}-${startedAt}-${failureCode(error)}`,
        code: failureCode(error),
        message: failureMessage(error),
        details: failureDetails(error),
        retryable: failureIsRetryable(error),
        messageId: userMessage.id,
        providerId: context.providerId,
        prompt: text,
        request: context,
        history,
      };
      useChatTurns.setState((state) => {
        const current = state.failures[conversationId] ?? [];
        return {
          failures: {
            ...state.failures,
            [conversationId]: [...current, record],
          },
        };
      });
      return false;
    } finally {
      if (referenceTurnController.current === controller) {
        referenceTurnController.current = null;
      }
      useSession.getState().endTurn();
      useChatTurns.setState({
        activeConversationId: null,
        activeStartedAt: null,
        stopping: false,
        streamingText: '',
        streamingReasoning: '',
        streamingStages: [],
      });
    }
  };

  const dispatchTurn = (conversationId: string): void => {
    if (referenceStep) void sendReferenceTurn(conversationId, referenceStep);
    else void useChatTurns.getState().sendTurn(conversationId);
  };

  const sendTurn = (): void => {
    if (!conversation) return;
    if (useRouting.getState().cadProviderId !== null && !safetyAccepted()) {
      requestSafetyAcceptance({ kind: 'turn', conversationId: conversation.id });
      return;
    }
    dispatchTurn(conversation.id);
  };

  const stopTurn = (): void => {
    if (!conversation) return;
    const stopped = useChatTurns.getState().stopTurn(conversation.id);
    if (referenceTurnController.current) referenceTurnController.current.abort();
    if (stopped) {
      toastInfo(
        'Stopping this window’s wait',
        'The backend may still finish a build that has already started.',
      );
    }
  };

  const retryMessage = (messageId: string): void => {
    if (!conversation) return;
    void useChatTurns.getState().retryMessage(conversation.id, messageId).then((ok) => {
      if (!ok) {
        toastInfo(
          'Retry needs a provider',
          'Choose a provider and model, and grant consent if the provider is remote.',
        );
      }
    });
  };

  const retryFailure = (failureId: string): void => {
    if (!conversation) return;
    void useChatTurns.getState().retryFailure(conversation.id, failureId).then((ok) => {
      if (!ok) {
        toastInfo(
          'This turn cannot be retried yet',
          'Check the provider choice and its consent, then try again.',
        );
      }
    });
  };

  const grantConsentFromFailure = (): void => {
    if (!conversation) return;
    const rows = failuresByConversation[conversation.id] ?? [];
    const row = [...rows]
      .reverse()
      .find(
        (entry) =>
          entry.code.toLowerCase().includes('consent') ||
          entry.message.toLowerCase().includes('consent'),
      );
    if (row?.providerId) setProvider(row.providerId);
    grantConsent();
    const grantedTo = row?.providerId ?? providerId;
    toastSuccess(
      `Consent granted for ${grantedTo ? providerDisplayName(grantedTo) : 'the provider'}`,
    );
  };

  const reviseDesign = (designId: string, part?: string): void => {
    const owner = items.find((item) => item.designIds.includes(designId));
    // Edits start from the conversation's approved model: approve a pending
    // design first, and refuse an older one instead of silently editing the
    // current model.
    // A fresh preview is not always listed in the conversation's designs yet;
    // the active conversation owns the workspace it came from.
    const workspaceOwner = owner ?? conversation;
    if (workspaceOwner) {
      void prepareBase(workspaceOwner.id, designId)
        .then((prepared) => {
          if (prepared === 'stale') {
            toastWarning('This design is no longer the current model', STALE_DESIGN_DETAIL);
            return;
          }
          if (prepared === 'approved') toastInfo('Design approved', 'It is now the model you are revising.');
          startRevise(designId, part, owner?.id ?? null);
        })
        .catch((error: unknown) =>
          toastError('Revise could not start', error instanceof Error ? error.message : undefined),
        );
      return;
    }
    startRevise(designId, part, null);
  };

  const startRevise = (designId: string, part: string | undefined, ownerId: string | null): void => {
    const owner = ownerId === null ? undefined : items.find((item) => item.id === ownerId);
    if (manualPanel !== null) {
      if (!owner) {
        toastInfo(
          'Revise needs a conversation',
          'This design is journal-only in this session.',
        );
        return;
      }
      setActiveConversation(owner.id);
      setManualPanel(null);
      setPanelOpen(owner.id, true);
      setRoute('chat');
    }
    beginEdit(designId);
    if (part) {
      useRouting.getState().setParts([part]);
      const components = designs[designId]?.script.components;
      const index = Array.isArray(components) ? components.findIndex((item: { name?: string }) => item.name === part) : -1;
      if (index >= 0) useSelection.getState().select({ designId, id: `component-${index}`, kind: 'component' });
    }
    focusElement('[data-composer-input]');
  };

  const clearRevise = (): void => {
    clearEdit();
    focusElement('[data-composer-input]');
  };

  const usePrompt = (prompt: string): void => {
    if (!conversation) return;
    setDraft(conversation.id, prompt);
    focusElement('[data-composer-input]');
  };

  const finishWelcome = (destination: WelcomeDestination): void => {
    setWelcomeOpen(false);
    setWelcomeSkipped(false);
    setWelcomeStep(0);
    if (destination === 'playground') navigate('playground');
    else newChat();
  };

  const skipWelcome = (): void => {
    setWelcomeOpen(false);
    setWelcomeStep(0);
    setWelcomeSkipped(true);
    newChat();
  };

  const exportCsv = (): void => {
    const rows = deriveBuildRows(journalEvents, designs);
    // Share the table's exact label/provider derivation: a journal-only row
    // must not export `—` where the visible table shows the design intent.
    downloadText(
      buildRowsToCsv(rows),
      'dawn-cad-studio-builds.csv',
      'text/csv;charset=utf-8',
    );
    toastSuccess(`Saved dawn-cad-studio-builds.csv · ${rows.length} rows`);
  };

  const exportJsonl = (): void => {
    const text = journalEvents.map((event) => JSON.stringify(event)).join('\n');
    downloadText(text, 'dawn-cad-studio-journal.jsonl', 'application/x-ndjson');
    toastSuccess(`Saved dawn-cad-studio-journal.jsonl · ${journalEvents.length} events`);
  };

  const executePreview = async (
    kind: 'box' | 'cylinder' | 'sphere',
    parameters: Record<string, number>,
  ): Promise<void> => {
    previewController.current?.abort();
    const controller = new AbortController();
    previewController.current = controller;
    setPreviewing(true);
    setPreviewError(null);
    try {
      const result = await previewPrimitive({ kind, parameters }, controller.signal);
      setPreview(result);
    } catch (error) {
      setPreviewError(formatApiError(error));
    } finally {
      setPreviewing(false);
    }
  };

  const runPreview = async (
    kind: 'box' | 'cylinder' | 'sphere',
    parameters: Record<string, number>,
  ): Promise<void> => {
    if (!safetyAccepted()) {
      requestSafetyAcceptance({
        kind: 'preview',
        primitiveKind: kind,
        parameters: { ...parameters },
      });
      return;
    }
    await executePreview(kind, parameters);
  };

  const runImport = async (file: File): Promise<void> => {
    setImporting(true);
    setImportError(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await importStep({ name: file.name, bytes });
      setImported(result);
      navigate('playground');
      toastSuccess(
        'STEP imported for inspection',
        `${result.solids} ${result.solids === 1 ? 'solid' : 'solids'} · view-only`,
      );
    } catch (error) {
      setImportError(formatApiError(error));
    } finally {
      setImporting(false);
    }
  };

  const acceptSafetyAndResume = (): void => {
    usePreferences.getState().acceptSafetyDisclaimer();
    setSafetyOpen(false);
    const pending = pendingSafetyAction.current;
    pendingSafetyAction.current = null;
    if (!pending) return;
    switch (pending.kind) {
      case 'turn':
        dispatchTurn(pending.conversationId);
        break;
      case 'preview':
        void executePreview(pending.primitiveKind, pending.parameters);
        break;
      case 'primitive-export':
        void executePrimitiveExport(pending.request, pending.format);
        break;
      case 'open-handoff':
        performOpenPrimitiveHandoff(pending.primitiveKind, pending.parameters);
        break;
      default:
        break;
    }
  };

  const cancelSafety = (): void => {
    pendingSafetyAction.current = null;
    setSafetyOpen(false);
  };

  const confirmTitle =
    confirm?.kind === 'conversation'
      ? `Delete “${
          items.find((item) => item.id === confirm.conversationId)?.title.trim() || 'New chat'
        }”?`
      : confirm?.kind === 'clear-history'
        ? 'Clear local history?'
        : 'Disconnect from the backend?';

  const confirmConversation =
    confirm?.kind === 'conversation'
      ? items.find((item) => item.id === confirm.conversationId) ?? null
      : null;

  const onConfirm = (): void => {
    if (!confirm) return;
    if (confirm.kind === 'conversation') {
      removeConversation(confirm.conversationId);
      forgetConversationDesigns(confirm.conversationId);
      useChatTurns.getState().clearFailures(confirm.conversationId);
      toastSuccess('Conversation deleted');
    } else if (confirm.kind === 'clear-history') {
      void clearAllConversations();
      toastSuccess('Local history cleared');
    } else {
      disconnect();
    }
    setConfirm(null);
  };

  const banners: { key: string; node: ReactNode }[] = [];
  if (boot === 'ready' && status === 'disconnected') {
    banners.push({
      key: 'backend-unreachable',
      node: (
        <Banner
          tone="error"
          message={`Backend unreachable — ${healthError ?? 'the health poll did not answer'}. Chat is unavailable.`}
          actionLabel="Reconnect"
          onAction={() => void reconnect()}
          secondaryActionLabel="Open settings"
          onSecondaryAction={() => openSettings('connection')}
        />
      ),
    });
  }
  // Setup reminders: at most one at a time, and only while a provider is
  // really missing. Choosing one (in the composer or Settings) clears it.
  const showSetupBanner =
    boot === 'ready' && welcomeSkipped && providerId === null && !dismissedBanners['setup'];
  if (
    boot === 'ready' &&
    health?.offline &&
    providerId === null &&
    !showSetupBanner &&
    !dismissedBanners['offline']
  ) {
    banners.push({
      key: 'offline',
      node: (
        <Banner
          tone="info"
          message="No remote provider is configured. The local helper is template-only."
          actionLabel="Set up a provider"
          onAction={() => openSettings('models')}
          dismissible
          onDismiss={() => setDismissedBanners((current) => ({ ...current, offline: true }))}
        />
      ),
    });
  }
  if (
    boot === 'ready' &&
    (health?.geometry_worker?.design_available === false || health?.design_available === false)
  ) {
    banners.push({
      key: 'cad-pipeline',
      node: (
        <Banner
          tone="error"
          message="CAD pipeline unavailable — chat still works; builds, drawings and exports do not."
          actionLabel="Retry"
          onAction={() => {
            void useSession.getState().refreshHealth();
            void cadQuery.refetch();
          }}
          secondaryActionLabel="Open logs"
          onSecondaryAction={() => navigate('logs')}
        />
      ),
    });
  }
  if (boot === 'ready' && verification?.ok === false) {
    banners.push({
      key: 'chain-broken',
      node: (
        <Banner
          tone="error"
          message={`Journal chain broken at event ${verification.first_bad_sequence ?? '—'}. Treat the log as untrusted.`}
          actionLabel="Open logs"
          onAction={() => navigate('logs')}
        />
      ),
    });
  }
  const configuredProvider = providers.find((provider) => provider.id === providerId) ?? null;
  if (
    boot === 'ready' &&
    configuredProvider !== null &&
    selectedProviderReadiness?.blocked === true &&
    configuredProvider.id !== 'local'
  ) {
    const reason = selectedProviderReadiness.reason ?? selectedProviderReadiness.badgeLabel;
    banners.push({
      key: 'provider-not-ready',
      node: (
        <Banner
          tone="warning"
          message={`${configuredProvider.name}: ${reason}${
            selectedProviderReadiness.guidance ? ` ${selectedProviderReadiness.guidance}` : ''
          }`}
          actionLabel="Open provider settings"
          onAction={() => openSettings('models', configuredProvider.id)}
        />
      ),
    });
  }
  if (
    boot === 'ready' &&
    providerId !== null &&
    !isLocalProviderId(providerId) &&
    !consentGranted &&
    conversation !== null &&
    conversation.draft.trim().length > 0
  ) {
    banners.push({
      key: 'consent-required',
      node: (
        <Banner
          tone="warning"
          message={`${configuredProvider?.name ?? providerId} needs your consent before this message and recent conversation context leave this machine.`}
          actionLabel="Review consent"
          onAction={() => focusElement('.chat-consent__input')}
        />
      ),
    });
  }
  if (
    boot === 'ready' &&
    providerId !== null &&
    cadProviderId === null &&
    conversation !== null &&
    (conversation.draft.trim().length > 0 || conversation.messages.length > 0)
  ) {
    banners.push({
      key: 'no-cad-target',
      node: (
        <Banner
          tone="info"
          message="No CAD tool selected. Design requests will ask you to choose one."
          actionLabel="Choose CAD tool"
          onAction={() => setCadPickerOpenToken((token) => token + 1)}
        />
      ),
    });
  }
  if (showSetupBanner) {
    banners.push({
      key: 'setup',
      node: (
        <Banner
          tone="info"
          message="Choose an AI provider to finish setting up Dawn CAD."
          actionLabel="Finish setup"
          onAction={() => {
            setWelcomeStep(0);
            setWelcomeOpen(true);
          }}
          dismissible
          onDismiss={() => setDismissedBanners((current) => ({ ...current, setup: true }))}
        />
      ),
    });
  }
  if (boot === 'ready' && !localHistory && !dismissedBanners['history']) {
    banners.push({
      key: 'history',
      node: (
        <Banner
          tone="warning"
          message="Local history is off. This conversation will disappear when you quit."
          actionLabel="Turn on"
          onAction={() => {
            changeLocalHistory(true);
            toastSuccess('Local history is on');
          }}
          dismissible
          onDismiss={() => setDismissedBanners((current) => ({ ...current, history: true }))}
        />
      ),
    });
  }
  if (boot === 'ready' && health && health.design_available === undefined) {
    banners.push({
      key: 'older-backend',
      node: (
        <Banner
          tone="info"
          message="This backend does not report design availability. Design features may be missing."
        />
      ),
    });
  }
  const visibleBanners = banners.slice(0, 2).map((entry) => (
    <div key={entry.key}>{entry.node}</div>
  ));
  const hiddenBannerCount = Math.max(0, banners.length - 2);
  const bannerNode =
    banners.length === 0 ? undefined : (
      <>
        {visibleBanners}
        {hiddenBannerCount > 0 ? (
          <div className="banner-more">
            <button type="button" className="banner-more__button" onClick={() => navigate('logs')}>
              +{hiddenBannerCount} more in Logs
            </button>
          </div>
        ) : null}
      </>
    );

  let composerDisabledReason: string | null = null;
  if (!conversation) composerDisabledReason = 'Create a conversation before sending.';
  else if (status !== 'connected') {
    composerDisabledReason = 'The backend is not connected.';
  } else if (otherTurnConversation) {
    composerDisabledReason = `A turn is already running in “${
      otherTurnConversation.title.trim() || 'New chat'
    }”. Stop it before sending here.`;
  }

  const composer: PromptComposerProps = {
    history: promptHistory,
    draft: conversation?.draft ?? '',
    onDraftChange: (value) => {
      if (conversation) setDraft(conversation.id, value);
    },
    onSend: sendTurn,
    onStop: stopTurn,
    sending: conversationSending,
    elapsedMs: conversationSending ? turnElapsedMs : null,
    providers,
    providerId,
    onProviderChange: changeProvider,
    models: modelsQuery.data?.models ?? [],
    modelId,
    onModelChange: changeModel,
    modelsLoading: modelsQuery.isLoading,
    modelsError:
      modelCatalogNeedsConsent(providerId) && !consentGranted
        ? 'Consent is required before this provider’s remote model catalog is loaded.'
        : modelsError,
    cadProviders,
    cadProviderId,
    onCadProviderChange: changeCadProvider,
    cadLoading: cadQuery.isLoading,
    cadError,
    consentRequired: providerId !== null && !isLocalProviderId(providerId),
    consentGranted,
    onConsentChange: changeConsent,
    offline: health?.offline ?? false,
    disabledReason: composerDisabledReason,
    revise:
      baseDesignId === null
        ? null
        : {
            designId: baseDesignId,
            label: designs[baseDesignId]?.label ?? `Design ${shortId(baseDesignId)}`,
          },
    reviseParts: baseDesignId === null ? [] : (Array.isArray(designs[baseDesignId]?.script.components) ? (designs[baseDesignId]?.script.components as { name?: string }[]).map((part) => part.name).filter((name): name is string => typeof name === 'string') : []),
    selectedParts: reviseParts,
    onTogglePart: (part: string) => {
      const names = Array.isArray(designs[baseDesignId ?? '']?.script.components) ? (designs[baseDesignId ?? '']?.script.components as { name?: string }[]) : [];
      const index = names.findIndex((item) => item.name === part);
      useRouting.getState().setParts(reviseParts.includes(part) ? reviseParts.filter((name) => name !== part) : [...reviseParts, part]);
      if (baseDesignId && index >= 0) useSelection.getState().select({ designId: baseDesignId, id: `component-${index}`, kind: 'component' });
    },
    reviseFocus: focus ?? '',
    onReviseFocusChange: setFocus,
    onClearRevise: clearRevise,
    onReloadModels: reloadModels,
    onOpenProviderSettings: (provider) => openSettings('models', provider),
    stopping: conversationStopping,
    cadPickerOpenToken,
    referenceStep,
    attachingStep,
    referenceStepError,
    onAttachReferenceStep: (file) => void attachReferenceStep(file),
    onClearReferenceStep: clearReferenceStep,
  };

  const paletteActions: PaletteAction[] = [
    { id: 'new-chat', label: 'New chat', shortcut: 'mod+n', icon: Plus },
    { id: 'builds', label: 'Go to Builds', icon: Boxes },
    { id: 'logs', label: 'Go to Logs', icon: Terminal },
    { id: 'playground', label: 'Go to Playground', icon: FlaskConical },
    { id: 'settings', label: 'Open settings', shortcut: 'mod+,', icon: Settings2 },
    { id: 'theme', label: `Switch theme (${theme})`, icon: SunMoon },
    {
      id: 'export',
      label: 'Export the active design',
      shortcut: 'mod+shift+e',
      icon: Download,
      disabled: panelDesign === null,
    },
  ];

  const paletteDesigns: PaletteDesign[] = items.flatMap((item) =>
    item.designIds.map((designId) => ({
      id: designId,
      label: designs[designId]?.label ?? `Design ${shortId(designId)}`,
      conversationId: item.id,
    })),
  );

  const runPaletteAction = (actionId: string): void => {
    switch (actionId) {
      case 'new-chat':
        newChat();
        break;
      case 'builds':
        navigate('builds');
        break;
      case 'logs':
        navigate('logs');
        break;
      case 'playground':
        navigate('playground');
        break;
      case 'settings':
        openSettings();
        break;
      case 'theme':
        switchTheme(nextTheme(theme));
        break;
      case 'export':
        if (panelDesign) openExport(panelDesign.design_id);
        break;
      default:
        break;
    }
  };

  useShellShortcuts({
    onPalette: () => setPaletteOpen(true),
    onNewChat: newChat,
    onToggleSidebar: () => {
      if (narrow) {
        setNarrowSidebarOpen((open) => {
          if (!open && panelOpen) {
            if (manualPanel) setManualPanel(null);
            else if (conversation) setPanelOpen(conversation.id, false);
          }
          return !open;
        });
      } else {
        toggleSidebar();
      }
    },
    onTogglePanel: togglePanel,
    onSettings: () => openSettings(),
    onSearch: () => {
      expandSidebar();
      setSearchFocusToken((token) => token + 1);
    },
    onComposer: () => {
      if (!conversation) newChat();
      else {
        setRoute('chat');
        focusElement('[data-composer-input]');
      }
    },
    onShortcutHelp: () => setShortcutHelpOpen(true),
    onUndo: () => window.dispatchEvent(new CustomEvent('dawn:workspace-history', { detail: 'undo' })),
    onRedo: () => window.dispatchEvent(new CustomEvent('dawn:workspace-history', { detail: 'redo' })),
    onEscape: () => {
      if (useSelection.getState().selection) { useSelection.getState().select(null); return; }
      if (narrow && panelOpen) {
        if (manualPanel) setManualPanel(null);
        else if (conversation) setPanelOpen(conversation.id, false);
        focusElement('[aria-label="Open result panel"]');
      } else if (narrow && narrowSidebarOpen) {
        setNarrowSidebarOpen(false);
        focusElement('[aria-label="Expand sidebar"]');
      }
    },
    onExport: () => {
      if (panelDesign) openExport(panelDesign.design_id);
    },
    onStop: () => {
      if (useChatTurns.getState().activeConversationId !== null) {
        const stopped = useChatTurns.getState().stopTurn();
        if (referenceTurnController.current) referenceTurnController.current.abort();
        if (stopped) {
          toastInfo(
            'Stopping this window’s wait',
            'The backend may still finish a build that has already started.',
          );
        }
      }
    },
  });

  if (boot !== 'ready') {
    return (
      <BootCard
        phase={boot}
        error={bootError}
        authLost={authLost}
        baseUrl={connection?.baseUrl ?? (bridgeAvailable ? null : pageOrigin())}
        bridgeAvailable={bridgeAvailable}
        onConnect={(baseUrl, token) => useSession.getState().connectWithToken(baseUrl, token)}
        onRetry={() => void useSession.getState().retry()}
        onOpenSetup={() => setSettingsSection('connection')}
        appVersion={APP_VERSION}
      />
    );
  }

  const mainStyle = {
    ['--panel-width']: panelOpen && !narrow ? `${panelDisplayWidth}px` : '0px',
  } as CSSProperties;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to conversation
      </a>
      <div
        className="app-body"
        style={mainStyle}
        data-sidebar={effectiveCollapsed ? 'collapsed' : 'expanded'}
        data-panel={panelOpen ? 'open' : 'closed'}
      >
        <Sidebar
          items={items}
          activeId={activeId}
          collapsed={effectiveCollapsed}
          route={route}
          theme={theme}
          runningDesignIds={runningDesignIds}
          runningConversationId={activeTurnConversationId}
          searchFocusToken={searchFocusToken}
          storageError={storageError}
          onToggleCollapse={() => {
            if (narrow) {
              setNarrowSidebarOpen((open) => {
                if (!open && panelOpen) {
                  if (manualPanel) setManualPanel(null);
                  else if (conversation) setPanelOpen(conversation.id, false);
                }
                return !open;
              });
            } else {
              toggleSidebar();
            }
          }}
          onNewChat={newChat}
          onSelectConversation={(id) => {
            setManualPanel(null);
            setActiveConversation(id);
            setRoute('chat');
            if (narrow) setNarrowSidebarOpen(false);
          }}
          onRename={renameConversation}
          onTogglePin={togglePin}
          onDelete={(id) => setConfirm({ kind: 'conversation', conversationId: id })}
          onExportTranscript={exportTranscript}
          onNavigate={navigate}
          onOpenSettings={openSettings}
          onOpenPalette={() => setPaletteOpen(true)}
          onCycleTheme={() => switchTheme(nextTheme(theme))}
          onOpenDataSettings={() => openSettings('data')}
        />

        <main className="main-column" id="main-content" tabIndex={-1}>
          {route === 'chat' ? (
            conversationsLoaded ? (
              conversation ? (
                <ConversationView
                  conversation={conversation}
                  activeDesign={panelDesign}
                  designs={designs}
                  panelOpen={panelOpen}
                  onTogglePanel={togglePanel}
                  onRename={(title) => renameConversation(conversation.id, title)}
                  onTogglePin={() => togglePin(conversation.id)}
                  onExportTranscript={() => exportTranscript(conversation.id)}
                  onDelete={() => setConfirm({ kind: 'conversation', conversationId: conversation.id })}
                  onCopyDesignId={(designId) => void copyValue(designId, 'Copied design ID')}
                  onNewChat={newChat}
                  onOpenActivity={(turn) => { setManualPanel(null); setActivitySelection({ turn, conversation: conversation.id, follow: conversationSending && turn === activeTurn(journalEvents, conversation.id, useChatTurns.getState().activeStartedAt ?? 0) }); setPanelOpen(conversation.id, true); }}
                  onOpenDesign={(designId) => { setActivitySelection(null); openDesignPanel(designId); }}
                  onOpenExport={(designId) => openExport(designId)}
                  sending={conversationSending}
                  stopping={conversationStopping}
                  elapsedMs={conversationSending ? turnElapsedMs : null}
                  failures={failures}
                  onUsePrompt={usePrompt}
                  onRetryMessage={retryMessage}
                  onRevise={reviseDesign}
                  onOpenSection={(designId) => openDesignPanel(designId, 'section')}
                  onRetryFailure={retryFailure}
                  onGrantConsent={grantConsentFromFailure}
                  onOpenApiKeys={() => openSettings('models')}
                  onReconnect={() => void reconnect()}
                  onCheckBuilds={() => navigate('builds')}
                  composer={<PromptComposer {...composer} />}
                  banner={<>{bannerNode}{health?.workspace_api_version === 1 && status === 'connected' && <WorkspaceControls
                    key={conversation.id} id={conversation.id} sending={conversationSending}
                    onPreview={(id) => openDesignPanel(id)}
                    onCommitted={(id) => {
                      setManualPanel(null);
                      if (id) {
                        setSelectedDesign((current) => ({ ...current, [conversation.id]: id }));
                        setPanelOpen(conversation.id, true);
                      } else setPanelOpen(conversation.id, false);
                    }}
                  />}</>}
                />
              ) : (
                <ConversationView
                  conversation={null}
                  activeDesign={null}
                  panelOpen={false}
                  onTogglePanel={noop}
                  onRename={() => false}
                  onTogglePin={noop}
                  onExportTranscript={noop}
                  onDelete={noop}
                  onCopyDesignId={noop}
                  onNewChat={newChat}
                  onOpenDesign={noop}
                  onOpenExport={noop}
                  banner={bannerNode}
                />
              )
            ) : (
              <div className="screen">
                <div className="screen__body">
                  <Skeleton rows={3} label="Loading conversations" />
                </div>
              </div>
            )
          ) : null}

          {route === 'builds' ? (
            <BuildsScreen
              events={journalEvents}
              designs={designs}
              linkedDesignIds={items.flatMap((item) => item.designIds)}
              loading={journalPolling && journalEvents.length === 0}
              error={null}
              pollError={journalError}
              designAvailable={health ? (health.design_available ?? null) : null}
              onOpenPanel={openBuildPanel}
              onOpenConversation={openBuildConversation}
              onOpenLogs={() => navigate('logs')}
              onRefresh={() => void useJournal.getState().pollNow()}
              onExportCsv={exportCsv}
            />
          ) : null}

          {route === 'logs' ? (
            <LogsScreen
              events={journalEvents}
              verification={verification}
              verifying={verifying}
              verifyError={verifyError}
              pollError={journalError}
              polling={journalPolling}
              designAvailable={health ? (health.design_available ?? null) : null}
              backendLogAvailable={backendLogAvailable}
              backendLogTail={backendLogTail}
              onVerify={() => void useJournal.getState().verifyNow()}
              onRefresh={() => void useJournal.getState().pollNow()}
              onExportJsonl={exportJsonl}
              onClearLoaded={() =>
                toastInfo(
                  'Log rows cleared from this view',
                  'Builds and the backend journal are unchanged.',
                )
              }
            />
          ) : null}

          {route === 'playground' ? (
            <LazyBoundary label="Playground" rows={6}>
              <Playground
                health={health}
                designs={Object.values(designs)}
                onOpenDesign={(id) => { openDesignPanel(id); setRoute('chat'); }}
                cadProviders={cadProviders}
                cadLoading={cadQuery.isLoading}
                cadError={cadError}
                preview={preview}
                previewing={previewing}
                previewError={previewError}
                onPreview={(kind, parameters) => void runPreview(kind, parameters)}
                imported={imported}
                importing={importing}
                importError={importError}
                onImportStep={(file) => void runImport(file)}
                showImportPicker
                stepAvailable={health?.step_available ?? false}
                onClearImport={() => {
                  setImported(null);
                  setImportError(null);
                }}
                onOpenHandoff={openPrimitiveHandoff}
              />
            </LazyBoundary>
          ) : null}
        </main>

        <div
          className="result-region"
          data-activity={showingActivity ? "true" : undefined}
          style={showingActivity ? { width: panelDisplayWidth } : undefined}
          data-open={panelOpen ? 'true' : 'false'}
          aria-hidden={panelOpen ? undefined : true}
        >
          {panelOpen ? (
            <>
              {!showingActivity && !narrow ? <Splitter
                width={panelDisplayWidth}
                min={320}
                max={panelMaxWidth}
                onResize={setPanelWidth}
                onReset={() => setPanelWidth(PANEL_DEFAULT_WIDTH)}
              /> : null}
              <LazyBoundary label="Result panel">
                {showingActivity && activitySelection && conversation ? <ActivityPanel events={journalEvents} designs={designs} turn={activitySelection.follow && conversationSending ? activeTurn(journalEvents, conversation.id, useChatTurns.getState().activeStartedAt ?? 0) ?? activitySelection.turn : activitySelection.turn} onClose={() => { setActivitySelection(null); setPanelOpen(conversation.id, false); }} onResult={() => setActivitySelection(null)} /> : <ResultWorkspace
                  design={panelDesign}
                  workspaceId={manualPanel ? null : conversation?.id ?? null}
                  designs={designs}
                  designIds={panelDesignIds}
                  activeDesignId={panelDesignId}
                  onSelectDesign={(designId) => {
                    if (manualPanel) {
                      setManualPanel({ ...manualPanel, designId });
                    } else if (conversation) {
                      setSelectedDesign((current) => ({
                        ...current,
                        [conversation.id]: designId,
                      }));
                    }
                  }}
                  tab={panelTab}
                  onTabChange={setPanelTab}
                  onClose={() => {
                    if (manualPanel) setManualPanel(null);
                    else if (conversation) setPanelOpen(conversation.id, false);
                  }}
                  onExport={(format) => {
                    if (panelDesignId) openExport(panelDesignId, format);
                  }}
                  onDownloadArtifact={(kind) => {
                    if (panelDesignId) void downloadArtifact(panelDesignId, kind);
                  }}
                  onRevise={reviseDesign}
                  missingDesignId={panelMissingDesignId}
                  stepAvailable={health?.step_available ?? false}
                  onOpenPlayground={() => navigate('playground')}
                  downloadingArtifact={downloadingArtifact}
                  artifactError={artifactError}
                  reviseDisabledReason={
                    providerId === null
                      ? 'Choose a provider before revising.'
                      : providerId === 'local'
                        ? 'The local helper cannot revise a stored design. Choose a remote provider.'
                        : null
                  }
                />}
              </LazyBoundary>
            </>
          ) : null}
        </div>
      </div>

      {narrow && (panelOpen || !effectiveCollapsed) ? (
        <div
          className="panel-scrim"
          onClick={() => {
            if (manualPanel) setManualPanel(null);
            else if (panelOpen && conversation) setPanelOpen(conversation.id, false);
            setNarrowSidebarOpen(false);
          }}
        />
      ) : null}

      <StatusBar
        status={status}
        health={health}
        runningBuildCount={running}
        designCount={designCount}
        appVersion={APP_VERSION}
        onOpenConnection={() => openSettings('connection')}
        onRetry={() => void useSession.getState().retry()}
        engine={cadProviders.find((provider) => provider.id === cadProviderId)?.name ?? cadProviderId}
        workspace={workspace}
        selectionCount={selectedCount}
        turnActive={activeTurnConversationId !== null}
      />

      <StudioDrawer
        open={shortcutHelpOpen}
        onOpenChange={setShortcutHelpOpen}
        title="Keyboard shortcuts"
        description="Global and panel shortcuts for Dawn CAD."
      >
        <ShortcutsSection />
      </StudioDrawer>

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open);
          if (!open) setSettingsProviderFocus(null);
        }}
        section={settingsSection}
        onSectionChange={setSettingsSection}
        health={health}
        connection={connection}
        bridgeAvailable={bridgeAvailable}
        settings={settingsQuery.data ?? null}
        settingsLoading={settingsQuery.isLoading}
        settingsError={settingsError}
        onRefreshSettings={refreshSettingsAndProviders}
        providers={providers}
        onSaveKey={saveKey}
        onClearKey={clearKey}
        onSaveOptions={saveOptions}
        focusProviderId={settingsProviderFocus}
        cadProviders={cadProviders}
        cadLoading={cadQuery.isLoading}
        cadError={cadError}
        onReprobeCad={() => void cadQuery.refetch()}
        integrations={integrationsQuery.data ?? []}
        onDisconnect={() => setConfirm({ kind: 'disconnect' })}
        onReconnect={() => void reconnect()}
        onRunSetup={() => {
          setSettingsOpen(false);
          setWelcomeStep(0);
          setWelcomeOpen(true);
        }}
        onResetPreferences={() => {
          resetPreferences();
          toastSuccess('Preferences reset');
        }}
        onClearHistory={() => setConfirm({ kind: 'clear-history' })}
        onExportHistory={() => {
          const day = new Date().toISOString().slice(0, 10);
          downloadText(
            conversationArchive(items),
            `dawn-cad-conversations-${day}.json`,
            'application/json',
          );
          toastSuccess(`Exported ${items.length} ${items.length === 1 ? 'conversation' : 'conversations'}`);
        }}
        conversationCount={items.length}
        localHistory={localHistory}
        onLocalHistoryChange={changeLocalHistory}
        theme={theme}
        density={density}
        motion={motion}
        onThemeChange={switchTheme}
        onDensityChange={setDensity}
        onMotionChange={setMotion}
        appVersion={APP_VERSION}
        startup={startup}
        onStartupChange={setStartup}
        cadProviderId={cadProviderId}
        onCadProviderChange={changeCadProvider}
        cadProbedAt={
          cadQuery.data !== undefined && cadQuery.dataUpdatedAt > 0
            ? new Date(cadQuery.dataUpdatedAt).toISOString()
            : null
        }
        defaultModels={defaultModels}
        onDefaultModelChange={changeDefaultModel}
        confirmClearHistory={false}
        storage={dataStorage}
        storageLoading={dataStorageLoading}
        storageError={dataStorageError}
        onRefreshStorage={() => void refreshStorage()}
        onPruneStorage={pruneStorage}
        dataFolderPath={dataStorage?.data_dir ?? null}
      />

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        actions={paletteActions}
        onRun={runPaletteAction}
        conversations={items}
        onOpenConversation={(id) => {
          setManualPanel(null);
          setActiveConversation(id);
          setRoute('chat');
        }}
        designs={paletteDesigns}
        onOpenDesign={(designId) => openDesignPanel(designId)}
        onOpenSettings={openSettings}
      />

      <ExportWorkspace
        open={exportOpen}
        onOpenChange={setExportOpen}
        design={exportDesignId ? (designs[exportDesignId] ?? null) : null}
        stepAvailable={health?.step_available ?? false}
        onExport={runExport}
        exporting={exporting}
        error={exportError}
        receipt={exportReceipt}
        initialFormat={exportFormat}
        onDownloadArtifact={(kind) => {
          if (exportDesignId) void downloadArtifact(exportDesignId, kind);
        }}
        downloadingArtifact={downloadingArtifact}
        artifactError={artifactError}
        primitive={
          primitiveHandoff ? (
            <PrimitiveExportSection
              kind={primitiveHandoff.kind}
              parameters={primitiveHandoff.parameters}
              integrations={integrationsQuery.data ?? []}
              integrationsLoading={integrationsQuery.isLoading}
              integrationsError={integrationsQuery.error ? formatApiError(integrationsQuery.error) : null}
              onRetryIntegrations={() => void integrationsQuery.refetch()}
              onExport={runPrimitiveExport}
              onHandoff={runPrimitiveHandoff}
              exporting={primitiveExporting}
              error={primitiveError}
              receipt={primitiveReceipt}
            />
          ) : undefined
        }
      />

      <Confirm
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        title={confirmTitle}
        paragraph={
          confirm?.kind === 'conversation'
            ? `The conversation and its ${confirmConversation?.messages.length ?? 0} ${
                (confirmConversation?.messages.length ?? 0) === 1 ? 'message are' : 'messages are'
              } removed from this machine.`
            : confirm?.kind === 'clear-history'
              ? `${items.length} ${items.length === 1 ? 'conversation' : 'conversations'} and their messages are removed from this machine.`
              : 'The bearer token is cleared from this window and you return to the boot card.'
        }
        consequence={
          confirm?.kind === 'disconnect'
            ? 'The backend process keeps running; its designs, artifacts and journal are kept.'
            : 'Backend designs, artifacts and the journal are kept.'
        }
        confirmLabel={confirm?.kind === 'disconnect' ? 'Disconnect' : 'Delete'}
        tone="danger"
        onConfirm={onConfirm}
      />

      {welcomeOpen ? (
        <WelcomeFlow
          health={health}
          settings={settingsQuery.data ?? null}
          providers={providers}
          selectedProviderId={providerId}
          onChooseProvider={changeProvider}
          onNewChat={newChat}
          onOpenSettings={(section) => {
            setWelcomeOpen(false);
            openSettings((section as SettingsSection | undefined) ?? 'general');
          }}
          connection={
            connection
              ? { baseUrl: connection.baseUrl, mode: bridgeAvailable ? 'bridge' : 'browser' }
              : null
          }
          testingConnection={testingConnection}
          connectionError={connectionError}
          onTestConnection={() => void testConnection()}
          settingsLoading={settingsQuery.isLoading}
          settingsError={settingsError}
          {...(modelsQuery.data ? { models: modelsQuery.data.models } : {})}
          modelId={modelId}
          onModelChange={changeModel}
          modelsLoading={modelsQuery.isLoading}
          modelsError={modelsError}
          onReloadModels={reloadModels}
          onSaveKey={saveKey}
          onClearKey={clearKey}
          consentProviderId={consentProviderId}
          onConsentChange={changeConsent}
          cadProviders={cadProviders}
          cadProviderId={cadProviderId}
          onCadProviderChange={changeCadProvider}
          cadLoading={cadQuery.isLoading}
          cadError={cadError}
          onReprobeCad={() => void cadQuery.refetch()}
          onOpenPlayground={() => finishWelcome('playground')}
          onFinish={finishWelcome}
          onSkip={skipWelcome}
          initialStep={welcomeStep}
        />
      ) : null}

      <SafetyDisclaimerDialog
        open={safetyOpen}
        onAccept={acceptSafetyAndResume}
        onCancel={cancelSafety}
      />

      <ToastHost />
    </div>
  );
}
