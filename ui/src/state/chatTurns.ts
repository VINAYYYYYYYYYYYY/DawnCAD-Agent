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
import { openInFreecad } from '../api/design';
import { pushToast, dismissToast, toastSuccess } from '../components/shared/Toast';
import { usePreferences } from './preferences';
import { sendChat } from '../api/chat';
import type { ChatStageEvent } from '../api/chat';
import { sendWorkspaceChat } from '../api/workspace';
import { useWorkspaces } from './workspaces';
import type { AnalysisFeedbackContext, ChatHistoryMessage, ChatRequest, DatasheetContext, DesignResult, ReferenceStepContext, SilhouetteContext } from '../api/types';
import type { TurnFailure } from '../components/chat/TurnFailureRow';
import {
  MAX_HISTORY_MESSAGES,
  MAX_HISTORY_MESSAGE_LENGTH,
  MAX_HISTORY_TOTAL_LENGTH,
  isDesignId,
  unicodeLength,
} from '../lib/ids';
import { isLocalProviderId } from '../lib/providerNames';
import { useConversations } from './conversations';
import type { ChatMessage } from './conversations';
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
  parts: string[];
  retryParts?: string[];
  allowRemote: boolean;
  /** Per-conversation attached reference STEP context, when present. */
  referenceStep?: ReferenceStepContext | null | undefined;
  /** Per-conversation measured FEA feedback context, when present. */
  analysisContext?: AnalysisFeedbackContext | null | undefined;
  /** Per-conversation attached PDF datasheet context, when present. */
  datasheetContext?: DatasheetContext | null | undefined;
  /** Per-conversation traced 2D silhouette context, when present. */
  silhouetteContext?: SilhouetteContext | null | undefined;
  /** Opt-in Concept mode for this turn; omitted when off. */
  conceptMode?: boolean | undefined;
}

export interface TurnFailureRecord extends TurnFailure {
  /** The provider the failed attempt used, for the consent action. */
  providerId: string | null;
  /** The exact prompt; Retry resends it, not the current draft. */
  prompt: string;
  request: TurnRequestContext;
  /** The exact bounded history the failed attempt sent; retries reuse it. */
  history: ChatHistoryMessage[];
}

export interface ChatTurnsState {
  activeConversationId: string | null;
  activeStartedAt: number | null;
  stopping: boolean;
  /** Arriving prose from `delta` events for the active turn. */
  streamingText: string;
  /** Arriving reasoning from `reasoning` events for the active turn. */
  streamingReasoning: string;
  /** Human-readable stage lines from `stage` events for the active turn. */
  streamingStages: string[];
  failures: Record<string, TurnFailureRecord[]>;
  /** Send the conversation's draft with the current routing. */
  sendTurn(conversationId: string, promptOverride?: string): Promise<boolean>;
  retryParts(conversationId: string, designId: string, names: string[]): Promise<boolean>;
  /** Stop the active turn (or the named one). Returns false if none matched. */
  stopTurn(conversationId?: string): boolean;
  /** Explicit retry of one failed attempt, with its original request. */
  retryFailure(conversationId: string, failureId: string): Promise<boolean>;
  /** Resend one existing user turn or assistant reply without duplicating it. */
  retryMessage(conversationId: string, messageId: string): Promise<boolean>;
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

function buildContext(conversationId: string): TurnRequestContext | null {
  const routing = useRouting.getState();
  if (routing.providerId === null) return null;
  const allowRemote = allowRemoteFor(routing);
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
    referenceStep: routing.referenceSteps[conversationId] ?? null,
    analysisContext: useRouting.getState().analysisContexts[conversationId] ?? null,
    datasheetContext: routing.datasheets[conversationId] ?? null,
    silhouetteContext: routing.silhouettes[conversationId] ?? null,
    conceptMode: Boolean(routing.conceptModes[conversationId]),
  };
}

export interface CompletedExchange {
  user: string;
  assistant: string;
}

/**
 * Extract completed user/assistant exchanges from one conversation's messages.
 *
 * A user row without a usable assistant reply (a failure, a cancel or an
 * interrupted turn) is dropped with its reply. System notices are never
 * context. Only the supplied conversation is read, so another chat can never
 * leak into a request.
 */
