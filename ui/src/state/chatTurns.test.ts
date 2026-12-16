import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openInFreecad } from '../api/design';
import { useToasts } from '../components/shared/Toast';
import { sendChat } from '../api/chat';
import { sendWorkspaceChat } from '../api/workspace';
import { ApiError } from '../api/errors';
import type { ChatHistoryMessage, ChatResponse, DesignResult } from '../api/types';
import { newConversationRecord, useConversations } from './conversations';
import type { ChatMessage } from './conversations';
import { useDesigns } from './designs';
import {
  buildConversationHistory,
  completedExchanges,
  trimCompletedExchanges,
  useChatTurns,
} from './chatTurns';
import { usePreferences } from './preferences';
import { useRouting } from './routing';
import { useSession } from './session';
import {
  MAX_HISTORY_MESSAGES,
  MAX_HISTORY_MESSAGE_LENGTH,
  MAX_HISTORY_TOTAL_LENGTH,
} from '../lib/ids';

vi.mock('../api/design', () => ({ openInFreecad: vi.fn() }));
vi.mock('../api/chat', () => ({ sendChat: vi.fn() }));
vi.mock('../api/workspace', () => ({ sendWorkspaceChat: vi.fn() }));
vi.mock('./journal', () => ({ wakeJournal: vi.fn() }));

const sendChatMock = vi.mocked(sendChat);
const DESIGN_ID = 'a'.repeat(64);

it('omits auto reasoning and sends an explicit effort', async () => {
  seedTurn();
  usePreferences.getState().setReasoningEffort('auto');
  sendChatMock.mockResolvedValue(response());
  await useChatTurns.getState().sendTurn(latest()!.id);
  expect(sendChatMock.mock.calls.at(-1)![0]).not.toHaveProperty('reasoning');
  seedTurn();
  usePreferences.getState().setReasoningEffort('medium');
  await useChatTurns.getState().sendTurn(latest()!.id);
  expect(sendChatMock.mock.calls.at(-1)![0]).toHaveProperty('reasoning', 'medium');
  usePreferences.getState().reset();
});

it('keeps a reviewed preview out of committed conversation designs', async () => {
  seedTurn();
  const health = useSession.getState().health!;
  useSession.setState({ health: { ...health, workspace_api_version: 1 } });
  const id = latest()!.id;
  const preview = makeDesign();
  vi.mocked(sendWorkspaceChat).mockResolvedValue({ chat: response(), preview,
    workspace: { id, revision: 0, units: 'mm', model: { design_id: null, features: [] },
      proposal: { id: 'proposal', base_revision: 0, status: 'pending', model: { design_id: DESIGN_ID, features: [] } },
      can_undo: false, can_redo: false } });
  expect(await useChatTurns.getState().sendTurn(id)).toBe(true);
  expect(sendChatMock).not.toHaveBeenCalled();
  expect(latest()!.latestDesign).toBeNull();
  expect(latest()!.designIds).toEqual([]);
  expect(useDesigns.getState().byId[DESIGN_ID]).toEqual(preview);
  expect(latest()!.messages.at(-1)!.designId).toBe(DESIGN_ID);
});

it('opens only newly built FreeCAD designs and offers retry on failure', async () => {
  seedTurn();
  usePreferences.getState().setFreecadAfterBuild('live');
  vi.mocked(openInFreecad).mockRejectedValueOnce(new Error('launch failed')).mockResolvedValue({});
  sendChatMock.mockResolvedValueOnce(response({ design: makeDesign() }));
  await useChatTurns.getState().sendTurn(latest()!.id);
  await vi.waitFor(() => expect(useToasts.getState().toasts.some((toast) => toast.action?.label === 'Retry')).toBe(true));
  expect(openInFreecad).toHaveBeenCalledWith(DESIGN_ID, 'live');
  useToasts.getState().toasts.find((toast) => toast.action)?.action?.onClick();
  await vi.waitFor(() => expect(openInFreecad).toHaveBeenCalledTimes(2));
  vi.mocked(openInFreecad).mockClear();
  seedTurn();
  sendChatMock.mockResolvedValueOnce(response({ design: makeDesign({ cached: true }) }));
  await useChatTurns.getState().sendTurn(latest()!.id);
  expect(openInFreecad).not.toHaveBeenCalled();
  usePreferences.getState().setFreecadAfterBuild('files');
  useToasts.getState().clear();
});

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
    text: 'The bracket is sized for 200 N.',
    provider: 'openai',
    model: 'gpt-5',
    offline: false,
    design: null,
    usage: { input_tokens: 12, output_tokens: 34 },
    ...overrides,
  };
}

