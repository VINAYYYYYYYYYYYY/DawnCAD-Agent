/**
 * Session state: the connection, health polling and the boot phases
 * (SPEC §4.6, §7.10, §11 gap 14).
 *
 * Health is polled every 10 s while connected and every 2 s while
 * disconnected. A 401 anywhere marks the session restarted and never retries
 * with the old token.
 */

import { create } from 'zustand';

import { onUnauthorized } from '../api/client';
import {
  clearConnection,
  getConnection,
  pageOrigin,
  resolveBridgeConnection,
  setConnection,
  validateConnection,
} from '../api/connection';
import type { Connection } from '../api/connection';
import { formatApiError, isUnauthorized } from '../api/errors';
import { getHealth } from '../api/health';
import type { HealthResponse } from '../api/types';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'reconnecting';

export type BootPhase = 'starting' | 'needs-token' | 'connecting' | 'slow' | 'error' | 'ready';

export const IDLE_POLL_MS = 10_000;
export const DISCONNECTED_POLL_MS = 2_000;
export const SLOW_BOOT_MS = 5_000;
export const BOOT_DEADLINE_MS = 15_000;

export interface SessionState {
  connection: Connection | null;
  health: HealthResponse | null;
  status: ConnectionStatus;
  boot: BootPhase;
  bootError: string | null;
  healthError: string | null;
  authLost: boolean;
  bridgeAvailable: boolean;
  inFlight: number;
  inFlightConversationId: string | null;
  lastHealthAt: number | null;
  start(): Promise<void>;
  connect(connection: Connection): Promise<boolean>;
  connectWithToken(baseUrl: string, token: string): Promise<boolean>;
  retry(): Promise<void>;
  disconnect(): void;
  reconnect(): Promise<void>;
  refreshHealth(): Promise<void>;
  markUnauthorized(): void;
  beginTurn(conversationId: string): void;
  endTurn(): void;
  setBoot(phase: BootPhase, error?: string | null): void;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export const useSession = create<SessionState>()((set, get) => ({
  connection: null,
  health: null,
  status: 'disconnected',
  boot: 'starting',
  bootError: null,
  healthError: null,
  authLost: false,
  bridgeAvailable: false,
  inFlight: 0,
  inFlightConversationId: null,
  lastHealthAt: null,

  start: async () => {
    set({
      boot: 'connecting',
      status: 'connecting',
      bootError: null,
      authLost: false,
    });
    let bridge: Connection | null = null;
    try {
      bridge = await resolveBridgeConnection();
    } catch (error) {
      set({
        boot: 'error',
        bootError:
          error instanceof Error
            ? error.message
            : 'The desktop shell did not return a connection.',
        status: 'disconnected',
      });
      return;
    }
    if (bridge) {
      set({ bridgeAvailable: true, connection: bridge });
      await attemptBoot(bridge, set, get);
      return;
    }
    set({ bridgeAvailable: false });
    if (!pageOrigin()) {
      set({
        boot: 'error',
        bootError: 'This page is not served from the local backend.',
        status: 'disconnected',
      });
      return;
    }
    set({ boot: 'needs-token', status: 'disconnected' });
  },

  connect: async (connection) => {
    const validated = setConnection(connection);
    set({
      connection: validated,
      boot: 'connecting',
      status: 'connecting',
      bootError: null,
      authLost: false,
    });
    return attemptBoot(validated, set, get);
  },

  connectWithToken: async (baseUrl, token) => {
    try {
      const validated = validateConnection({ baseUrl, token });
      return await get().connect(validated);
    } catch (error) {
      set({ bootError: formatApiError(error), boot: 'needs-token' });
      return false;
    }
  },

  retry: async () => {
    const connection = get().connection;
    if (connection) {
      set({ boot: 'connecting', status: 'connecting', bootError: null });
      await attemptBoot(connection, set, get);
      return;
    }
    await get().start();
  },

  disconnect: () => {
    clearConnection();
    set({
      connection: null,
      health: null,
      status: 'disconnected',
      boot: 'needs-token',
      bootError: 'Disconnected. Paste the session token to reconnect.',
      healthError: null,
      authLost: false,
    });
  },

  reconnect: async () => {
    const connection = get().connection ?? getConnection();
    if (connection) {
      set({ boot: 'connecting', status: 'connecting', bootError: null });
      await attemptBoot(connection, set, get);
      return;
    }
    clearConnection();
    set({
      connection: null,
      health: null,
      status: 'disconnected',
      boot: 'needs-token',
      bootError: null,
    });
  },

  refreshHealth: async () => {
    if (!getConnection()) return;
    try {
      const health = await getHealth();
      const now = Date.now();
      set({
        health,
        status: 'connected',
        healthError: null,
        lastHealthAt: now,
        connection: getConnection(),
      });
    } catch (error) {
      if (isUnauthorized(error)) {
        get().markUnauthorized();
        return;
      }
      set({
        health: null,
        status: 'disconnected',
        healthError: formatApiError(error),
      });
    }
  },

  markUnauthorized: () => {
    clearConnection();
    set({
      connection: null,
      health: null,
      status: 'disconnected',
      boot: 'needs-token',
      bootError: 'The backend restarted and this session\u2019s token is no longer valid.',
      authLost: true,
    });
  },

  beginTurn: (conversationId) =>
    set((state) => ({
      inFlight: state.inFlight + 1,
      inFlightConversationId: conversationId,
    })),

  endTurn: () =>
    set((state) => ({
      inFlight: Math.max(0, state.inFlight - 1),
      inFlightConversationId: state.inFlight > 1 ? state.inFlightConversationId : null,
    })),

  setBoot: (phase, error = null) => set({ boot: phase, bootError: error }),
}));

type SetState = (partial: Partial<SessionState>) => void;
type GetState = () => SessionState;

/**
 * Try the health route until it answers, for at most 15 s. The phase turns
 * `slow` at 5 s and `error` at 15 s, exactly as the boot card says.
 */
async function attemptBoot(
  connection: Connection,
  set: SetState,
  get: GetState,
): Promise<boolean> {
  const startedAt = Date.now();
  let lastError: string | null = null;
  let slowTimer: ReturnType<typeof setTimeout> | null = null;
  slowTimer = setTimeout(() => {
    if (get().boot === 'connecting') set({ boot: 'slow' });
  }, SLOW_BOOT_MS);
  try {
    for (;;) {
      try {
        const health = await getHealth();
        const now = Date.now();
        set({
          connection: getConnection() ?? connection,
          health,
          status: 'connected',
          boot: 'ready',
          bootError: null,
          healthError: null,
          lastHealthAt: now,
          authLost: false,
        });
        return true;
      } catch (error) {
        lastError = formatApiError(error);
        if (isUnauthorized(error)) {
          get().markUnauthorized();
          return false;
        }
        if (Date.now() - startedAt >= BOOT_DEADLINE_MS) {
          set({
            boot: 'error',
            bootError: lastError,
            status: 'disconnected',
            health: null,
          });
          return false;
        }
        await delay(1_000);
      }
    }
  } finally {
    if (slowTimer) clearTimeout(slowTimer);
  }
}

/* ----------------------------------------------------------- health poller */

let pollerTimer: ReturnType<typeof setTimeout> | null = null;
let pollerStarted = false;

function scheduleHealth(delayMs: number): void {
  if (pollerTimer) clearTimeout(pollerTimer);
  pollerTimer = setTimeout(() => {
    void healthTick();
  }, delayMs);
}

async function healthTick(): Promise<void> {
  if (!pollerStarted) return;
  const state = useSession.getState();
  if (state.connection) await state.refreshHealth();
  if (!pollerStarted) return;
  const next = useSession.getState();
  scheduleHealth(next.status === 'connected' ? IDLE_POLL_MS : DISCONNECTED_POLL_MS);
}

/** Start the one health poller. Safe to call more than once. */
export function startHealthPoller(): void {
  if (pollerStarted) return;
  pollerStarted = true;
  scheduleHealth(1_000);
}

export function stopHealthPoller(): void {
  pollerStarted = false;
  if (pollerTimer) {
    clearTimeout(pollerTimer);
    pollerTimer = null;
  }
}

let unauthorizedInstalled = false;

/** Route every 401 into the restart state (SPEC §7.10). */
export function installUnauthorizedHandler(): void {
  if (unauthorizedInstalled) return;
  unauthorizedInstalled = true;
  onUnauthorized(() => {
    useSession.getState().markUnauthorized();
  });
}

/** The full boot path: resolve the connection, boot, poll. */
export async function startSession(): Promise<void> {
  installUnauthorizedHandler();
  startHealthPoller();
  await useSession.getState().start();
}
