/**
 * The design store: the last 32 `DesignResult` objects of the session, the
 * per-conversation design index and the client-side lineage (SPEC §11 gap 11,
 * §12).
 *
 * The backend exposes no `GET /design/{id}`; an evicted design is `missing`
 * and the panel says so honestly instead of pretending to reload it.
 */

import { create } from 'zustand';

import type { DesignResult } from '../api/types';

export const DESIGN_CACHE_LIMIT = 32;

export interface DesignsState {
  byId: Record<string, DesignResult>;
  /** Least recently used first. */
  lru: string[];
  /** conversation id → design ids, oldest first. */
  index: Record<string, string[]>;
  /** Design ids the backend answered 404 for. */
  gone: Record<string, true>;
  /** How many distinct designs this session has received. */
  sessionDesignCount: number;
  put(design: DesignResult, conversationId?: string | null): void;
  get(designId: string): DesignResult | undefined;
  touch(designId: string): void;
  markGone(designId: string): void;
  forgetConversation(conversationId: string): void;
  clear(): void;
}

export const useDesigns = create<DesignsState>()((set, get) => ({
  byId: {},
  lru: [],
  index: {},
  gone: {},
  sessionDesignCount: 0,

  put: (design, conversationId = null) => {
    const id = design.design_id;
    set((state) => {
      const existed = state.byId[id] !== undefined;
      const byId = { ...state.byId, [id]: design };
      const lru = [...state.lru.filter((entry) => entry !== id), id];
      const evicted = lru.length > DESIGN_CACHE_LIMIT ? lru.shift() : undefined;
      if (evicted && evicted !== id) delete byId[evicted];
      const index = { ...state.index };
      if (conversationId) {
        const ids = index[conversationId] ?? [];
        index[conversationId] = ids.includes(id) ? ids : [...ids, id];
      }
      const gone = { ...state.gone };
      delete gone[id];
      return {
        byId,
        lru,
        index,
        gone,
        sessionDesignCount: existed ? state.sessionDesignCount : state.sessionDesignCount + 1,
      };
    });
  },

  get: (designId) => get().byId[designId],

  touch: (designId) => {
    set((state) => {
      if (!state.byId[designId]) return state;
      return { lru: [...state.lru.filter((entry) => entry !== designId), designId] };
    });
  },

  markGone: (designId) => {
    set((state) => ({ gone: { ...state.gone, [designId]: true } }));
  },

  forgetConversation: (conversationId) => {
    set((state) => {
      const index = { ...state.index };
      delete index[conversationId];
      return { index };
    });
  },

  clear: () => set({ byId: {}, lru: [], index: {}, gone: {}, sessionDesignCount: 0 }),
}));

/** Whether a design id is known but no longer held in the session cache. */
export function isDesignMissing(state: DesignsState, designId: string): boolean {
  return state.gone[designId] === true || state.byId[designId] === undefined;
}

/** The lineage of one conversation, oldest first. */
export function conversationDesignIds(
  state: DesignsState,
  conversationId: string | null,
): string[] {
  if (!conversationId) return [];
  return state.index[conversationId] ?? [];
}