function conversation() {
  const record = { ...newConversationRecord(), draft: 'Size an L-bracket for 200 N' };
  useConversations.setState({
    items: [record],
    activeId: record.id,
    loaded: true,
    loading: false,
    storageError: null,
  });
  return record;
}

function seedTurn(): void {
  const record = conversation();
  usePreferences.setState({ localHistory: false });
  useRouting.getState().reset();
  useRouting.getState().setProvider('openai');
  useRouting.getState().setModel('gpt-5');
  useRouting.getState().grantConsent();
  useRouting.getState().setCadProvider('freecad');
  useSession.setState({
    health: {
      status: 'ok',
      service: 'dawn-cad-studio',
      version: '0.1.0',
      offline: false,
      step_available: true,
      design_available: true,
      design_turn_budget_seconds: 120,
      integrations: [],
      providers: ['local', 'openai'],
    },
    status: 'connected',
    boot: 'ready',
    inFlight: 0,
    inFlightConversationId: null,
  });
  expect(record.draft.length).toBeGreaterThan(0);
}

function latest() {
  return useConversations.getState().items[0];
}

let messageSequence = 0;

function message(
  role: ChatMessage['role'],
  text: string,
  overrides: Partial<ChatMessage> = {},
): ChatMessage {
  messageSequence += 1;
  return {
    id: `message-${messageSequence}`,
    role,
    text,
    createdAt: '2026-11-03T12:00:00Z',
    provider: 'openai',
    model: 'gpt-5',
    usage: null,
    designId: null,
    elapsedMs: 10,
    cancelled: false,
    ...overrides,
  };
}

function setConversationMessages(messages: ChatMessage[]): string {
  const record = { ...newConversationRecord(), title: 'Shared chat', messages };
  useConversations.setState({
    items: [record],
    activeId: record.id,
    loaded: true,
    loading: false,
    storageError: null,
  });
  return record.id;
}

beforeEach(() => {
  vi.clearAllMocks();
  useChatTurns.getState().reset();
  useDesigns.getState().clear();
  useRouting.getState().reset();
  useConversations.setState({
    items: [],
    activeId: null,
    loaded: false,
    loading: false,
    storageError: null,
  });
  useSession.setState({ inFlight: 0, inFlightConversationId: null });
});

