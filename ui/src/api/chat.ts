import { BUDGETS, apiRequest, chatBudgetMs } from './client';
import {
  assertCadProvider,
  assertChatProvider,
  assertDesignId,
  assertFocus,
  assertModelId,
  assertPrompt,
  parseChatResponse,
} from './validators';
import type { ChatRequest, ChatResponse } from './types';

export interface ChatOptions {
  signal?: AbortSignal | undefined;
  /** `health.design_turn_budget_seconds`; absent means the 70-minute fallback. */
  designTurnBudgetSeconds?: number | undefined;
}

/**
 * `POST /chat`. Every provider call is stateless: only this turn's prompt is
 * sent (SPEC §11 gap 1). An edit turn sends `base_design_id` and `focus`
 * (ADR-0012).
 */
export async function sendChat(
  request: ChatRequest,
  options: ChatOptions = {},
): Promise<ChatResponse> {
  const provider = assertChatProvider(request.provider);
  const prompt = assertPrompt(request.prompt);
  const payload: ChatRequest = {
    provider,
    prompt,
    allow_remote: request.allow_remote,
  };
  if (request.model !== undefined) payload.model = assertModelId(request.model);
  if (request.cad_provider !== undefined) {
    payload.cad_provider = assertCadProvider(request.cad_provider);
  }
  if (request.base_design_id !== undefined) {
    payload.base_design_id = assertDesignId(request.base_design_id, 'base design id');
  }
  const focus = assertFocus(request.focus);
  if (focus !== undefined) payload.focus = focus;

  return apiRequest('/api/studio/chat', {
    method: 'POST',
    body: payload,
    timeoutMs: chatBudgetMs(options.designTurnBudgetSeconds),
    parse: parseChatResponse,
    signal: options.signal,
  });
}

/** The documented fallback deadline when health omits the budget. */
export const CHAT_TIMEOUT_FALLBACK_MS = chatBudgetMs(undefined);

export { BUDGETS };
