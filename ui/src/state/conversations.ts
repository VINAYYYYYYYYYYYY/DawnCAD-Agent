/**
 * The local conversation store (SPEC §11 gap 2).
 *
 * Conversations, messages and drafts live in IndexedDB on this device. When
 * **Local history** is off the store is memory-only for the session and a
 * banner says so. No backend route exists for conversations.
 */

import { create } from 'zustand';

import { getConnection } from '../api/connection';
import {
  clearBackendConversations,
  deleteBackendConversation,
  listBackendConversations,
  saveBackendConversation,
} from '../api/state';
import { formatTimestamp, formatUsage, truncate } from '../lib/format';
import { newId } from '../lib/ids';
import { nowIso, dayBucket, relativeTime } from '../lib/time';
import type { DayBucket } from '../lib/time';
import type {
  CalcResult,
  ChatUsage,
  ClarificationSpec,
  DesignResult,
  Suggestion,
  MissingPart,
} from '../api/types';
import {
  clearConversations as clearStored,
  deleteConversation as deleteStored,
  readAllConversations,
  writeConversation,
} from './persistence';
import { usePreferences } from './preferences';

export type MessageRole = 'user' | 'assistant' | 'system';

export interface ChatMessage {
  id: string;
  role: MessageRole;
  text: string;
  createdAt: string;
  provider: string | null;
  model: string | null;
  usage: ChatUsage | null;
  designId: string | null;
  /** The measured wall time of the turn, when the UI observed one. */
  elapsedMs: number | null;
  cancelled: boolean;
  /** The backend's `offline` flag for this turn, when it reported one. */
  offline?: boolean | null;
  /** The user row this assistant response answers, including older-turn retries. */
  suggestions?: Suggestion[];
  missingParts?: MissingPart[];
  dismissedSuggestions?: number[];
  clarification?: ClarificationSpec;
  clarificationResolved?: boolean;
  replyToMessageId?: string;
  calculations?: CalcResult[];
}

export interface ConversationDesignRef {
  id: string;
  label: string;
  verified: boolean;
  failedChecks: number;
}

export interface ConversationRecord {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  pinned: boolean;
  provider: string | null;
  model: string | null;
  cadProvider: string | null;
  messages: ChatMessage[];
  draft: string;
  /** The client-side lineage, oldest first (SPEC §11 gap 11). */
  designIds: string[];
  latestDesign: ConversationDesignRef | null;
  panelOpen: boolean;
}

export interface NewMessageInput {
  role: MessageRole;
  text: string;
  provider?: string | null;
  model?: string | null;
  usage?: ChatUsage | null;
  designId?: string | null;
  elapsedMs?: number | null;
  cancelled?: boolean;
  offline?: boolean | null;
  suggestions?: Suggestion[];
  missingParts?: MissingPart[];
  dismissedSuggestions?: number[];
  clarification?: ClarificationSpec;
  clarificationResolved?: boolean;
  replyToMessageId?: string;
  calculations?: CalcResult[];
}

export const EMPTY_TITLE = 'New chat';
export const MAX_MESSAGES_PER_CONVERSATION = 2_000;

function newMessage(input: NewMessageInput): ChatMessage {
  return {
    id: newId(),
    role: input.role,
    text: input.text,
    createdAt: nowIso(),
    provider: input.provider ?? null,
    model: input.model ?? null,
    usage: input.usage ?? null,
    designId: input.designId ?? null,
    elapsedMs: input.elapsedMs ?? null,
    cancelled: input.cancelled ?? false,
    offline: input.offline ?? null,
    ...(input.suggestions ? { suggestions: input.suggestions } : {}),
    ...(input.missingParts ? { missingParts: input.missingParts } : {}),
    ...(input.clarification ? { clarification: input.clarification } : {}),
    ...(input.clarificationResolved ? { clarificationResolved: input.clarificationResolved } : {}),
    ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
    ...(input.calculations ? { calculations: input.calculations } : {}),
  };
}

/** A fresh, empty conversation: no title, no provider, no CAD target. */
export function newConversationRecord(): ConversationRecord {
  const timestamp = nowIso();
  return {
    id: newId(),
    title: '',
    createdAt: timestamp,
    updatedAt: timestamp,
    pinned: false,
    provider: null,
    model: null,
    cadProvider: null,
    messages: [],
    draft: '',
    designIds: [],
    latestDesign: null,
    panelOpen: false,
  };
}

