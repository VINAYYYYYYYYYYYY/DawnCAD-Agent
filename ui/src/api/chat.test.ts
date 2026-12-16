import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { onUnauthorized } from './client';
import { sendChat } from './chat';
import type { ChatRequest, ChatResponse } from './types';
import { clearConnection, setConnection } from './connection';

const RESPONSE: ChatResponse = {
  text: 'Hello engineer!',
  provider: 'openai',
  model: 'gpt-4o-mini',
  offline: false,
  design: null,
  usage: { input_tokens: 5, output_tokens: 3 },
};

const REQUEST: ChatRequest = {
  provider: 'openai',
  model: 'gpt-4o-mini',
  prompt: 'Say hello',
  allow_remote: true,
};

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function sseResponse(text: string, chunkSize = 17): Response {
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let index = 0; index < bytes.length; index += chunkSize) {
        controller.enqueue(bytes.slice(index, index + chunkSize));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

beforeEach(() => {
  setConnection({ baseUrl: 'http://127.0.0.1:8765', token: 'x'.repeat(24) });
});

afterEach(() => {
  clearConnection();
  vi.unstubAllGlobals();
});

describe('sendChat', () => {
  it('keeps the plain JSON path unchanged when no streaming callback is supplied', async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      json(RESPONSE),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendChat(REQUEST);
    expect(result).toEqual(RESPONSE);
    const requestInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((requestInit.headers as Headers).get('accept')).toBe('application/json');
    expect(JSON.parse(String(requestInit.body))).toEqual(REQUEST);
    expect(requestInit.method).toBe('POST');
  });

  it('consumes SSE reasoning, stage, delta and done events across arbitrary chunks', async () => {
    const sse = [
      'event: reasoning\r\ndata: {"text":"Think"}\r\n\r\n',
      'event: stage\ndata: {"stage":"plan","done":0,"total":20,"part":null,"note":null}\n\n',
      'event: delta\ndata: {"text":"Hello "}\n\n',
      'event: delta\ndata: {"text":"engineer!"}\n\n',
      `event: done\ndata: ${JSON.stringify(RESPONSE)}\n\n`,
    ].join('');
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      sseResponse(sse),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onDelta = vi.fn();
    const onReasoning = vi.fn();
    const onStage = vi.fn();

    const result = await sendChat(REQUEST, { onDelta, onReasoning, onStage });

    expect(result).toEqual(RESPONSE);
    expect(onReasoning).toHaveBeenCalledWith('Think');
    expect(onDelta.mock.calls).toEqual([['Hello '], ['engineer!']]);
    expect(onStage).toHaveBeenCalledWith({
      stage: 'plan',
      done: 0,
      total: 20,
      part: null,
      note: null,
    });
    const requestInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((requestInit.headers as Headers).get('accept')).toBe(
      'text/event-stream, application/json',
    );
    expect(requestInit.method).toBe('POST');
    expect(JSON.parse(String(requestInit.body))).toEqual(REQUEST);
  });

  it('throws a typed ApiError for an SSE error event', async () => {
    const sse = `event: error\ndata: ${JSON.stringify({
      status: 429,
      error: { code: 'rate_limited', message: 'Too many requests', details: ['retry in 5 s'] },
    })}\n\n`;
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(sse)));

    await expect(sendChat(REQUEST, { onDelta: vi.fn() })).rejects.toMatchObject({
      kind: 'http',
      status: 429,
      code: 'rate_limited',
      message: 'Too many requests',
      details: ['retry in 5 s'],
    });
  });

  it('fires the unauthorized detector for a 401 SSE error event', async () => {
    const listener = vi.fn();
    const unsubscribe = onUnauthorized(listener);
    const sse = `event: error\ndata: ${JSON.stringify({
      status: 401,
      error: { code: 'unauthorized', message: 'token expired', details: [] },
    })}\n\n`;
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(sse)));
    try {
      await expect(sendChat(REQUEST, { onDelta: vi.fn() })).rejects.toMatchObject({
        kind: 'http',
        status: 401,
        code: 'unauthorized',
      });
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it('falls back to JSON when a streaming request receives application/json', async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      json(RESPONSE),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onDelta = vi.fn();
    const onStage = vi.fn();

    const result = await sendChat(REQUEST, { onDelta, onStage });

    expect(result).toEqual(RESPONSE);
    expect(onDelta).not.toHaveBeenCalled();
    expect(onStage).not.toHaveBeenCalled();
    const requestInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((requestInit.headers as Headers).get('accept')).toBe(
      'text/event-stream, application/json',
    );
  });

  it('rejects a stream that ends without a done event as malformed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => sseResponse('event: delta\ndata: {"text":"partial"}\n\n')),
    );
    await expect(sendChat(REQUEST, { onDelta: vi.fn() })).rejects.toMatchObject({
      kind: 'malformed',
      code: 'malformed_response',
    });
  });
});
