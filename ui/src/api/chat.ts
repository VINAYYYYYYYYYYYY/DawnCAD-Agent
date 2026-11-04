import { BUDGETS, apiRequest, chatBudgetMs } from './client';
import { assertChatRequest, parseChatResponse } from './validators';
import type { ChatRequest, ChatResponse } from './types';

export interface ChatOptions {
  signal?: AbortSignal | undefined;
  /** `health.design_turn_budget_seconds`; absent means the 70-minute fallback. */
  designTurnBudgetSeconds?: number | undefined;
}

/**
 * `POST /chat`. The current prompt is the active request; an optional bounded
 * `history` carries prior completed exchanges from the same conversation. An
 * edit turn also sends `base_design_id` and `focus` (ADR-0012).
 */
export async function sendChat(
  request: ChatRequest,
  options: ChatOptions = {},
): Promise<ChatResponse> {
  const payload = assertChatRequest(request);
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
