import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatResponse, DesignResult, JournalEvent } from './api/types';
import App from './App';
import { newConversationRecord, useConversations } from './state/conversations';
import { useChatTurns } from './state/chatTurns';
import { useDesigns } from './state/designs';
import { useJournal } from './state/journal';
import { usePreferences, CURRENT_SAFETY_DISCLAIMER_VERSION } from './state/preferences';
import { useRouting } from './state/routing';
import { useSession } from './state/session';
import { useToasts } from './components/shared/Toast';

const chatApi = vi.hoisted(() => ({ sendChat: vi.fn() }));
const queryApi = vi.hoisted(() => ({
  refetch: vi.fn(async () => undefined),
  refreshProviders: vi.fn(async () => undefined),
}));

vi.mock('./api/chat', () => ({ sendChat: chatApi.sendChat }));

vi.mock('./state/queries', () => {
  const providers = [
    {
      id: 'local',
      name: 'Local Deterministic Helper',
      kind: 'builtin',
      configured: true,
      notes: 'Template-only local helper.',
      available: null,
      reason: null,
      source: null,
      key_env: null,
      key_url: null,
      options: [],
      default_model: null,
    },
    {
      id: 'openai',
      name: 'OpenAI',
      kind: 'api_key',
      configured: true,
      notes: 'API-key route.',
      available: null,
      reason: null,
      source: 'stored',
      key_env: 'OPENAI_API_KEY',
      key_url: 'https://platform.openai.com/api-keys',
      options: [],
      default_model: 'gpt-5-mini',
    },
    {
      id: 'ollama',
      name: 'Ollama (local)',
      kind: 'local',
      configured: true,
      notes: 'Runs on this machine.',
      available: null,
      reason: null,
      source: null,
      key_env: null,
      key_url: null,
      options: [
        {
          name: 'base_url',
          label: 'Base URL',
          value: 'http://127.0.0.1:11434',
          required: false,
          placeholder: 'http://127.0.0.1:11434',
        },
      ],
      default_model: null,
    },
  ];
  const cad = [
    {
      id: 'freecad',
      name: 'FreeCAD',
      available: true,
      version: '1.1.4',
      reason: null,
      measured_by: 'FreeCAD',
      mode: 'native',
    },
  ];
  const modelCatalog = { provider: 'local', source: 'local', models: [] };
  const query = <T,>(data: T) => ({
    data,
    isLoading: false,
    isFetching: false,
    error: null,
    dataUpdatedAt: 0,
    refetch: queryApi.refetch,
    refreshProviders: queryApi.refreshProviders,
  });
  return {
    useProvidersQuery: () => query(providers),
    useCadProvidersQuery: () => query(cad),
    useAnalysisSolversQuery: () => query([]),
    useSettingsQuery: () => query({ credentials: [], providers, offline: true }),
    useIntegrationsQuery: () => query([]),
    useModelsQuery: () => query(modelCatalog),
  };
});

vi.mock('./state/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./state/session')>();
  return {
    ...actual,
    startSession: vi.fn(async () => undefined),
    startHealthPoller: vi.fn(),
  };
});

vi.mock('./state/journal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./state/journal')>();
  return {
    ...actual,
    startJournalPoller: vi.fn(),
    wakeJournal: vi.fn(),
  };
});

const DESIGN_ID = 'a'.repeat(64);