describe('chat turn orchestration', () => {
  it('sends the exact provider, model, consent, CAD target and prompt', async () => {
    seedTurn();
    sendChatMock.mockResolvedValue(response());

    const ok = await useChatTurns.getState().sendTurn(useConversations.getState().items[0]!.id);

    expect(ok).toBe(true);
    expect(sendChatMock).toHaveBeenCalledTimes(1);
    expect(sendChatMock.mock.calls[0]?.[0]).toEqual({
      provider: 'openai',
      model: 'gpt-5',
      prompt: 'Size an L-bracket for 200 N',
      allow_remote: true,
      conversation_id: expect.any(String),
      cad_provider: 'freecad',
    });
    expect(sendChatMock.mock.calls[0]?.[1]).toMatchObject({
      designTurnBudgetSeconds: 120,
    });

    const record = latest();
    expect(record?.draft).toBe('');
    expect(record?.messages).toHaveLength(2);
    expect(record?.messages[0]).toMatchObject({
      role: 'user',
      text: 'Size an L-bracket for 200 N',
      provider: 'openai',
      model: 'gpt-5',
    });
    expect(record?.messages[1]).toMatchObject({
      role: 'assistant',
      text: 'The bracket is sized for 200 N.',
      provider: 'openai',
      model: 'gpt-5',
      usage: { input_tokens: 12, output_tokens: 34 },
      offline: false,
      cancelled: false,
      designId: null,
    });
    expect(record?.messages[1]?.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(useChatTurns.getState().activeConversationId).toBeNull();
  });

  it('stores the real design, its lineage and opens the first panel', async () => {
    seedTurn();
    const design = makeDesign();
    sendChatMock.mockResolvedValue(response({ design }));

    await useChatTurns.getState().sendTurn(useConversations.getState().items[0]!.id);

    expect(useDesigns.getState().byId[DESIGN_ID]).toBe(design);
    const record = latest();
    expect(record?.designIds).toEqual([DESIGN_ID]);
    expect(record?.latestDesign).toMatchObject({ id: DESIGN_ID, label: 'L-bracket', verified: true });
    expect(record?.panelOpen).toBe(true);
    expect(record?.messages[1]?.designId).toBe(DESIGN_ID);
  });

  it('stores the backend offline flag and the whole reply', async () => {
    seedTurn();
    useRouting.getState().setProvider('local');
    sendChatMock.mockResolvedValue(
      response({ provider: 'local', model: null, offline: true, text: 'A template reply.' }),
    );

    await useChatTurns.getState().sendTurn(useConversations.getState().items[0]!.id);

    expect(sendChatMock.mock.calls[0]?.[0]).toEqual({
      provider: 'local',
      prompt: 'Size an L-bracket for 200 N',
      allow_remote: false,
      conversation_id: expect.any(String),
      cad_provider: 'freecad',
    });
    const assistant = latest()?.messages[1];
    expect(assistant).toMatchObject({ text: 'A template reply.', provider: 'local', offline: true });
  });

  it('sends a typed edit turn with base_design_id and focus, then clears edit mode', async () => {
    seedTurn();
    useRouting.getState().beginEdit(DESIGN_ID, '  the upright junction  ');
    useRouting.getState().setParts(['base', 'nut']);
    sendChatMock.mockResolvedValue(response({ design: makeDesign({ design_id: 'e'.repeat(64) }) }));

    await useChatTurns.getState().sendTurn(useConversations.getState().items[0]!.id);

    expect(sendChatMock.mock.calls[0]?.[0]).toMatchObject({
      base_design_id: DESIGN_ID,
      focus: 'the upright junction',
      parts: ['base', 'nut'],
      cad_provider: 'freecad',
    });
    expect(useRouting.getState().baseDesignId).toBeNull();
    expect(useRouting.getState().focus).toBeNull();
  });

  it('refuses a remote send without live consent and creates no message', async () => {
    seedTurn();
    useRouting.getState().revokeConsent();

    const ok = await useChatTurns.getState().sendTurn(useConversations.getState().items[0]!.id);

    expect(ok).toBe(false);
    expect(sendChatMock).not.toHaveBeenCalled();
    expect(latest()?.messages).toHaveLength(0);
  });

  it('keeps one turn in flight at a time', async () => {
    seedTurn();
    let release!: (value: ChatResponse) => void;
    sendChatMock.mockImplementation(
      () =>
        new Promise<ChatResponse>((resolve) => {
          release = resolve;
        }),
    );
    const id = useConversations.getState().items[0]!.id;
    const first = useChatTurns.getState().sendTurn(id);
    await Promise.resolve();
    const second = await useChatTurns.getState().sendTurn(id);
    expect(second).toBe(false);
    expect(sendChatMock).toHaveBeenCalledTimes(1);
    expect(useChatTurns.getState().activeConversationId).toBe(id);
    release(response());
    await expect(first).resolves.toBe(true);
  });

  it('Stop aborts only the wait and marks the turn cancelled without inventing a reply', async () => {
    seedTurn();
    sendChatMock.mockImplementation(
      (_request, options) =>
        new Promise<ChatResponse>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            reject(new ApiError({ kind: 'cancelled', message: 'the request was cancelled' }));
          });
        }),
    );
    const id = useConversations.getState().items[0]!.id;
    const pending = useChatTurns.getState().sendTurn(id);
    await Promise.resolve();

    expect(useChatTurns.getState().stopTurn(id)).toBe(true);
    expect(useChatTurns.getState().stopping).toBe(true);
    await expect(pending).resolves.toBe(false);

    const record = latest();
    expect(record?.messages).toHaveLength(2);
    expect(record?.messages[1]).toMatchObject({
      role: 'assistant',
      text: '',
      cancelled: true,
    });
    expect(useChatTurns.getState().failures[id] ?? []).toHaveLength(0);
    expect(useChatTurns.getState().activeConversationId).toBeNull();

    sendChatMock.mockReset();
    sendChatMock.mockResolvedValue(response({ text: 'After the stop.' }));
    await expect(
      useChatTurns.getState().sendTurn(id, 'Continue after the stop'),
    ).resolves.toBe(true);
    expect(sendChatMock.mock.calls[0]?.[0]?.history).toBeUndefined();
  });

  it('turns a failure into a typed row, never a reply, and retries only on request', async () => {
    seedTurn();
    const failure = new ApiError({
      kind: 'network',
      code: 'network',
      message: 'connection refused',
      path: '/api/studio/chat',
    });
    sendChatMock.mockRejectedValueOnce(failure).mockResolvedValueOnce(response({ text: 'Recovered.' }));
    const id = useConversations.getState().items[0]!.id;

    await expect(useChatTurns.getState().sendTurn(id)).resolves.toBe(false);
    expect(latest()?.messages).toHaveLength(1);
    const rows = useChatTurns.getState().failures[id] ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      code: 'network',
      message: 'connection refused',
      retryable: true,
      providerId: 'openai',
      prompt: 'Size an L-bracket for 200 N',
    });
    expect(rows[0]?.messageId).toBe(latest()?.messages[0]?.id);
    expect(sendChatMock).toHaveBeenCalledTimes(1);

    await expect(
      useChatTurns.getState().retryFailure(id, rows[0]!.id),
    ).resolves.toBe(true);
    expect(sendChatMock).toHaveBeenCalledTimes(2);
    expect(sendChatMock.mock.calls[1]?.[0]).toMatchObject({
      prompt: 'Size an L-bracket for 200 N',
    });
    expect(sendChatMock.mock.calls[1]?.[0]?.history).toBeUndefined();
    expect(useChatTurns.getState().failures[id] ?? []).toHaveLength(0);
    expect(latest()?.messages).toHaveLength(2);
    expect(latest()?.messages.at(-1)).toMatchObject({
      role: 'assistant',
      text: 'Recovered.',
    });
  });

  it('does not retry if the consent was revoked after the failure', async () => {
    seedTurn();
    sendChatMock.mockRejectedValue(
      new ApiError({ kind: 'timeout', code: 'timeout', message: 'timed out' }),
    );
    const id = useConversations.getState().items[0]!.id;
    await useChatTurns.getState().sendTurn(id);
    const row = useChatTurns.getState().failures[id]?.[0];
    expect(row).toBeDefined();

    useRouting.getState().revokeConsent();
    await expect(
      useChatTurns.getState().retryFailure(id, row!.id),
    ).resolves.toBe(false);
    expect(sendChatMock).toHaveBeenCalledTimes(1);
  });
});

