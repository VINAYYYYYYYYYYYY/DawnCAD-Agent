/**
 * Turn orchestration: one in-flight chat turn, Stop that only ends this
 * window's wait, and typed failure/cancel state (SPEC §1 rules 6–8,
 * §7.2, §11 gap 15).
 *
 * The view never invents a reply: the assistant message is the whole response
 * the backend returned, the duration is the wall time this window observed,
 * and a failed turn becomes an error row — never a normal answer. Retrying is
 * always an explicit user action; nothing here repeats a paid call.
 */

import { useEffect, useState } from 'react';
import { create } from 'zustand';

import { isApiError } from '../api/errors';
import type { ApiErrorKind } from '../api/errors';
import { sendChat } from '../api/chat';
import type { ChatRequest } from '../api/types';
import type { TurnFailure } from '../components/chat/TurnFailureRow';
import { isDesignId } from '../lib/ids';
import { useConversations } from './conversations';
import { useDesigns } from './designs';
import { wakeJournal } from './journal';
import { allowRemoteFor, useRouting } from './routing';
import { useSession } from './session';

export interface TurnRequestContext {
  providerId: string;
  modelId: string | null;
  cadProviderId: string | null;
  baseDesignId: string | null;
  focus: string | null;
  allowRemote: boolean;
}

export interface TurnFailureRecord extends TurnFailure {
  /** The provider the failed attempt used, for the consent action. */
  providerId: string | null;
  /** The exact prompt; Retry resends it, not the current draft. */
  prompt: string;
  request: TurnRequestContext;
}

export interface ChatTurnsState {
  activeConversationId: string | null;
  activeStartedAt: number | null;
  stopping: boolean;
  failures: Record<string, TurnFailureRecord[]>;
  /** Send the conversation's draft with the current routing. */
  sendTurn(conversationId: string, promptOverride?: string): Promise<boolean>;
  /** Stop the active turn (or the named one). Returns false if none matched. */
  stopTurn(conversationId?: string): boolean;
  /** Explicit retry of one failed attempt, with its original request. */
  retryFailure(conversationId: string, failureId: string): Promise<boolean>;
  clearFailures(conversationId: string): void;
  reset(): void;
}

let activeController: AbortController | null = null;

function pushFailure(conversationId: string, record: TurnFailureRecord): void {
  useChatTurns.setState((state) => {
    const current = state.failures[conversationId] ?? [];
    return {
      failures: {
        ...state.failures,
        [conversationId]: [...current, record],
      },
    };
  });
}

function removeFailure(conversationId: string, failureId: string): void {
  useChatTurns.setState((state) => {
    const current = state.failures[conversationId] ?? [];
    const next = current.filter((entry) => entry.id !== failureId);
    const failures = { ...state.failures };
    if (next.length > 0) failures[conversationId] = next;
    else delete failures[conversationId];
    return { failures };
  });
}

function failureCode(error: unknown): string {
  if (isApiError(error)) return error.code;
  return 'error';
}

function failureMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function failureDetails(error: unknown): string[] {
  return isApiError(error) ? error.details : [];
}

/** Retrying is safe only when it is the user's deliberate choice and the
 *  failure was not a definitive refusal or a worker timeout we cannot cancel. */
export function failureIsRetryable(error: unknown): boolean {
  if (!isApiError(error)) return true;
  const kind: ApiErrorKind = error.kind;
  if (kind === 'cancelled') return false;
  if (kind === 'timeout' || kind === 'network') return true;
  if (kind === 'http') {
    if (
      error.code === 'geometry_worker_timeout' ||
      error.code === 'design_not_found' ||
      error.code === 'base_design_unavailable' ||
      error.code === 'focus_requires_base_design' ||
      error.code === 'edit_requires_design_turn' ||
      error.code === 'edit_requires_model'
    ) {
      return false;
    }
    return error.status !== null && error.status >= 500;
  }
  return false;
}

function buildContext(): TurnRequestContext | null {
  const routing = useRouting.getState();
  if (routing.providerId === null) return null;
  const allowRemote = allowRemoteFor(routing);
  if (routing.providerId !== 'local' && !allowRemote) return null;
  if (routing.baseDesignId !== null && !isDesignId(routing.baseDesignId)) return null;
  if (routing.baseDesignId !== null && routing.providerId === 'local') return null;
  if (routing.baseDesignId !== null && routing.cadProviderId === null) return null;
  return {
    providerId: routing.providerId,
    modelId: routing.modelId,
    cadProviderId: routing.cadProviderId,
    baseDesignId: routing.baseDesignId,
    focus: routing.focus,
    allowRemote,
  };
}

function requestFrom(context: TurnRequestContext, prompt: string): ChatRequest {
  const request: ChatRequest = {
    provider: context.providerId,
    prompt,
    allow_remote: context.allowRemote,
  };
  if (context.modelId !== null) request.model = context.modelId;
  if (context.cadProviderId !== null) request.cad_provider = context.cadProviderId;
  if (context.baseDesignId !== null) {
    request.base_design_id = context.baseDesignId;
    const focus = context.focus?.trim();
    if (focus) request.focus = focus;
  }
  return request;
}