export function completedExchanges(
  messages: readonly ChatMessage[],
  digestOf: (designId: string) => string | null = () => null,
): CompletedExchange[] {
  const exchanges: CompletedExchange[] = [];
  const users = new Map<string, ChatMessage>();
  const exchangeByUser = new Map<string, number>();
  let pending: ChatMessage | null = null;
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      pending = message;
      users.set(message.id, message);
      continue;
    }
    const user: ChatMessage | null = message.replyToMessageId
      ? users.get(message.replyToMessageId) ?? null
      : pending;
    if (message.cancelled) {
      // A stopped turn produced no usable reply, but an explicit resend may
      // complete the same user row later. Keep it pending until another user
      // message replaces it.
      if (!message.replyToMessageId || pending?.id === message.replyToMessageId) pending = user;
      continue;
    }
    if (!message.replyToMessageId || pending?.id === message.replyToMessageId) pending = null;
    const userText = user?.text.trim() ?? '';
    const digest = message.designId && message.text.trim().length > 0 ? digestOf(message.designId) : null;
    const assistantText = digest ? `${message.text}\n\n${digest}` : message.text;
    if (!user || userText.length === 0 || assistantText.trim().length === 0) {
      // Older saved replies have no explicit association. Retain their
      // last-turn retry behavior; a new linked reply must never update a
      // different user turn when its original row is unavailable.
      const previous = message.replyToMessageId ? undefined : exchanges.at(-1);
      if (previous && assistantText.trim().length > 0) {
        previous.assistant = assistantText;
      }
      continue;
    }
    const previousIndex = exchangeByUser.get(user.id);
    if (previousIndex !== undefined) {
      exchanges[previousIndex] = { user: userText, assistant: assistantText };
    } else {
      exchangeByUser.set(user.id, exchanges.length);
      exchanges.push({ user: userText, assistant: assistantText });
    }
  }
  return exchanges;
}

/**
 * Keep a contiguous suffix of whole exchanges inside the frozen contract:
 * at most 24 messages, each 1–32,768 Unicode characters, and 131,072 total.
 * Online trimming never reaches across an unpaired or oversized exchange.
 */
export function trimCompletedExchanges(
  exchanges: readonly CompletedExchange[],
): ChatHistoryMessage[] {
  const selected: ChatHistoryMessage[] = [];
  let total = 0;
  for (let index = exchanges.length - 1; index >= 0; index -= 1) {
    const exchange = exchanges[index];
    if (!exchange) continue;
    const userLength = unicodeLength(exchange.user);
    const assistantLength = unicodeLength(exchange.assistant);
    if (
      userLength < 1 ||
      userLength > MAX_HISTORY_MESSAGE_LENGTH ||
      assistantLength < 1 ||
      assistantLength > MAX_HISTORY_MESSAGE_LENGTH
    ) {
      break;
    }
    if (selected.length + 2 > MAX_HISTORY_MESSAGES) break;
    if (total + userLength + assistantLength > MAX_HISTORY_TOTAL_LENGTH) break;
    selected.unshift(
      { role: 'user', content: exchange.user },
      { role: 'assistant', content: exchange.assistant },
    );
    total += userLength + assistantLength;
  }
  return selected;
}

/**
 * The history for a new turn. When `beforeMessageId` is given, only messages
 * before that row are considered (used by an explicit resend/retry).
 */
export function buildConversationHistory(
  messages: readonly ChatMessage[],
  beforeMessageId?: string,
): ChatHistoryMessage[] {
  const end =
    beforeMessageId === undefined
      ? messages.length
      : messages.findIndex((message) => message.id === beforeMessageId);
  const relevant = end < 0 ? messages : messages.slice(0, end);
  const designs = useDesigns.getState().byId;
  return trimCompletedExchanges(
    completedExchanges(relevant, (designId) => {
      const design = designs[designId];
      return design ? designDigest(design) : null;
    }),
  );
}

const MAX_DIGEST_CHARS = 600;

/**
 * A one-line record of a built design for the history, so a later turn can
 * refer to it ("a cover for that housing"). The reply prose has its JSON
 * stripped, so without this the agreed geometry is gone from the context.
 * Every value is the engine's own measurement.
 */
export function designDigest(design: DesignResult): string {
  const size = design.measured.size_mm;
  const parts = Array.isArray(design.script['components'])
    ? (design.script['components'] as unknown[])
        .map((component) =>
          typeof component === 'object' && component !== null && typeof (component as Record<string, unknown>)['name'] === 'string'
            ? ((component as Record<string, unknown>)['name'] as string)
            : null,
        )
        .filter((name): name is string => name !== null)
    : [];
  const facts = [
    design.verified ? 'verified' : 'not verified',
    size ? `envelope ${size.map((value) => Number(value.toFixed(2))).join(' x ')} mm` : null,
    design.measured.volume_mm3 !== null ? `volume ${Math.round(design.measured.volume_mm3)} mm3` : null,
    parts.length > 0 ? `parts: ${parts.join(', ')}` : null,
    design.material ? `material ${design.material}` : null,
  ].filter((fact): fact is string => fact !== null);
  const digest = `[Built design "${design.label}" (design_id ${design.design_id.slice(0, 12)}): ${facts.join('; ')}]`;
  return digest.length > MAX_DIGEST_CHARS ? `${digest.slice(0, MAX_DIGEST_CHARS - 1)}]` : digest;
}