function makeDesign(overrides: Partial<DesignResult> = {}): DesignResult {
  return {
    design_id: DESIGN_ID,
    label: 'L-bracket',
    provider: 'FreeCAD',
    provider_version: '1.1.4',
    measured_by: 'FreeCAD',
    script: {},
    measured: {
      volume_mm3: 28_440,
      surface_area_mm2: null,
      centroid_mm: [1, 2, 3],
      bounds: { min: [0, 0, 0], max: [10, 20, 30] },
      size_mm: [10, 20, 30],
      valid: true,
      solid_count: 1,
      mass_g: null,
    },
    checks: [
      {
        id: 'volume',
        label: 'Volume',
        expected: 28_440,
        measured: 28_440,
        tolerance: 1,
        unit: 'mm³',
        passed: true,
        status: 'passed',
      },
    ],
    verified: true,
    view: {
      positions: [],
      normals: [],
      indices: [],
      vertex_count: 0,
      triangle_count: 0,
      deflection_mm: 0.1,
      engine: 'opencascade',
      bounds: { min: [0, 0, 0], max: [10, 20, 30] },
      solids: 1,
      warnings: [],
    },
    artifacts: {
      script_sha256: 'b'.repeat(64),
      step_sha256: 'c'.repeat(64),
      native_sha256: null,
      native_kind: null,
    },
    journal_head: 'd'.repeat(64),
    material: null,
    tolerances: [],
    declared_envelope: null,
    cached: false,
    warnings: [],
    component_count: 1,
    fused: true,
    ...overrides,
  };
}

function response(overrides: Partial<ChatResponse> = {}): ChatResponse {
  return {
    text: 'A fillet rounds an edge; a chamfer cuts a flat face.',
    provider: 'local',
    model: null,
    offline: true,
    design: null,
    usage: null,
    ...overrides,
  };
}

function seedConversation() {
  const record = { ...newConversationRecord(), title: 'Existing chat' };
  useConversations.setState({
    items: [record],
    activeId: record.id,
    loaded: true,
    loading: false,
    storageError: null,
  });
  return record;
}

function seedEvent(overrides: Partial<JournalEvent> = {}): JournalEvent {
  return {
    sequence: 1,
    event_type: 'design.compiled',
    aggregate_id: DESIGN_ID,
    payload: { design_id: DESIGN_ID },
    digest: 'e'.repeat(64),
    occurred_at: new Date().toISOString(),
    previous_event_digest: 'f'.repeat(64),
    event_digest: 'e'.repeat(64),
    ...overrides,
  };
}

beforeEach(() => {
  chatApi.sendChat.mockReset();
  useChatTurns.getState().reset();
  useDesigns.getState().clear();
  useRouting.getState().reset();
  usePreferences.setState({
    startup: 'restore',
    localHistory: false,
    safetyDisclaimerVersion: CURRENT_SAFETY_DISCLAIMER_VERSION,
    safetyDisclaimerAcceptedAt: '2026-04-01T00:00:00.000Z',
  });
  useToasts.getState().clear();
  useConversations.setState({
    items: [],
    activeId: null,
    loaded: true,
    loading: false,
    storageError: null,
  });
  useJournal.setState({
    events: [],
    head: 0,
    cursor: 0,
    hasMore: false,
    verification: null,
    verifiedAt: null,
    verifying: false,
    error: null,
    verifyError: null,
    polling: false,
    lastPollAt: null,
  });
  useSession.setState({
    boot: 'ready',
    bootError: null,
    status: 'connected',
    authLost: false,
    connection: { baseUrl: 'http://127.0.0.1:8765', token: 'x'.repeat(24) },
    bridgeAvailable: false,
    health: {
      status: 'ok',
      service: 'dawn-cad-studio',
      version: '0.1.0',
      offline: false,
      step_available: true,
      design_available: true,
      design_turn_budget_seconds: 120,
      integrations: [],
      providers: ['local', 'freecad'],
    },
    healthError: null,
    inFlight: 0,
    inFlightConversationId: null,
  });
  useRouting.getState().setProvider('local');
});

afterEach(() => {
  cleanup();
});