/** Every reason a turn cannot start, checked before a retry drops its row. */
function turnBlocked(
  conversationId: string,
  prompt: string,
  context: TurnRequestContext,
): boolean {
  if (useChatTurns.getState().activeConversationId !== null) return true;
  if (prompt.trim().length === 0) return true;
  if (!useConversations.getState().items.some((item) => item.id === conversationId)) return true;
  if (
    context.providerId !== 'local' &&
    useRouting.getState().consentProviderId !== context.providerId
  ) {
    return true;
  }
  if (
    context.baseDesignId !== null &&
    (context.providerId === 'local' || context.cadProviderId === null)
  ) {
    return true;
  }
  return false;
}

async function runTurn(
  conversationId: string,
  prompt: string,
  context: TurnRequestContext,
  clearDraft: boolean,
): Promise<boolean> {
  if (turnBlocked(conversationId, prompt, context)) return false;
  const state = useChatTurns.getState();
  if (state.activeConversationId !== null) return false;
  const text = prompt.trim();
  if (text.length === 0) return false;
  const conversation = useConversations
    .getState()
    .items.find((item) => item.id === conversationId);
  if (!conversation) return false;
  // The user's consent is checked against the live routing, not a stale flag.
  if (
    context.providerId !== 'local' &&
    useRouting.getState().consentProviderId !== context.providerId
  ) {
    return false;
  }
  if (
    context.baseDesignId !== null &&
    (context.providerId === 'local' || context.cadProviderId === null)
  ) {
    return false;
  }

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
  if (clearDraft) useConversations.getState().setDraft(conversationId, '');

  const startedAt = Date.now();
  const controller = new AbortController();
  activeController = controller;
  useChatTurns.setState({
    activeConversationId: conversationId,
    activeStartedAt: startedAt,
    stopping: false,
  });
  useSession.getState().beginTurn(conversationId);
  wakeJournal();

  try {
    const response = await sendChat(requestFrom(context, text), {
      signal: controller.signal,
      designTurnBudgetSeconds: useSession.getState().health?.design_turn_budget_seconds,
    });
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    if (response.design) {
      useDesigns.getState().put(response.design, conversationId);
      useConversations.getState().appendDesign(conversationId, response.design);
      wakeJournal();
    }
    useConversations.getState().addMessage(conversationId, {
      role: 'assistant',
      text: response.text,
      provider: response.provider,
      model: response.model,
      usage: response.usage,
      designId: response.design?.design_id ?? null,
      elapsedMs,
      cancelled: false,
      offline: response.offline,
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
      });
      return false;
    }
    pushFailure(conversationId, {
      id: `${conversationId}-${startedAt}-${failureCode(error)}`,
      code: failureCode(error),
      message: failureMessage(error),
      details: failureDetails(error),
      retryable: failureIsRetryable(error),
      messageId: userMessage.id,
      providerId: context.providerId,
      prompt: text,
      request: context,
    });
    return false;
  } finally {
    if (activeController === controller) activeController = null;
    useSession.getState().endTurn();
    useChatTurns.setState({
      activeConversationId: null,
      activeStartedAt: null,
      stopping: false,
    });
  }
}

export const useChatTurns = create<ChatTurnsState>()((set, get) => ({
  activeConversationId: null,
  activeStartedAt: null,
  stopping: false,
  failures: {},

  sendTurn: async (conversationId, promptOverride) => {
    if (get().activeConversationId !== null) return false;
    const conversation = useConversations
      .getState()
      .items.find((item) => item.id === conversationId);
    if (!conversation) return false;
    const context = buildContext();
    if (!context) return false;
    const prompt = promptOverride ?? conversation.draft;
    return runTurn(conversationId, prompt, context, promptOverride === undefined);
  },

  stopTurn: (conversationId) => {
    const state = get();
    if (state.activeConversationId === null) return false;
    if (conversationId !== undefined && state.activeConversationId !== conversationId) {
      return false;
    }
    if (state.stopping) return false;
    set({ stopping: true });
    activeController?.abort();
    return true;
  },

  retryFailure: async (conversationId, failureId) => {
    if (get().activeConversationId !== null) return false;
    const record = get().failures[conversationId]?.find(
      (entry) => entry.id === failureId,
    );
    if (!record) return false;
    // Keep the row when the retry cannot start; dropping it would erase the
    // only visible explanation.
    if (turnBlocked(conversationId, record.prompt, record.request)) return false;
    removeFailure(conversationId, failureId);
    return runTurn(conversationId, record.prompt, record.request, false);
  },

  clearFailures: (conversationId) => {
    set((state) => {
      const failures = { ...state.failures };
      delete failures[conversationId];
      return { failures };
    });
  },

  reset: () => {
    activeController?.abort();
    activeController = null;
    set({
      activeConversationId: null,
      activeStartedAt: null,
      stopping: false,
      failures: {},
    });
  },
}));

/** The live elapsed clock for the pending row; null when no turn is active. */
export function useActiveTurnElapsedMs(): number | null {
  const startedAt = useChatTurns((state) => state.activeStartedAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? null : Math.max(0, now - startedAt);
}