describe('conversation history assembly', () => {
  beforeEach(() => {
    usePreferences.setState({ localHistory: false });
  });

  it('sends no history on a conversation without a completed exchange', async () => {
    const id = setConversationMessages([
      message('user', 'A failed turn', { id: 'failed-user' }),
      message('assistant', '', { id: 'cancelled', cancelled: true }),
    ]);
    useRouting.getState().setProvider('local');
    sendChatMock.mockResolvedValue(
      response({ provider: 'local', model: null, offline: true, text: 'A template reply.' }),
    );

    await useChatTurns.getState().sendTurn(id, 'Fresh question');

    expect(sendChatMock.mock.calls[0]?.[0]).toEqual({
      provider: 'local',
      prompt: 'Fresh question',
      allow_remote: false,
      conversation_id: expect.any(String),
    });
  });

  it('continues context across OpenAI → Anthropic → OpenAI and includes both prior outputs', async () => {
    const id = setConversationMessages([]);
    useRouting.getState().setProvider('openai');
    useRouting.getState().setModel('gpt-5');
    useRouting.getState().grantConsent();
    sendChatMock.mockResolvedValue(
      response({ provider: 'openai', model: 'gpt-5', text: 'OpenAI says 60 mm.' }),
    );
    await expect(useChatTurns.getState().sendTurn(id, 'Size the plate.')).resolves.toBe(true);

    useRouting.getState().setProvider('anthropic');
    expect(useRouting.getState().consentProviderId).toBeNull();
    useRouting.getState().setModel('sonnet');
    useRouting.getState().grantConsent();
    sendChatMock.mockResolvedValue(
      response({ provider: 'anthropic', model: 'sonnet', text: 'Anthropic agrees: 60 mm.' }),
    );
    await expect(useChatTurns.getState().sendTurn(id, 'Keep that height.')).resolves.toBe(true);

    useRouting.getState().setProvider('openai');
    useRouting.getState().setModel('gpt-5');
    useRouting.getState().grantConsent();
    sendChatMock.mockResolvedValue(
      response({ provider: 'openai', model: 'gpt-5', text: 'Confirmed.' }),
    );
    await expect(useChatTurns.getState().sendTurn(id, 'Confirm both answers.')).resolves.toBe(true);

    expect(sendChatMock.mock.calls[1]?.[0]).toMatchObject({
      provider: 'anthropic',
      prompt: 'Keep that height.',
      history: [
        { role: 'user', content: 'Size the plate.' },
        { role: 'assistant', content: 'OpenAI says 60 mm.' },
      ],
    });
    expect(sendChatMock.mock.calls[2]?.[0]).toMatchObject({
      provider: 'openai',
      prompt: 'Confirm both answers.',
      history: [
        { role: 'user', content: 'Size the plate.' },
        { role: 'assistant', content: 'OpenAI says 60 mm.' },
        { role: 'user', content: 'Keep that height.' },
        { role: 'assistant', content: 'Anthropic agrees: 60 mm.' },
      ],
    });
  });

  it('never includes another conversation, the current prompt, or unpaired turns', async () => {
    const active = newConversationRecord();
    const other = newConversationRecord();
    active.messages = [
      message('user', 'Kept question'),
      message('assistant', 'Kept answer'),
      message('user', 'Failed question'),
    ];
    other.messages = [
      message('user', 'Other conversation secret'),
      message('assistant', 'Other conversation answer'),
    ];
    useConversations.setState({
      items: [active, other],
      activeId: active.id,
      loaded: true,
      loading: false,
      storageError: null,
    });
    useRouting.getState().setProvider('openai');
    useRouting.getState().grantConsent();
    sendChatMock.mockResolvedValue(
      response({ provider: 'openai', model: 'gpt-5', text: 'Next answer' }),
    );

    await useChatTurns.getState().sendTurn(active.id, 'New question');

    const sent = sendChatMock.mock.calls[0]?.[0];
    expect(sent?.prompt).toBe('New question');
    expect(sent?.history).toEqual([
      { role: 'user', content: 'Kept question' },
      { role: 'assistant', content: 'Kept answer' },
    ]);
    expect(JSON.stringify(sent)).not.toContain('Other conversation');
  });

  it('excludes cancelled and failed turns and keeps whole exchanges only', () => {
    const messages = [
      message('user', 'First question'),
      message('assistant', 'First answer'),
      message('user', 'Stopped question'),
      message('assistant', '', { cancelled: true }),
      message('user', 'Failed question'),
      message('user', 'Second question'),
      message('assistant', 'Second answer'),
    ];
    expect(completedExchanges(messages)).toEqual([
      { user: 'First question', assistant: 'First answer' },
      { user: 'Second question', assistant: 'Second answer' },
    ]);
    expect(buildConversationHistory(messages)).toEqual([
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'First answer' },
      { role: 'user', content: 'Second question' },
      { role: 'assistant', content: 'Second answer' },
    ]);

    const retried = [
      message('user', 'Stopped then retried'),
      message('assistant', '', { cancelled: true }),
      message('assistant', 'The successful retry'),
    ];
    expect(completedExchanges(retried)).toEqual([
      { user: 'Stopped then retried', assistant: 'The successful retry' },
    ]);

    const replaced = [
      message('user', 'Retried answer'),
      message('assistant', 'First answer'),
      message('assistant', 'Replacement answer'),
    ];
    expect(completedExchanges(replaced)).toEqual([
      { user: 'Retried answer', assistant: 'Replacement answer' },
    ]);
  });

  it('trims to a bounded suffix of whole exchanges under both limits', () => {
    const pair = { user: 'u'.repeat(100), assistant: 'a'.repeat(100) };
    const many = trimCompletedExchanges(Array.from({ length: 20 }, () => pair));
    expect(many).toHaveLength(MAX_HISTORY_MESSAGES);
    expect(many[0]).toEqual({ role: 'user', content: pair.user });
    expect(many.at(-1)).toEqual({ role: 'assistant', content: pair.assistant });

    const largePair = { user: 'u'.repeat(12_000), assistant: 'a'.repeat(12_000) };
    const byTotal = trimCompletedExchanges(Array.from({ length: 12 }, () => largePair));
    const total = byTotal.reduce((sum, item) => sum + Array.from(item.content).length, 0);
    expect(total).toBeLessThanOrEqual(MAX_HISTORY_TOTAL_LENGTH);
    expect(byTotal.length).toBe(10);
    expect(byTotal[0]?.role).toBe('user');
    expect(byTotal.at(-1)?.role).toBe('assistant');

    const oversized = trimCompletedExchanges([
      pair,
      { user: 'u'.repeat(MAX_HISTORY_MESSAGE_LENGTH + 1), assistant: pair.assistant },
    ]);
    expect(oversized).toEqual([]);
  });

  it('keeps history available in memory-only mode when local history is off', async () => {
    expect(usePreferences.getState().localHistory).toBe(false);
    const id = setConversationMessages([
      message('user', 'Memory question'),
      message('assistant', 'Memory answer'),
    ]);
    useRouting.getState().setProvider('openai');
    useRouting.getState().grantConsent();
    sendChatMock.mockResolvedValue(
      response({ provider: 'openai', model: 'gpt-5', text: 'Memory follow-up' }),
    );

    await useChatTurns.getState().sendTurn(id, 'Follow up');

    expect(sendChatMock.mock.calls[0]?.[0]?.history).toEqual([
      { role: 'user', content: 'Memory question' },
      { role: 'assistant', content: 'Memory answer' },
    ]);
  });

  it('stores the failed request history and reuses it without duplicating the user row', async () => {
    const id = setConversationMessages([
      message('user', 'Prior question'),
      message('assistant', 'Prior answer'),
    ]);
    useRouting.getState().setProvider('openai');
    useRouting.getState().grantConsent();
    sendChatMock.mockRejectedValueOnce(
      new ApiError({ kind: 'network', code: 'network', message: 'offline' }),
    );
    await useChatTurns.getState().sendTurn(id, 'This attempt failed');

    const row = useChatTurns.getState().failures[id]?.[0];
    const expectedHistory: ChatHistoryMessage[] = [
      { role: 'user', content: 'Prior question' },
      { role: 'assistant', content: 'Prior answer' },
    ];
    expect(row?.history).toEqual(expectedHistory);
    expect(row?.prompt).toBe('This attempt failed');

    // A later conversation change must not silently rewrite the retry context.
    useConversations.getState().addMessage(id, {
      role: 'user',
      text: 'Unrelated later message',
      provider: 'openai',
      model: 'gpt-5',
    });
    sendChatMock.mockResolvedValueOnce(
      response({ provider: 'openai', model: 'gpt-5', text: 'Recovered.' }),
    );
    await expect(
      useChatTurns.getState().retryFailure(id, row!.id),
    ).resolves.toBe(true);

    expect(sendChatMock.mock.calls[1]?.[0]?.history).toEqual(expectedHistory);
    const record = latest();
    expect(record?.messages.filter((entry) => entry.text === 'This attempt failed')).toHaveLength(1);
    expect(record?.messages.at(-1)?.text).toBe('Recovered.');
    expect(buildConversationHistory(record!.messages)).toEqual([
      ...expectedHistory,
      { role: 'user', content: 'This attempt failed' },
      { role: 'assistant', content: 'Recovered.' },
    ]);
  });

  it('resends an existing reply without appending a duplicate user turn', async () => {
    const id = setConversationMessages([
      message('user', 'Original question', { id: 'user-original' }),
      message('assistant', 'Original answer', { id: 'assistant-original' }),
    ]);
    useRouting.getState().setProvider('anthropic');
    useRouting.getState().grantConsent();
    sendChatMock.mockResolvedValue(
      response({ provider: 'anthropic', model: 'sonnet', text: 'A second answer.' }),
    );

    await expect(
      useChatTurns.getState().retryMessage(id, 'assistant-original'),
    ).resolves.toBe(true);

    expect(sendChatMock.mock.calls[0]?.[0]).toMatchObject({
      prompt: 'Original question',
    });
    expect(sendChatMock.mock.calls[0]?.[0]?.history).toBeUndefined();
    const record = latest();
    expect(record?.messages.filter((entry) => entry.role === 'user')).toHaveLength(1);
    expect(record?.messages.at(-1)).toMatchObject({
      role: 'assistant',
      text: 'A second answer.',
    });
  });

  it('keeps saved reply links across a stored-record round trip and reads legacy rows', () => {
    const legacy = [
      message('user', 'Saved first question', { id: 'saved-user-1' }),
      message('assistant', 'Saved first answer', { id: 'saved-answer-1' }),
      message('user', 'Saved second question', { id: 'saved-user-2' }),
      message('assistant', 'Saved second answer', { id: 'saved-answer-2' }),
    ];
    // A record written before the optional link existed has no replyToMessageId;
    // the sequential pairing must keep working unchanged.
    const savedLegacy = JSON.parse(JSON.stringify(legacy)) as ChatMessage[];
    expect(buildConversationHistory(savedLegacy)).toEqual([
      { role: 'user', content: 'Saved first question' },
      { role: 'assistant', content: 'Saved first answer' },
      { role: 'user', content: 'Saved second question' },
      { role: 'assistant', content: 'Saved second answer' },
    ]);

    // New retries are linked; the link survives the same structured-clone
    // shape IndexedDB stores and still replaces only its original exchange.
    const retriedLegacy = [
      ...savedLegacy,
      message('assistant', 'Revised saved first answer', {
        id: 'saved-answer-3',
        replyToMessageId: 'saved-user-1',
      }),
    ];
    const restored = JSON.parse(JSON.stringify(retriedLegacy)) as ChatMessage[];
    expect(restored.at(-1)?.replyToMessageId).toBe('saved-user-1');
    expect(buildConversationHistory(restored)).toEqual([
      { role: 'user', content: 'Saved first question' },
      { role: 'assistant', content: 'Revised saved first answer' },
      { role: 'user', content: 'Saved second question' },
      { role: 'assistant', content: 'Saved second answer' },
    ]);
  });

  it('keeps older-turn retries associated with their original user across later replies', async () => {
    const id = setConversationMessages([
      message('user', 'First question', { id: 'first-user' }),
      message('assistant', 'First answer', { id: 'first-answer' }),
      message('user', 'Second question', { id: 'second-user' }),
      message('assistant', 'Second answer', { id: 'second-answer' }),
    ]);
    useRouting.getState().setProvider('anthropic');
    useRouting.getState().grantConsent();
    sendChatMock.mockResolvedValueOnce(response({
      provider: 'anthropic', model: 'sonnet', text: 'Revised first answer',
    }));

    await expect(useChatTurns.getState().retryMessage(id, 'first-answer')).resolves.toBe(true);

    const retried = latest()!.messages.at(-1)!;
    expect(retried.replyToMessageId).toBe('first-user');
    expect(buildConversationHistory(latest()!.messages)).toEqual([
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'Revised first answer' },
      { role: 'user', content: 'Second question' },
      { role: 'assistant', content: 'Second answer' },
    ]);
    sendChatMock.mockResolvedValueOnce(response({
      provider: 'anthropic', model: 'sonnet', text: 'Another first answer',
    }));
    await expect(useChatTurns.getState().retryMessage(id, retried.id)).resolves.toBe(true);
    expect(sendChatMock.mock.calls[1]?.[0].prompt).toBe('First question');
    expect(sendChatMock.mock.calls[1]?.[0].history).toBeUndefined();
    expect(latest()!.messages.filter((entry) => entry.role === 'user')).toHaveLength(2);
  });
});