describe('App integration', () => {
  it('sends the composer draft through the real turn orchestration and renders the reply', async () => {
    seedConversation();
    chatApi.sendChat.mockResolvedValue(response());
    const user = userEvent.setup();
    render(<App />);

    const composer = screen.getByPlaceholderText(/Ask Dawn CAD/);
    await user.type(composer, 'Explain fillets vs chamfers');
    await user.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(chatApi.sendChat).toHaveBeenCalledTimes(1));
    expect(chatApi.sendChat.mock.calls[0]?.[0]).toMatchObject({
      provider: 'local',
      prompt: 'Explain fillets vs chamfers',
      allow_remote: false,
    });
    expect(
      await screen.findByText('A fillet rounds an edge; a chamfer cuts a flat face.'),
    ).toBeInTheDocument();
    expect(screen.getByText('You')).toBeInTheDocument();
    const record = useConversations.getState().items[0];
    expect(record?.messages).toHaveLength(2);
    expect(record?.draft).toBe('');
  });

  it('opens the result panel for a real design the turn returned', async () => {
    seedConversation();
    const design = makeDesign();
    chatApi.sendChat.mockResolvedValue(response({ design, text: 'Here is the bracket.' }));
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByPlaceholderText(/Ask Dawn CAD/), 'Design an L-bracket');
    await user.click(screen.getByRole('button', { name: 'Send message' }));

    expect(await screen.findByText('Here is the bracket.')).toBeInTheDocument();
    const panel = await screen.findByRole('complementary', { name: 'Result panel' });
    expect(panel).toBeInTheDocument();
    expect(useDesigns.getState().byId[DESIGN_ID]).toBe(design);
    expect(useConversations.getState().items[0]?.latestDesign?.id).toBe(DESIGN_ID);
    expect(useConversations.getState().items[0]?.panelOpen).toBe(true);
  });

  it('opens an honest unavailable design panel for a journal-only build', async () => {
    seedConversation();
    useJournal.setState({ events: [seedEvent()], head: 1, cursor: 1 });
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Builds' }));
    const row = await screen.findByRole('row', {
      name: /Open details for/i,
    });
    await user.click(row);
    expect(await screen.findByRole('region', { name: /Build details/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open in conversation' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Open panel' }));

    const panel = await screen.findByRole('complementary', { name: 'Result panel' });
    expect(panel).toHaveTextContent('Design not available in this session');
    expect(screen.getByRole('button', { name: 'Open in conversation' })).toBeDisabled();
  });

  it('opens the stored session design from Builds without a conversation link', async () => {
    seedConversation();
    useDesigns.getState().put(makeDesign());
    useJournal.setState({ events: [seedEvent()], head: 1, cursor: 1 });
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Builds' }));
    const row = await screen.findByRole('row', { name: /Open details for/i });
    await user.click(row);
    expect(screen.getByRole('button', { name: 'Open in conversation' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Open panel' }));

    const panel = await screen.findByRole('complementary', { name: 'Result panel' });
    expect(panel).not.toHaveTextContent('Design not available in this session');
    expect(panel).toHaveTextContent('L-bracket');
  });

  it('starts a fresh chat when the start-up preference is new', async () => {
    const record = seedConversation();
    useConversations.getState().addMessage(record.id, { role: 'user', text: 'Earlier work' });
    usePreferences.setState({ startup: 'new', localHistory: false });
    render(<App />);

    await waitFor(() => expect(useConversations.getState().items).toHaveLength(2));
    expect(useConversations.getState().activeId).not.toBe(record.id);
    expect(useConversations.getState().items[0]?.messages).toHaveLength(0);
  });

  it('keeps the stored conversation when the start-up preference is restore', async () => {
    const record = seedConversation();
    useConversations.getState().addMessage(record.id, { role: 'user', text: 'Earlier work' });
    usePreferences.setState({
    startup: 'restore',
    localHistory: false,
    safetyDisclaimerVersion: CURRENT_SAFETY_DISCLAIMER_VERSION,
    safetyDisclaimerAcceptedAt: '2026-04-01T00:00:00.000Z',
  });
    render(<App />);

    await waitFor(() => expect(screen.getByText('Earlier work')).toBeInTheDocument());
    expect(useConversations.getState().items).toHaveLength(1);
    expect(useConversations.getState().activeId).toBe(record.id);
  });

  it('sends a typed remote edit turn with base_design_id, focus and live consent', async () => {
    seedConversation();
    useRouting.getState().setProvider('openai');
    useRouting.getState().setModel('gpt-5');
    useRouting.getState().grantConsent();
    useRouting.getState().setCadProvider('freecad');
    useRouting.getState().beginEdit(DESIGN_ID, 'the upright junction');
    const revised = makeDesign({ design_id: 'e'.repeat(64), label: 'L-bracket revised' });
    chatApi.sendChat.mockResolvedValue(
      response({
        provider: 'openai',
        model: 'gpt-5',
        offline: false,
        design: revised,
        text: 'Revised the upright.',
      }),
    );
    const user = userEvent.setup();
    render(<App />);

    expect(screen.getByText(/Revising/)).toBeInTheDocument();
    expect(screen.getByDisplayValue('the upright junction')).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText(/Ask Dawn CAD/), 'Make the upright 60 mm tall');
    await user.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(chatApi.sendChat).toHaveBeenCalledTimes(1));
    expect(chatApi.sendChat.mock.calls[0]?.[0]).toEqual({
      provider: 'openai',
      model: 'gpt-5',
      prompt: 'Make the upright 60 mm tall',
      allow_remote: true,
      conversation_id: expect.any(String),
      cad_provider: 'freecad',
      base_design_id: DESIGN_ID,
      focus: 'the upright junction',
    });
    expect(await screen.findByText('Revised the upright.')).toBeInTheDocument();
    expect(useRouting.getState().baseDesignId).toBeNull();
    expect(useDesigns.getState().byId['e'.repeat(64)]).toBe(revised);
  });
});

