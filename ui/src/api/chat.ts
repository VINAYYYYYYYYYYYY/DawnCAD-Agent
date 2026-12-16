import {
  BUDGETS,
  apiRequest,
  apiRequestStream,
  chatBudgetMs,
  notifyUnauthorized,
} from './client';
import { ApiError } from './errors';
import { assertChatRequest, parseChatResponse } from './validators';
import type { ChatRequest, ChatResponse } from './types';

export interface ChatStageEvent {
  stage: string;
  done?: number | null | undefined;
  total?: number | null | undefined;
  part?: string | null | undefined;
  note?: string | null | undefined;
}

export interface ChatOptions {
  signal?: AbortSignal | undefined;
  /** `health.design_turn_budget_seconds`; absent means the 70-minute fallback. */
  designTurnBudgetSeconds?: number | undefined;
  /** Live prose chunks from an SSE `delta` event. */
  onDelta?: ((chunk: string) => void) | undefined;
  /** Live reasoning chunks from an SSE `reasoning` event. */
  onReasoning?: ((chunk: string) => void) | undefined;
  /** Real assembly stages from an SSE `stage` event. */
  onStage?: ((event: ChatStageEvent) => void) | undefined;
}

const CHAT_PATH = '/api/studio/chat';

function malformed(detail: unknown): ApiError {
  return new ApiError({
    kind: 'malformed',
    code: 'malformed_response',
    message: 'the backend returned a payload this client does not understand',
    details: [detail instanceof Error ? detail.message : String(detail)],
    path: CHAT_PATH,
  });
}

function aborted(): DOMException {
  return new DOMException('The response body was aborted', 'AbortError');
}

/** Race one stream read against the request deadline / Stop signal. */
function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(aborted());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(aborted());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data) as unknown;
  } catch (error) {
    throw malformed(error);
  }
}

function parseChat(value: unknown): ChatResponse {
  try {
    return parseChatResponse(value);
  } catch (error) {
    throw malformed(error);
  }
}

async function readJsonWithSignal(
  response: Response,
  signal: AbortSignal,
): Promise<unknown> {
  const text = await withAbort(response.text(), signal);
  if (text.length === 0) throw malformed('the response body was empty');
  return parseJson(text);
}

interface SseFrame {
  event: string;
  data: string;
}

function parseFrame(frame: string): SseFrame | null {
  let event = 'message';
  const dataLines: string[] = [];
  for (const line of frame.split(/\r\n|\r|\n/)) {
    if (line.length === 0 || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') dataLines.push(value);
  }
  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join('\n') };
}

function extractFrames(buffer: string): { frames: string[]; rest: string } {
  const frames: string[] = [];
  let rest = buffer;
  for (;;) {
    const match = /\r\n\r\n|\n\n|\r\r/.exec(rest);
    if (!match || match.index === undefined) break;
    frames.push(rest.slice(0, match.index));
    rest = rest.slice(match.index + match[0].length);
  }
  return { frames, rest };
}

function nullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function dispatchSseFrame(
  frame: SseFrame,
  options: ChatOptions,
): ChatResponse | null {
  switch (frame.event) {
    case 'delta': {
      const payload = parseJson(frame.data);
      if (typeof payload === 'object' && payload !== null) {
        const text = (payload as Record<string, unknown>)['text'];
        if (typeof text === 'string') options.onDelta?.(text);
      }
      return null;
    }
    case 'reasoning': {
      const payload = parseJson(frame.data);
      if (typeof payload === 'object' && payload !== null) {
        const text = (payload as Record<string, unknown>)['text'];
        if (typeof text === 'string') options.onReasoning?.(text);
      }
      return null;
    }
    case 'stage': {
      const payload = parseJson(frame.data);
      if (typeof payload === 'object' && payload !== null) {
        const record = payload as Record<string, unknown>;
        const event: ChatStageEvent = {
          stage: typeof record['stage'] === 'string' ? record['stage'] : '',
        };
        if (Object.prototype.hasOwnProperty.call(record, 'done')) {
          event.done = nullableNumber(record['done']);
        }
        if (Object.prototype.hasOwnProperty.call(record, 'total')) {
          event.total = nullableNumber(record['total']);
        }
        if (Object.prototype.hasOwnProperty.call(record, 'part')) {
          event.part = nullableString(record['part']);
        }
        if (Object.prototype.hasOwnProperty.call(record, 'note')) {
          event.note = nullableString(record['note']);
        }
        options.onStage?.(event);
      }
      return null;
    }
    case 'done':
      return parseChat(parseJson(frame.data));
    case 'error': {
      const payload = parseJson(frame.data);
      const record =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const status = nullableNumber(record['status']);
      const rawError = record['error'];
      const errorRecord =
        typeof rawError === 'object' && rawError !== null
          ? (rawError as Record<string, unknown>)
          : null;
      const code =
        typeof errorRecord?.['code'] === 'string'
          ? errorRecord['code']
          : status !== null
            ? `http_${Math.round(status)}`
            : 'stream_error';
      const message =
        typeof errorRecord?.['message'] === 'string'
          ? errorRecord['message']
          : typeof rawError === 'string'
            ? rawError
            : 'the chat stream reported an error';
      const details = Array.isArray(errorRecord?.['details'])
        ? (errorRecord['details'] as unknown[]).filter(
            (entry): entry is string => typeof entry === 'string',
          )
        : [];
      const roundedStatus = status === null ? null : Math.round(status);
      if (roundedStatus === 401) notifyUnauthorized();
      throw new ApiError({
        kind: 'http',
        status: roundedStatus,
        code,
        message,
        details,
        path: CHAT_PATH,
      });
    }
    default:
      return null;
  }
}

async function consumeEventStream(
  response: Response,
  signal: AbortSignal,
  options: ChatOptions,
): Promise<ChatResponse> {
  const body = response.body;
  if (!body) throw malformed('the event stream had no body');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: ChatResponse | null = null;
  try {
    for (;;) {
      const chunk = await withAbort(reader.read(), signal);
      if (chunk.done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      const extracted = extractFrames(buffer);
      buffer = extracted.rest;
      for (const frame of extracted.frames) {
        const parsed = parseFrame(frame);
        if (!parsed) continue;
        const terminal = dispatchSseFrame(parsed, options);
        if (terminal) {
          result = terminal;
          return result;
        }
      }
    }
    if (buffer.trim().length > 0) {
      const parsed = parseFrame(buffer);
      if (parsed) {
        const terminal = dispatchSseFrame(parsed, options);
        if (terminal) return terminal;
      }
    }
    if (result) return result;
    throw malformed('the chat stream ended before a done event');
  } finally {
    try {
      void reader.cancel().catch(() => undefined);
    } catch {
      /* a locked or already-closed reader is fine */
    }
  }
}

/**
 * `POST /chat`. The current prompt is the active request; an optional bounded
 * `history` carries prior completed exchanges from the same conversation. An
 * edit turn also sends `base_design_id` and `focus` (ADR-0012).
 *
 * Streaming callbacks enable the SSE path (`Accept: text/event-stream`). If
 * the backend answers with plain JSON instead, the same response is parsed
 * through `parseChatResponse`.
 */
export async function sendChat(
  request: ChatRequest,
  options: ChatOptions = {},
): Promise<ChatResponse> {
  const payload = assertChatRequest(request);
  const streaming =
    options.onDelta !== undefined ||
    options.onReasoning !== undefined ||
    options.onStage !== undefined;
  if (!streaming) {
    return apiRequest(CHAT_PATH, {
      method: 'POST',
      body: payload,
      timeoutMs: chatBudgetMs(options.designTurnBudgetSeconds),
      parse: parseChatResponse,
      signal: options.signal,
    });
  }
  return apiRequestStream(
    CHAT_PATH,
    {
      method: 'POST',
      body: payload,
      accept: 'text/event-stream, application/json',
      timeoutMs: chatBudgetMs(options.designTurnBudgetSeconds),
      signal: options.signal,
    },
    async (response, signal) => {
      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
      if (contentType.includes('text/event-stream') && response.body) {
        return consumeEventStream(response, signal, options);
      }
      const value = await readJsonWithSignal(response, signal);
      return parseChat(value);
    },
  );
}

/** The documented fallback deadline when health omits the budget. */
export const CHAT_TIMEOUT_FALLBACK_MS = chatBudgetMs(undefined);

export { BUDGETS };
