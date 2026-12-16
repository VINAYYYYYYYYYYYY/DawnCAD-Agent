/**
 * The fetch wrapper. No component calls `fetch` directly (SPEC §12).
 *
 * Every request uses `cache: "no-store"`, `redirect: "error"`,
 * `referrerPolicy: "no-referrer"`, `credentials: "omit"`, a client deadline
 * composed with the caller's signal, and `Authorization: Bearer <token>`
 * from memory.
 */

import { getConnection, isLoopbackHost, normalizeBaseUrl } from './connection';
import { ApiError } from './errors';
import type { ApiErrorKind } from './errors';
import { filenameFromDisposition } from '../lib/download';

export const API_PREFIX = '/api/studio';

/** Client budgets (SPEC §10.8), in milliseconds. */
export const BUDGETS = {
  boot: 5_000,
  catalog: 20_000,
  preview: 8_000,
  design: 60_000,
  drawing: 20_000,
  export: 60_000,
  journal: 10_000,
  chatMargin: 5 * 60_000,
  chatFallbackSeconds: 70 * 60,
} as const;

/** `design_turn_budget_seconds` + 5 minutes, or 70 minutes + 5 minutes. */
export function chatBudgetMs(designTurnBudgetSeconds: number | null | undefined): number {
  const seconds = designTurnBudgetSeconds ?? BUDGETS.chatFallbackSeconds;
  return seconds * 1000 + BUDGETS.chatMargin;
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface JsonRequestOptions<T> {
  method?: HttpMethod;
  body?: unknown;
  signal?: AbortSignal | undefined;
  timeoutMs: number;
  parse?: (value: unknown) => T;
  /** Send the bearer token. Public GETs tolerate it; default true. */
  auth?: boolean;
}

export interface BinaryResponse {
  bytes: Uint8Array;
  filename: string | null;
  digest: string | null;
  designId: string | null;
  artifactKind: string | null;
  handoff: string | null;
  contentType: string | null;
}

const unauthorizedListeners = new Set<() => void>();

/** Register the 401 detector. The session store owns the reconnect state. */
export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

export function notifyUnauthorized(): void {
  for (const listener of unauthorizedListeners) listener();
}

function studioPath(path: string): string {
  if (!path.startsWith(`${API_PREFIX}/`)) {
    throw new ApiError({
      kind: 'invalid_request',
      message: `the path '${path}' is outside ${API_PREFIX}`,
      path,
    });
  }
  return path;
}

function baseUrlOf(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  const url = new URL(normalized);
  if (!isLoopbackHost(url.hostname)) {
    throw new ApiError({
      kind: 'invalid_request',
      message: 'the backend must be a loopback origin',
    });
  }
  return normalized;
}

interface RawOptions {
  method?: HttpMethod;
  body?: BodyInit | undefined;
  contentType?: string | undefined;
  accept?: string | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs: number;
  auth: boolean;
}

function abortedBody(): DOMException {
  return new DOMException('The response body was aborted', 'AbortError');
}

/**
 * Race a body read against the request signal. `fetch` aborts the body in a
 * real browser, but a mocked or polyfilled response may not: the deadline and
 * the caller's Stop must cover the whole read, not just the headers.
 */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortedBody());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(abortedBody());
    };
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

type BodyConsumer<T> = (response: Response, signal: AbortSignal) => Promise<T>;

/**
 * Send one request and consume its body inside the same deadline/cancellation
 * scope. Clearing the timer when the headers arrive would let a stalled body
 * outlive the budget (and ignore Stop).
 */