/** The backend's `conversation_id` pattern. */
const CONVERSATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function requestFrom(
  conversationId: string,
  context: TurnRequestContext,
  prompt: string,
  history: readonly ChatHistoryMessage[],
): ChatRequest {
  const request: ChatRequest = {
    provider: context.providerId,
    prompt,
    allow_remote: context.allowRemote,
  };
  const referenceStep =
    context.referenceStep !== undefined
      ? context.referenceStep
      : (useRouting.getState().referenceSteps[conversationId] ?? null);
  if (referenceStep) request.reference_step = referenceStep;
  if (context.analysisContext) request.analysis_context = context.analysisContext;
  const datasheet =
    context.datasheetContext !== undefined
      ? context.datasheetContext
      : (useRouting.getState().datasheets[conversationId] ?? null);
  if (datasheet) request.datasheet_context = datasheet;
  const silhouette =
    context.silhouetteContext !== undefined
      ? context.silhouetteContext
      : (useRouting.getState().silhouettes[conversationId] ?? null);
  if (silhouette) request.silhouette_context = silhouette;
  if (context.conceptMode) request.concept_mode = true;
  const reasoning = usePreferences.getState().reasoningEffort;
  if (reasoning !== 'auto') request.reasoning = reasoning;
  // OpenCode routes and prompt-caches by a stable per-conversation session.
  if (CONVERSATION_ID.test(conversationId)) request.conversation_id = conversationId;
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
    !isLocalProviderId(context.providerId) &&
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

interface RunTurnOptions {
  /** Clear the conversation draft after the user row is added. */
  clearDraft: boolean;
  /** A retry reuses its original user row instead of appending a duplicate. */
  appendUser: boolean;
  /** The stable history snapshot for this attempt. */
  history: readonly ChatHistoryMessage[];
  /** The existing user row a retry keeps explaining on failure. */
  userMessageId?: string | null;
}

function stageLine(event: ChatStageEvent): string {
  const stage = event.stage.trim();
  const part = event.part?.trim();
  if (part) return stage ? `${stage}: ${part}` : part;
  const note = event.note?.trim();
  if (note) return note;
  return stage;
}

async function runTurn(
  conversationId: string,
  prompt: string,
  context: TurnRequestContext,
  options: RunTurnOptions,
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
    !isLocalProviderId(context.providerId) &&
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

  let userMessage: ChatMessage | null = null;
  if (options.appendUser) {
    userMessage = useConversations.getState().addMessage(conversationId, {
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
    if (options.clearDraft) useConversations.getState().setDraft(conversationId, '');
  }

  const replyToMessageId = userMessage?.id ?? options.userMessageId ?? null;
  const history = options.history.map((message) => ({ ...message }));
  const startedAt = Date.now();
  const controller = new AbortController();
  activeController = controller;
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
    const request = requestFrom(conversationId, context, text, history);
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
    const review = useSession.getState().health?.workspace_api_version === 1
      ? await sendWorkspaceChat(conversationId, request, workspaceOptions) : null;
    const response = review?.chat ?? await sendChat(request, chatOptions);
    if (review) useWorkspaces.getState().put(review.workspace);
    if (review?.preview) useDesigns.getState().put(review.preview, conversationId);
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    if (response.design) {
      useDesigns.getState().put(response.design, conversationId);
      useConversations.getState().appendDesign(conversationId, response.design);
      const mode = usePreferences.getState().freecadAfterBuild;
      if (!response.design.cached && response.design.provider.toLowerCase() === 'freecad' && mode !== 'files') {
        const designId = response.design.design_id;
        const launch = () => {
          const pending = pushToast({ title: 'Opening in FreeCAD…', tone: 'info', durationMs: Infinity });
          void openInFreecad(designId, mode).then(() => {
            dismissToast(pending);
            toastSuccess('FreeCAD launched');
          }, (error: unknown) => {
            dismissToast(pending);
            pushToast({ title: 'Could not open FreeCAD', detail: error instanceof Error ? error.message : String(error), tone: 'error', action: { label: 'Retry', onClick: launch } });
          });
        };
        launch();
      }
      wakeJournal();
    }
    useConversations.getState().addMessage(conversationId, {
      role: 'assistant',
      text: review?.preview ? response.text + '\n\nPreview ready. Review the feature plan and approve or reject it in the workspace controls.' : response.text,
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
      ...(replyToMessageId ? { replyToMessageId } : {}),
    });
    const builtDesignId = review?.preview?.design_id ?? response.design?.design_id ?? null;
    const routing = useRouting.getState();
    if (context.baseDesignId !== null && routing.baseDesignId === context.baseDesignId) {
      routing.clearEdit();
    }
    const attachedAnalysis = routing.analysisContexts[conversationId];
    if (builtDesignId !== null && attachedAnalysis && attachedAnalysis.design_id !== builtDesignId) {
      routing.clearAnalysisContext(conversationId);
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
        ...(replyToMessageId ? { replyToMessageId } : {}),
      });
      return false;
    }
    pushFailure(conversationId, {
      id: `${conversationId}-${startedAt}-${failureCode(error)}`,
      code: failureCode(error),
      message: failureMessage(error),
      details: failureDetails(error),
      retryable: failureIsRetryable(error),
      messageId: userMessage?.id ?? options.userMessageId ?? null,
      providerId: context.providerId,
      prompt: text,
      request: context,
      history,
    });
    return false;
  } finally {
    if (activeController === controller) activeController = null;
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
}

export const useChatTurns = create<ChatTurnsState>()((set, get) => ({
  activeConversationId: null,
  activeStartedAt: null,
  stopping: false,
  streamingText: '',
  streamingReasoning: '',
  streamingStages: [],
  failures: {},

  sendTurn: async (conversationId, promptOverride) => {
    if (get().activeConversationId !== null) return false;
    const conversation = useConversations
      .getState()
      .items.find((item) => item.id === conversationId);
    if (!conversation) return false;
    const context = buildContext(conversationId);
    if (!context) return false;
    const prompt = promptOverride ?? conversation.draft;
    return runTurn(conversationId, prompt, context, {
      clearDraft: promptOverride === undefined,
      appendUser: true,
      history: buildConversationHistory(conversation.messages),
    });
  },

  retryParts: async (conversationId, designId, names) => {
    const conversation = useConversations.getState().items.find((item) => item.id === conversationId);
    const context = buildContext(conversationId);
    if (!conversation || !context || !context.cadProviderId) return false;
    return runTurn(conversationId, 'Retry the missing parts', { ...context, baseDesignId: designId, parts: [], focus: null, retryParts: names }, { clearDraft: false, appendUser: true, history: buildConversationHistory(conversation.messages) });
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
    const liveRouting = useRouting.getState();
    const context: TurnRequestContext = {
      ...record.request,
      referenceStep: liveRouting.referenceSteps[conversationId] ?? null,
      conceptMode: Boolean(liveRouting.conceptModes[conversationId]),
      analysisContext: liveRouting.analysisContexts[conversationId] ?? null,
      datasheetContext: liveRouting.datasheets[conversationId] ?? null,
      silhouetteContext: liveRouting.silhouettes[conversationId] ?? null,
    };
    // Keep the row when the retry cannot start; dropping it would erase the
    // only visible explanation.
    if (turnBlocked(conversationId, record.prompt, context)) return false;
    removeFailure(conversationId, failureId);
    // The failed user row stays in the transcript, so a retry must not add a
    // second copy. The stored history snapshot keeps the context stable.
    return runTurn(conversationId, record.prompt, context, {
      clearDraft: false,
      appendUser: false,
      history: record.history ?? [],
      userMessageId: record.messageId ?? null,
    });
  },

  retryMessage: async (conversationId, messageId) => {
    if (get().activeConversationId !== null) return false;
    const conversation = useConversations
      .getState()
      .items.find((item) => item.id === conversationId);
    if (!conversation) return false;
    const index = conversation.messages.findIndex((message) => message.id === messageId);
    if (index < 0) return false;
    let userIndex = index;
    if (conversation.messages[index]?.role === 'assistant') {
      const replyTo = conversation.messages[index]?.replyToMessageId;
      userIndex = replyTo
        ? conversation.messages.findIndex((message) => message.id === replyTo && message.role === 'user')
        : -1;
      if (!replyTo) {
        for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
          if (conversation.messages[cursor]?.role === 'user') {
            userIndex = cursor;
            break;
          }
        }
      }
    }
    const userMessage = userIndex >= 0 ? conversation.messages[userIndex] : null;
    if (!userMessage || userMessage.role !== 'user') return false;
    const context = buildContext(conversationId);
    if (!context) return false;
    if (turnBlocked(conversationId, userMessage.text, context)) return false;
    return runTurn(conversationId, userMessage.text, context, {
      clearDraft: false,
      appendUser: false,
      history: buildConversationHistory(conversation.messages, userMessage.id),
      userMessageId: userMessage.id,
    });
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
      streamingText: '',
      streamingReasoning: '',
      streamingStages: [],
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
