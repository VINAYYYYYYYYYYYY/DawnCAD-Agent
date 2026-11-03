import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sendChat } from '../api/chat';
import { ApiError } from '../api/errors';
import type { ChatResponse, DesignResult } from '../api/types';
import { newConversationRecord, useConversations } from './conversations';
import { useDesigns } from './designs';
import { useChatTurns } from './chatTurns';
import { usePreferences } from './preferences';
import { useRouting } from './routing';
import { useSession } from './session';

vi.mock('../api/chat', () => ({ sendChat: vi.fn() }));
vi.mock('./journal', () => ({ wakeJournal: vi.fn() }));

const sendChatMock = vi.mocked(sendChat);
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
      service: 'kala-studio',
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
      cad_provider: 'freecad',
    });
    const assistant = latest()?.messages[1];
    expect(assistant).toMatchObject({ text: 'A template reply.', provider: 'local', offline: true });
  });

  it('sends a typed edit turn with base_design_id and focus, then clears edit mode', async () => {
    seedTurn();
    useRouting.getState().beginEdit(DESIGN_ID, '  the upright junction  ');
    sendChatMock.mockResolvedValue(response({ design: makeDesign({ design_id: 'e'.repeat(64) }) }));

    await useChatTurns.getState().sendTurn(useConversations.getState().items[0]!.id);

    expect(sendChatMock.mock.calls[0]?.[0]).toMatchObject({
      base_design_id: DESIGN_ID,
      focus: 'the upright junction',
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
    expect(useChatTurns.getState().failures[id] ?? []).toHaveLength(0);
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