async function requestWithBody<T>(
  baseUrl: string,
  token: string | null,
  path: string,
  options: RawOptions,
  consume: BodyConsumer<T>,
): Promise<T> {
  const url = `${baseUrlOf(baseUrl)}${studioPath(path)}`;
  if (options.signal?.aborted) {
    throw new ApiError({
      kind: 'cancelled',
      message: 'the request was cancelled',
      path,
    });
  }
  const controller = new AbortController();
  let timedOut = false;
  const caller = options.signal;

  const onCallerAbort = (): void => controller.abort();
  if (caller) {
    if (caller.aborted) controller.abort();
    else caller.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);

  const headers = new Headers({ accept: options.accept ?? 'application/json' });
  if (options.auth && token) headers.set('authorization', `Bearer ${token}`);
  if (options.contentType) headers.set('content-type', options.contentType);

  try {
    const response = await fetch(url, {
      method: options.method ?? 'GET',
      headers,
      body: options.body ?? null,
      signal: controller.signal,
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      credentials: 'omit',
    });
    return await consume(response, controller.signal);
  } catch (error) {
    // A malformed/http error that was fully read is already an ApiError and
    // must keep its own kind, even if the deadline fires just after.
    if (error instanceof ApiError) throw error;
    if (caller?.aborted) {
      throw new ApiError({
        kind: 'cancelled',
        message: 'the request was cancelled',
        path,
      });
    }
    if (timedOut) {
      throw new ApiError({
        kind: 'timeout',
        code: 'timeout',
        message: `${path} exceeded its ${Math.round(options.timeoutMs / 1000)} s budget`,
        path,
      });
    }
    const reason = error instanceof Error ? error.message : 'the backend did not answer';
    throw new ApiError({
      kind: 'network',
      code: 'network',
      message: reason,
      path,
    });
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener('abort', onCallerAbort);
  }
}

interface ErrorEnvelope {
  code: string;
  message: string;
  details: string[];
}

async function readError(
  response: Response,
  path: string,
  signal: AbortSignal,
): Promise<ApiError> {
  let envelope: ErrorEnvelope | null = null;
  try {
    const text = await untilAborted(response.text(), signal);
    if (text) {
      const value: unknown = JSON.parse(text);
      if (typeof value === 'object' && value !== null) {
        const record = value as Record<string, unknown>;
        if (typeof record['code'] === 'string' && typeof record['message'] === 'string') {
          envelope = {
            code: record['code'],
            message: record['message'],
            details: Array.isArray(record['details'])
              ? record['details'].filter((entry): entry is string => typeof entry === 'string')
              : [],
          };
        }
      }
    }
  } catch (error) {
    // A deadline or Stop during the body read must not become an HTTP error.
    if (signal.aborted) throw error;
    /* a non-JSON refusal keeps the status text */
  }
  if (response.status === 401) notifyUnauthorized();
  return new ApiError({
    kind: 'http',
    status: response.status,
    code: envelope?.code ?? `http_${response.status}`,
    message: envelope?.message ?? (response.statusText || 'the backend refused the request'),
    details: envelope?.details ?? [],
    path,
  });
}

function malformed(path: string, error: unknown): ApiError {
  return new ApiError({
    kind: 'malformed',
    code: 'malformed_response',
    message: 'the backend returned a payload this client does not understand',
    details: [error instanceof Error ? error.message : String(error)],
    path,
  });
}

async function readJson(
  response: Response,
  path: string,
  signal: AbortSignal,
): Promise<unknown> {
  const text = await untilAborted(response.text(), signal);
  if (text.length === 0) {
    throw malformed(path, 'the response body was empty');
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw malformed(path, error);
  }
}

async function sendJson(
  baseUrl: string,
  token: string | null,
  path: string,
  options: JsonRequestOptions<unknown>,
): Promise<unknown> {
  const body =
    options.body === undefined
      ? undefined
      : typeof options.body === 'string'
        ? options.body
        : JSON.stringify(options.body);
  const contentType =
    options.body === undefined
      ? undefined
      : typeof options.body === 'string'
        ? 'text/plain;charset=utf-8'
        : 'application/json';
  return requestWithBody(
    baseUrl,
    token,
    path,
    {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      body,
      contentType,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      auth: options.auth ?? true,
    },
    async (response, signal) => {
      if (!response.ok) throw await readError(response, path, signal);
      const value = await readJson(response, path, signal);
      if (!options.parse) return value;
      try {
        return options.parse(value);
      } catch (error) {
        throw malformed(path, error);
      }
    },
  );
}

/** A JSON request against the in-memory connection. */
export async function apiRequest<T>(
  path: string,
  options: JsonRequestOptions<T>,
): Promise<T> {
  const connection = getConnection();
  if (!connection) {
    throw new ApiError({
      kind: 'not_connected',
      code: 'not_connected',
      message: 'the backend connection is not set',
      path,
    });
  }
  return (await sendJson(connection.baseUrl, connection.token, path, options)) as T;
}

export interface StreamRequestOptions {
  method?: HttpMethod;
  body?: unknown;
  signal?: AbortSignal | undefined;
  timeoutMs: number;
  accept?: string | undefined;
  auth?: boolean | undefined;
}