describe('destructive confirmation ownership', () => {
  it('opens exactly one alertdialog for Clear history and clears only after confirming', async () => {
    seedConversation();
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    await user.click(screen.getByRole('button', { name: 'Data & storage' }));
    const clear = await screen.findByRole('button', { name: /Clear history/ });
    await user.click(clear);
    const dialogs = screen.getAllByRole('alertdialog');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]).toHaveAccessibleName('Clear local history?');
    // Settings itself must not add a second confirmation.
    expect(screen.queryByRole('dialog', { name: 'Clear local history?' })).toBeNull();
    expect(useConversations.getState().items).toHaveLength(1);
    await user.click(within(dialogs[0]!).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(useConversations.getState().items).toHaveLength(0));
  });
});

describe('AI providers settings', () => {
  it('lists the configured providers and hides the unconfigured ones', async () => {
    seedConversation();
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    await user.click(screen.getByRole('button', { name: 'AI & Models' }));
    expect(await screen.findByRole('heading', { name: 'Model labs' })).toBeInTheDocument();
    expect(screen.getByText('OpenAI')).toBeInTheDocument();
    expect(screen.queryByText('Show all providers')).toBeNull();
  });

  it('migrates a saved CLI provider once and shows the one-time notice', async () => {
    seedConversation();
    usePreferences.setState({
      providerId: 'codex_cli',
      providerMigrationDone: false,
    });
    render(<App />);
    expect(
      await screen.findByText('CLI providers were removed. Choose an API-key provider.'),
    ).toBeInTheDocument();
    expect(usePreferences.getState().providerId).toBe('openai');
    expect(useRouting.getState().providerId).toBe('openai');
    expect(usePreferences.getState().providerMigrationDone).toBe(true);
  });
});

