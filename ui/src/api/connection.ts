/**
 * The backend connection: a base URL plus the bearer token, held in memory
 * only (SPEC §1 rule 4, §10.2).
 *
 * Sources, in order:
 * 1. the desktop shell bridge `window.dawncad.getConnection()`, which exposes only
 *    `{ baseUrl, token }`;
 * 2. the same-origin page, where the user pastes the token into the boot card.
 *
 * Nothing here writes the token to storage, the DOM, a URL or a log.
 */

export interface Connection {
  /** The backend origin, e.g. `http://127.0.0.1:8765`. */
  readonly baseUrl: string;
  /** 16–128 characters; never persisted. */
  readonly token: string;
}

/**
 * The bounded, scrubbed tail of the shell-owned backend log (SPEC §11 gap 4).
 * Reading it is the only log capability: there is no path, write or clear
 * call, and the bytes stay in memory.
 */
export interface BackendLogSnapshot {
  /** The last `<= maxBytes` of the current backend log, with secrets scrubbed. */
  text: string;
  /** UTF-8 bytes in `text`. */
  bytes: number;
  /** `text` starts after the beginning of the file. */
  truncated: boolean;
  /** The cap the shell applied (256 KiB in the desktop shell). */
  maxBytes: number;
}

export interface DawnCadBridge {
  getConnection(): Connection | null | Promise<Connection | null>;
  /** Optional: a plain browser build has no backend log to read. */
  getBackendLog?(): Promise<BackendLogSnapshot>;
}

declare global {
  interface Window {
    dawncad?: DawnCadBridge;
  }
}

export class ConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConnectionError';
  }
}

export const MIN_TOKEN_LENGTH = 16;
export const MAX_TOKEN_LENGTH = 128;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

/** Loopback only: the backend refuses any other Host. */
export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname);
}

/** Normalise an http(s) loopback origin, or throw. */
export function normalizeBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConnectionError('the base URL is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConnectionError('the base URL must use http or https');
  }
  if (!isLoopbackHost(url.hostname)) {
    throw new ConnectionError('the base URL must be a loopback origin');
  }
  if (url.search || url.hash) {
    throw new ConnectionError('the base URL must not carry a query or a fragment');
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${pathname}`;
}

export function validateToken(value: string): string {
  const token = value.trim();
  if (token.length < MIN_TOKEN_LENGTH || token.length > MAX_TOKEN_LENGTH) {
    throw new ConnectionError(
      `the token must be between ${MIN_TOKEN_LENGTH} and ${MAX_TOKEN_LENGTH} characters`,
    );
  }
  if (/\s/.test(token)) {
    throw new ConnectionError('the token must not contain whitespace');
  }
  return token;
}

/** Validate an untrusted connection object. */
export function validateConnection(value: unknown): Connection {
  if (typeof value !== 'object' || value === null) {
    throw new ConnectionError('the connection is malformed');
  }
  const record = value as Record<string, unknown>;
  if (typeof record['baseUrl'] !== 'string' || typeof record['token'] !== 'string') {
    throw new ConnectionError('the connection is malformed');
  }
  return {
    baseUrl: normalizeBaseUrl(record['baseUrl']),
    token: validateToken(record['token']),
  };
}

let current: Connection | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** The in-memory connection, or null before the boot card resolved one. */
export function getConnection(): Connection | null {
  return current;
}

/** Store a validated connection for this session. */
export function setConnection(connection: Connection): Connection {
  const validated = validateConnection(connection);
  current = validated;
  notify();
  return validated;
}

/** Drop the token and the base URL (Disconnect, or a backend restart). */
export function clearConnection(): void {
  current = null;
  notify();
}

export function subscribeConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The same-origin page's base URL, when the page is served over loopback. */
export function pageOrigin(): string | null {
  if (typeof window === 'undefined' || !window.location) return null;
  try {
    const origin = window.location.origin;
    if (!origin || origin === 'null') return null;
    const normalized = normalizeBaseUrl(origin);
    return new URL(normalized).origin;
  } catch {
    return null;
  }
}

/**
 * Ask the desktop shell for its connection. Absent bridge in a plain browser,
 * which is the documented paste-the-token path.
 */
export async function resolveBridgeConnection(): Promise<Connection | null> {
  if (typeof window === 'undefined' || !window.dawncad) return null;
  const bridge = window.dawncad;
  try {
    const value = await bridge.getConnection();
    if (value === null || value === undefined) return null;
    return setConnection(validateConnection(value));
  } catch (error) {
    throw new ConnectionError(
      error instanceof Error ? error.message : 'the desktop shell returned no connection',
    );
  }
}