export type StreamBodyConsumer<T> = (response: Response, signal: AbortSignal) => Promise<T>;

/**
 * Send one request with an explicit Accept type and let the caller consume the
 * streaming body inside the same deadline/cancellation scope. Used by live SSE
 * chat streaming; non-OK responses still use the shared error envelope reader.
 */
export async function apiRequestStream<T>(
  path: string,
  options: StreamRequestOptions,
  consume: StreamBodyConsumer<T>,
): Promise<T> {
  const connection = getConnection();
  if (!connection) {
    throw new ApiError({
      kind: 'not_connected',
      code: 'not_connected',
      message: 'the backend connection is not set',
      path,
    });
  }
  const body =
    options.body === undefined
      ? undefined
      : typeof options.body === 'string'
        ? options.body
        : JSON.stringify(options.body);
  const contentType =
    options.body === undefined
      ? undefined
      : typeof options.body === 'string'
        ? 'text/plain;charset=utf-8'
        : 'application/json';
  return requestWithBody(
    connection.baseUrl,
    connection.token,
    path,
    {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      body,
      contentType,
      accept: options.accept ?? 'text/event-stream, application/json',
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      auth: options.auth ?? true,
    },
    async (response, signal) => {
      if (!response.ok) throw await readError(response, path, signal);
      return consume(response, signal);
    },
  );
}

/** A JSON request against an explicit base URL, without a token (boot probe). */
export async function publicRequest<T>(
  baseUrl: string,
  path: string,
  options: Omit<JsonRequestOptions<T>, 'auth'>,
): Promise<T> {
  return (await sendJson(baseUrl, null, path, { ...options, auth: false })) as T;
}

/** A binary request (export, artifact, hand-off). */
export async function apiRequestBytes(
  path: string,
  options: Omit<JsonRequestOptions<never>, 'parse'>,
): Promise<BinaryResponse> {
  const connection = getConnection();
  if (!connection) {
    throw new ApiError({
      kind: 'not_connected',
      code: 'not_connected',
      message: 'the backend connection is not set',
      path,
    });
  }
  const body =
    options.body === undefined
      ? undefined
      : typeof options.body === 'string'
        ? options.body
        : JSON.stringify(options.body);
  return requestWithBody(
    connection.baseUrl,
    connection.token,
    path,
    {
      method: options.method ?? 'POST',
      body,
      contentType: body === undefined ? undefined : 'application/json',
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      auth: true,
    },
    async (response, signal) => {
      if (!response.ok) throw await readError(response, path, signal);
      const bytes = new Uint8Array(await untilAborted(response.arrayBuffer(), signal));
      return {
        bytes,
        filename: filenameFromDisposition(response.headers.get('content-disposition'), ''),
        digest: response.headers.get('x-studio-digest'),
        designId: response.headers.get('x-studio-design-id'),
        artifactKind: response.headers.get('x-studio-artifact-kind'),
        handoff: response.headers.get('x-studio-handoff'),
        contentType: response.headers.get('content-type'),
      };
    },
  );
}

/**
 * A raw-body request (STEP import). The body is the file itself and the route
 * has its own ceiling, so no JSON envelope is involved.
 */
export async function apiUploadBytes(
  path: string,
  bytes: Uint8Array,
  contentType: string,
  options: {
    signal?: AbortSignal | undefined;
    timeoutMs: number;
    parse?: (value: unknown) => unknown;
  },
): Promise<unknown> {
  const connection = getConnection();
  if (!connection) {
    throw new ApiError({
      kind: 'not_connected',
      code: 'not_connected',
      message: 'the backend connection is not set',
      path,
    });
  }
  const body = new Uint8Array(bytes);
  return requestWithBody(
    connection.baseUrl,
    connection.token,
    path,
    {
      method: 'POST',
      body,
      contentType,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      auth: true,
    },
    async (response, signal) => {
      if (!response.ok) throw await readError(response, path, signal);
      const value = await readJson(response, path, signal);
      if (!options.parse) return value;
      try {
        return options.parse(value);
      } catch (error) {
        throw malformed(path, error);
      }
    },
  );
}

/** Build a query string, dropping absent values. */
export function queryString(values: Record<string, string | number | boolean | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text.length > 0 ? `?${text}` : '';
}

/** Narrow an unknown catch value into a displayable message. */
export function errorKind(error: unknown): ApiErrorKind | 'unknown' {
  return error instanceof ApiError ? error.kind : 'unknown';
}