export interface ConversationsState {
  items: ConversationRecord[];
  activeId: string | null;
  loaded: boolean;
  loading: boolean;
  storageError: string | null;
  load(): Promise<void>;
  create(): ConversationRecord;
  rename(id: string, title: string): boolean;
  togglePin(id: string): void;
  remove(id: string): void;
  clearAll(): Promise<void>;
  setActive(id: string | null): void;
  addMessage(id: string, input: NewMessageInput): ChatMessage | null;
  dismissSuggestion(id: string, messageId: string, index: number): void;
  markClarificationResolved(id: string, messageId: string): void;
  setDraft(id: string, draft: string): void;
  setProviderModel(id: string, provider: string | null, model: string | null): void;
  setCadProvider(id: string, cadProvider: string | null): void;
  appendDesign(id: string, design: DesignResult): void;
  setPanelOpen(id: string, open: boolean): void;
  touch(id: string): void;
  syncLocalHistory(enabled: boolean): Promise<void>;
}

function reportStorageWriteError(error: unknown): void {
  useConversations.setState({
    storageError: `History could not be written: ${
      error instanceof Error ? error.message : String(error)
    }`,
  });
}

function persist(record: ConversationRecord): void {
  if (!usePreferences.getState().localHistory) return;
  if (getConnection() !== null) {
    // Backend SQLite is the durable copy; IndexedDB stays a best-effort cache.
    // Older backends (404) and offline test mocks fall back to IndexedDB only.
    const backend = saveBackendConversation(record);
    const cache = writeConversation(record).catch((cacheError: unknown) => {
      void backend.catch(() => {
        reportStorageWriteError(cacheError);
      });
    });
    void backend.catch(() => undefined);
    void cache;
    return;
  }
  void writeConversation(record).catch(reportStorageWriteError);
}

let draftPersistTimer: ReturnType<typeof setTimeout> | null = null;

/** SPEC §5.4: drafts are written 400 ms after the last keystroke. */
export const DRAFT_PERSIST_MS = 400;

function byUpdatedDesc(left: ConversationRecord, right: ConversationRecord): number {
  return right.updatedAt.localeCompare(left.updatedAt);
}

function replace(
  items: ConversationRecord[],
  id: string,
  update: (record: ConversationRecord) => ConversationRecord,
): ConversationRecord[] {
  return items.map((record) => (record.id === id ? update(record) : record));
}