describe('command palette deep links', () => {
  it('opens the Settings section chosen from the palette', async () => {
    seedConversation();
    const user = userEvent.setup();
    render(<App />);
    await user.keyboard('{Control>}k{/Control}');
    const search = await screen.findByRole('combobox', {
      name: 'Search commands, conversations and settings',
    });
    await user.type(search, 'Data & storage');
    const option = await screen.findByRole('option', { name: /Data & storage/ });
    await user.click(option);
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Data & storage' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});

describe('persistent banners', () => {
  it('raises the honest no-CAD-target banner and the collapsed overflow chip', async () => {
    const record = seedConversation();
    useConversations.getState().setDraft(record.id, 'Size a bracket');
    useJournal.setState({
      verification: { ok: false, event_count: 3, head_digest: null, first_bad_sequence: 3 },
    });
    render(<App />);
    expect(
      await screen.findByText('No CAD tool selected. Design requests will ask you to choose one.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Journal chain broken at event 3. Treat the log as untrusted.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+1 more in Logs' })).toBeInTheDocument();
  });

  it('raises the CAD pipeline banner when the backend reports design unavailable', async () => {
    seedConversation();
    useSession.setState((state) => ({
      health: state.health ? { ...state.health, design_available: false } : state.health,
    }));
    render(<App />);
    expect(
      await screen.findByText(
        'CAD pipeline unavailable — chat still works; builds, drawings and exports do not.',
      ),
    ).toBeInTheDocument();
  });
});

describe('engineering safety gate', () => {
  it('requires the one-time acknowledgement before a CAD build and then resumes the pending turn', async () => {
    seedConversation();
    usePreferences.setState({
      safetyDisclaimerVersion: null,
      safetyDisclaimerAcceptedAt: null,
    });
    useRouting.getState().setProvider('local');
    useRouting.getState().setCadProvider('freecad');
    chatApi.sendChat.mockResolvedValue(response());
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByPlaceholderText(/Ask Dawn CAD/), 'Build an L-bracket');
    await user.click(screen.getByRole('button', { name: 'Send message' }));

    expect(
      await screen.findByRole('dialog', { name: 'Engineering safety notice' }),
    ).toBeInTheDocument();
    expect(chatApi.sendChat).not.toHaveBeenCalled();

    const proceed = screen.getByRole('button', { name: 'Continue to build' });
    expect(proceed).toBeDisabled();
    await user.click(
      screen.getByRole('checkbox', {
        name: /I understand that Dawn CAD outputs require independent engineering verification before fabrication or use\./,
      }),
    );
    expect(proceed).toBeEnabled();
    await user.click(proceed);

    await waitFor(() => expect(chatApi.sendChat).toHaveBeenCalledTimes(1));
    expect(chatApi.sendChat.mock.calls[0]?.[0]).toMatchObject({
      provider: 'local',
      prompt: 'Build an L-bracket',
      cad_provider: 'freecad',
    });
    expect(usePreferences.getState().safetyDisclaimerVersion).toBe(
      CURRENT_SAFETY_DISCLAIMER_VERSION,
    );
    expect(usePreferences.getState().safetyDisclaimerAcceptedAt).toEqual(expect.any(String));
    expect(localStorage.getItem('dawn-cad-studio.preferences.v1')).toContain(
      `"safetyDisclaimerVersion":"${CURRENT_SAFETY_DISCLAIMER_VERSION}"`,
    );
    expect(
      await screen.findByText('A fillet rounds an edge; a chamfer cuts a flat face.'),
    ).toBeInTheDocument();
  });

  it('does not gate plain chat without a CAD provider', async () => {
    seedConversation();
    usePreferences.setState({
      safetyDisclaimerVersion: null,
      safetyDisclaimerAcceptedAt: null,
    });
    chatApi.sendChat.mockResolvedValue(response());
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByPlaceholderText(/Ask Dawn CAD/), 'Explain fillets');
    await user.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(chatApi.sendChat).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: 'Engineering safety notice' })).toBeNull();
    expect(usePreferences.getState().safetyDisclaimerVersion).toBeNull();
  });

  it('does not prompt again once the current disclaimer version is accepted', async () => {
    seedConversation();
    useRouting.getState().setProvider('local');
    useRouting.getState().setCadProvider('freecad');
    chatApi.sendChat.mockResolvedValue(response());
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByPlaceholderText(/Ask Dawn CAD/), 'Build an L-bracket');
    await user.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(chatApi.sendChat).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: 'Engineering safety notice' })).toBeNull();
  });
});