it('sends a missing-parts retry and stores a partial response', async () => {
  seedTurn();
  usePreferences.getState().setFreecadAfterBuild('files');
  sendChatMock.mockResolvedValue(response({ design: makeDesign(), missing_parts: [{ name: 'shock', reason: 'Unavailable' }] }));
  await useChatTurns.getState().retryParts(latest()!.id, DESIGN_ID, ['shock']);
  expect(sendChatMock).toHaveBeenCalledWith(expect.objectContaining({ base_design_id: DESIGN_ID, cad_provider: 'freecad', retry_parts: ['shock'] }), expect.anything());
  expect(latest()!.messages.at(-1)?.missingParts).toEqual([{ name: 'shock', reason: 'Unavailable' }]);
});

it('collects streaming delta, reasoning and stage events while the turn is active', async () => {
  seedTurn();
  let release!: (value: ChatResponse) => void;
  sendChatMock.mockImplementation(
    (_request, options) =>
      new Promise<ChatResponse>((resolve) => {
        options?.onDelta?.('Hel');
        options?.onDelta?.('lo');
        options?.onReasoning?.('thinking');
        options?.onStage?.({ stage: 'plan', done: 0, total: 3 });
        options?.onStage?.({ stage: 'part_done', part: 'base' });
        options?.onStage?.({ stage: 'part_retry', note: 'provider retrying' });
        release = resolve;
      }),
  );
  const id = latest()!.id;
  const pending = useChatTurns.getState().sendTurn(id);

  await vi.waitFor(() => expect(useChatTurns.getState().activeConversationId).toBe(id));
  expect(useChatTurns.getState().streamingText).toBe('Hello');
  expect(useChatTurns.getState().streamingReasoning).toBe('thinking');
  expect(useChatTurns.getState().streamingStages).toEqual([
    'plan',
    'part_done: base',
    'provider retrying',
  ]);

  release(response());
  await expect(pending).resolves.toBe(true);
  expect(useChatTurns.getState().streamingText).toBe('');
  expect(useChatTurns.getState().streamingReasoning).toBe('');
  expect(useChatTurns.getState().streamingStages).toEqual([]);
});