export const useConversations = create<ConversationsState>()((set, get) => ({
  items: [],
  activeId: null,
  loaded: false,
  loading: false,
  storageError: null,

  load: async () => {
    if (get().loading) return;
    set({ loading: true });
    const localHistory = usePreferences.getState().localHistory;
    if (!localHistory) {
      set({ items: [], activeId: null, loaded: true, loading: false, storageError: null });
      return;
    }
    if (getConnection() !== null) {
      try {
        const response = await listBackendConversations();
        const backendItems = response.conversations
          .filter((record) => typeof record.id === 'string')
          .sort(byUpdatedDesc);
        let localItems: ConversationRecord[] = [];
        try {
          const stored = await readAllConversations<ConversationRecord>();
          localItems = stored
            .filter((record) => typeof record.id === 'string')
            .sort(byUpdatedDesc);
        } catch {
          /* the local cache is optional once backend SQLite is reachable */
        }
        const known = new Set(backendItems.map((item) => item.id));
        const missing = localItems.filter((item) => !known.has(item.id));
        if (missing.length > 0) {
          await Promise.all(
            missing.map(async (record) => {
              try {
                await saveBackendConversation(record);
              } catch {
                /* keep the local record visible; retry on a later persist */
              }
            }),
          );
        }
        const merged = [...backendItems, ...missing].sort(byUpdatedDesc);
        set({
          items: merged,
          activeId: merged[0]?.id ?? null,
          loaded: true,
          loading: false,
          storageError: null,
        });
        return;
      } catch {
        // 404, not_connected, network or older backend: fall back to IndexedDB.
      }
    }
    try {
      const stored = await readAllConversations<ConversationRecord>();
      const items = stored
        .filter((record) => typeof record.id === 'string')
        .sort(byUpdatedDesc);
      set({
        items,
        activeId: items[0]?.id ?? null,
        loaded: true,
        loading: false,
        storageError: null,
      });
    } catch (error) {
      set({
        items: [],
        activeId: null,
        loaded: true,
        loading: false,
        storageError: `History could not be read. New messages will not be saved. ${
          error instanceof Error ? error.message : ''
        }`.trim(),
      });
    }
  },

  create: () => {
    const record = newConversationRecord();
    set((state) => ({ items: [record, ...state.items], activeId: record.id }));
    persist(record);
    return record;
  },

  rename: (id, title) => {
    const clean = title.trim().slice(0, 120);
    if (clean.length === 0) return false;
    let changed: ConversationRecord | null = null;
    set((state) => ({
      items: replace(state.items, id, (record) => {
        changed = { ...record, title: clean };
        return changed;
      }),
    }));
    if (changed) persist(changed);
    return changed !== null;
  },

  togglePin: (id) => {
    let changed: ConversationRecord | null = null;
    set((state) => ({
      items: replace(state.items, id, (record) => {
        changed = { ...record, pinned: !record.pinned };
        return changed;
      }),
    }));
    if (changed) persist(changed);
  },

  remove: (id) => {
    set((state) => {
      const items = state.items.filter((record) => record.id !== id);
      const activeId =
        state.activeId === id ? (items[0]?.id ?? null) : state.activeId;
      return { items, activeId };
    });
    if (getConnection() !== null) {
      void deleteBackendConversation(id).catch(() => undefined);
    }
    if (usePreferences.getState().localHistory) {
      void deleteStored(id).catch((error: unknown) => {
        set({
          storageError: `History could not be written: ${
            error instanceof Error ? error.message : String(error)
          }`,
        });
      });
    }
  },

  clearAll: async () => {
    set({ items: [], activeId: null });
    if (getConnection() !== null) {
      try {
        await clearBackendConversations();
      } catch {
        /* older backend or disconnected mock: still clear the local cache */
      }
    }
    if (!usePreferences.getState().localHistory) return;
    try {
      await clearStored();
    } catch (error) {
      set({
        storageError: `History could not be cleared: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
  },

  setActive: (id) => set({ activeId: id }),

  addMessage: (id, input) => {
    const message = newMessage(input);
    const timestamp = nowIso();
    let changed: ConversationRecord | null = null;
    set((state) => ({
      items: replace(state.items, id, (record) => {
        const messages = [...record.messages, message].slice(-MAX_MESSAGES_PER_CONVERSATION);
        const seedsTitle =
          record.title.trim().length === 0 &&
          input.role === 'user' &&
          input.text.trim().length > 0;
        changed = {
          ...record,
          messages,
          title: seedsTitle ? truncate(input.text.trim(), 60) : record.title,
          updatedAt: timestamp,
          provider: input.provider ?? record.provider,
          model: input.model ?? record.model,
        };
        return changed;
      }),
    }));
    if (changed) persist(changed);
    return changed ? message : null;
  },

  dismissSuggestion: (id, messageId, index) => {
    let changed: ConversationRecord | null = null;
    set((state) => ({ items: replace(state.items, id, (record) => {
      changed = { ...record, messages: record.messages.map((message) => message.id === messageId ? { ...message, dismissedSuggestions: [...(message.dismissedSuggestions ?? []), index] } : message) };
      return changed;
    }) }));
    if (changed) persist(changed);
  },

  markClarificationResolved: (id, messageId) => {
    let changed: ConversationRecord | null = null;
    set((state) => ({ items: replace(state.items, id, (record) => {
      changed = { ...record, messages: record.messages.map((message) => message.id === messageId ? { ...message, clarificationResolved: true } : message) };
      return changed;
    }) }));
    if (changed) persist(changed);
  },

  setDraft: (id, draft) => {
    let changed = false;
    set((state) => ({
      items: replace(state.items, id, (record) => {
        if (record.draft === draft) return record;
        changed = true;
        return { ...record, draft };
      }),
    }));
    if (!changed) return;
    if (draftPersistTimer) clearTimeout(draftPersistTimer);
    draftPersistTimer = setTimeout(() => {
      const record = get().items.find((item) => item.id === id);
      if (record) persist(record);
    }, DRAFT_PERSIST_MS);
  },

  setProviderModel: (id, provider, model) => {
    let changed: ConversationRecord | null = null;
    set((state) => ({
      items: replace(state.items, id, (record) => {
        changed = { ...record, provider, model };
        return changed;
      }),
    }));
    if (changed) persist(changed);
  },

  setCadProvider: (id, cadProvider) => {
    let changed: ConversationRecord | null = null;
    set((state) => ({
      items: replace(state.items, id, (record) => {
        changed = { ...record, cadProvider };
        return changed;
      }),
    }));
    if (changed) persist(changed);
  },

  appendDesign: (id, design) => {
    const timestamp = nowIso();
    let changed: ConversationRecord | null = null;
    set((state) => ({
      items: replace(state.items, id, (record) => {
        const designIds = record.designIds.includes(design.design_id)
          ? record.designIds
          : [...record.designIds, design.design_id];
        changed = {
          ...record,
          designIds,
          latestDesign: {
            id: design.design_id,
            label: design.label,
            verified: design.verified,
            failedChecks: design.checks.filter((check) => check.status === 'failed').length,
          },
          // A conversation's first design opens the panel once; later
          // arrivals respect the user's choice.
          panelOpen: record.designIds.length === 0 ? true : record.panelOpen,
          updatedAt: timestamp,
        };
        return changed;
      }),
    }));
    if (changed) persist(changed);
  },

  setPanelOpen: (id, open) => {
    let changed: ConversationRecord | null = null;
    set((state) => ({
      items: replace(state.items, id, (record) => {
        changed = { ...record, panelOpen: open };
        return changed;
      }),
    }));
    if (changed) persist(changed);
  },

  touch: (id) => {
    const timestamp = nowIso();
    let changed: ConversationRecord | null = null;
    set((state) => ({
      items: replace(state.items, id, (record) => {
        changed = { ...record, updatedAt: timestamp };
        return changed;
      }),
    }));
    if (changed) persist(changed);
  },

  syncLocalHistory: async (enabled) => {
    if (!enabled) return;
    const items = get().items;
    if (getConnection() !== null) {
      const backendResults = await Promise.allSettled(
        items.map((record) => saveBackendConversation(record)),
      );
      try {
        for (const record of items) await writeConversation(record);
        set({ storageError: null });
      } catch (error) {
        if (backendResults.every((result) => result.status === 'rejected')) {
          reportStorageWriteError(error);
        }
      }
      return;
    }
    try {
      for (const record of items) await writeConversation(record);
      set({ storageError: null });
    } catch (error) {
      set({
        storageError: `History could not be written: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
  },
}));

/* ------------------------------------------------------------- pure helpers */

export interface ConversationGroup {
  key: 'pinned' | DayBucket;
  label: string;
  items: ConversationRecord[];
}

const GROUP_LABELS: Record<ConversationGroup['key'], string> = {
  pinned: 'Pinned',
  today: 'Today',
  yesterday: 'Yesterday',
  previous7: 'Previous 7 days',
  earlier: 'Earlier',
};

/**
 * Pinned first, then Today / Yesterday / Previous 7 days / Earlier. A pinned
 * conversation is not repeated in its date group (SPEC §5.2).
 */
export function groupConversations(
  items: readonly ConversationRecord[],
  now: Date,
): ConversationGroup[] {
  const pinned = items.filter((item) => item.pinned).sort(byUpdatedDesc);
  const dated = items.filter((item) => !item.pinned);
  const buckets = new Map<DayBucket, ConversationRecord[]>();
  for (const item of dated) {
    const bucket = dayBucket(item.updatedAt, now) ?? 'earlier';
    const list = buckets.get(bucket) ?? [];
    list.push(item);
    buckets.set(bucket, list);
  }
  const groups: ConversationGroup[] = [];
  if (pinned.length > 0) {
    groups.push({ key: 'pinned', label: GROUP_LABELS.pinned, items: pinned });
  }
  for (const key of ['today', 'yesterday', 'previous7', 'earlier'] as const) {
    const list = buckets.get(key);
    if (list && list.length > 0) {
      groups.push({ key, label: GROUP_LABELS[key], items: list.sort(byUpdatedDesc) });
    }
  }
  return groups;
}

/** Case-insensitive substring over title, preview and design label. */
export function searchConversations(
  items: readonly ConversationRecord[],
  query: string,
): ConversationRecord[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...items];
  return items.filter((item) => {
    if (item.title.toLowerCase().includes(needle)) return true;
    const last = item.messages[item.messages.length - 1];
    if (last && last.text.toLowerCase().includes(needle)) return true;
    if (item.latestDesign && item.latestDesign.label.toLowerCase().includes(needle)) {
      return true;
    }
    return false;
  });
}

/** The second line of a sidebar row: provider, model and relative time. */
export function conversationMeta(item: ConversationRecord, now: Date): string {
  const facts = [item.provider, item.model, relativeTime(item.updatedAt, now)];
  return facts.filter((value): value is string => Boolean(value)).join(' · ');
}

/** The last message, shortened for a search result or preview. */
export function conversationPreview(item: ConversationRecord): string {
  const last = item.messages[item.messages.length - 1];
  if (!last) return item.draft ? truncate(item.draft, 80) : '';
  return truncate(last.text.replace(/\s+/g, ' ').trim(), 80);
}

/** A Markdown transcript of the local conversation. */
export function transcriptMarkdown(item: ConversationRecord): string {
  const lines: string[] = [];
  const title = item.title.trim() || 'Untitled conversation';
  lines.push(`# ${title}`, '');
  lines.push(`_Dawn CAD transcript · exported ${new Date().toISOString()}_`, '');
  if (item.latestDesign) {
    lines.push(
      `Design: ${item.latestDesign.label} · ${item.latestDesign.id}`,
      '',
    );
  }
  for (const message of item.messages) {
    const who =
      message.role === 'user' ? 'You' : message.role === 'assistant' ? 'Dawn CAD' : 'Notice';
    const facts = [
      formatTimestamp(message.createdAt),
      message.provider,
      message.model,
      message.usage ? formatUsage(message.usage) : null,
      message.designId ? `design ${message.designId}` : null,
      message.cancelled ? 'cancelled' : null,
    ].filter((value): value is string => Boolean(value));
    lines.push(`## ${who}${facts.length > 0 ? ` · ${facts.join(' · ')}` : ''}`, '');
    lines.push(message.text, '');
  }
  return lines.join('\n');
}
