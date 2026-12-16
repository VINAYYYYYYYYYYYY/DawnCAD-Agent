/**
 * Backend SQLite persistence, preferences and storage accounting routes
 * (GET/PUT/DELETE `/api/studio/conversations`, `/api/studio/preferences`,
 * `/api/studio/storage` and `/api/studio/storage/prune`).
 *
 * Every request goes through `apiRequest` so the loopback guard, bearer token
 * and no-store fetch contract stay in one place (SPEC §12).
 */

import { BUDGETS, apiRequest, queryString } from './client';
import { ApiError } from './errors';
import {
  asArray,
  asObject,
  optionalNumber,
  requireBoolean,
  requireInteger,
  requireNumber,
  requireString,
  stringArray,
} from './validators';
import type { ConversationRecord } from '../state/conversations';

export interface StorageCategories {
  journal_bytes: number;
  artifacts_bytes: number;
  artifact_count: number;
  workspaces_bytes: number;
  plans_bytes: number;
  client_state_bytes: number;
  settings_bytes: number;
}

export interface StorageDesigns {
  total_recorded: number;
  active_workspace_designs: string[];
  default_keep_latest: number;
  prunable_artifacts: number;
  prunable_bytes: number;
}

export interface CredentialStoreStatus {
  mode: string;
  active_backend: string;
}

export interface StorageSnapshot {
  data_dir: string;
  total_bytes: number;
  quota_bytes: number | null;
  over_quota: boolean;
  categories: StorageCategories;
  designs: StorageDesigns;
  credential_store: CredentialStoreStatus;
}

export interface StoragePruneRequest {
  keep_latest?: number | undefined;
  pinned_design_ids?: string[] | undefined;
  dry_run?: boolean | undefined;
}

export interface StoragePruneResult {
  dry_run: boolean;
  keep_latest: number;
  removed_blobs: number;
  reclaimed_bytes: number;
  protected_designs: number;
  journal_chain_preserved: boolean;
  storage: StorageSnapshot;
}

export interface PreferencesEnvelope {
  preferences: Record<string, unknown>;
  updated_at: number | null;
}

export interface ConversationsListResponse {
  conversations: ConversationRecord[];
}

export interface SaveBackendPreferencesOptions {
  replace?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

const CONVERSATION_ID = /^[A-Za-z0-9._-]{1,64}$/;

function conversationPath(id: string): string {
  if (!CONVERSATION_ID.test(id)) {
    throw new ApiError({
      kind: 'invalid_request',
      code: 'invalid_conversation_id',
      message: 'conversation id must be 1 to 64 safe identifier characters',
      path: '/api/studio/conversations',
    });
  }
  return `/api/studio/conversations/${encodeURIComponent(id)}`;
}

function parseConversationRecord(value: unknown, path: string): ConversationRecord {
  const record = asObject(value, path);
  requireString(record, 'id', path);
  return record as unknown as ConversationRecord;
}

function parseConversationsList(value: unknown): ConversationsListResponse {
  const path = 'conversations';
  const record = asObject(value, path);
  return {
    conversations: asArray(record['conversations'], `${path}.conversations`).map(
      (entry, index) => parseConversationRecord(entry, `${path}.conversations[${index}]`),
    ),
  };
}

function parseDeletedFlag(value: unknown): { deleted: boolean } {
  const record = asObject(value, 'conversation_delete');
  return { deleted: requireBoolean(record, 'deleted', 'conversation_delete') };
}

function parseDeletedCount(value: unknown): { deleted: number } {
  const record = asObject(value, 'conversations_clear');
  return { deleted: requireInteger(record, 'deleted', 'conversations_clear') };
}

function parsePreferencesEnvelope(value: unknown): PreferencesEnvelope {
  const path = 'preferences';
  const record = asObject(value, path);
  const preferences = asObject(record['preferences'], `${path}.preferences`);
  return {
    preferences: { ...preferences },
    updated_at: optionalNumber(record, 'updated_at', path),
  };
}

function parseStorageSnapshot(value: unknown, path = 'storage'): StorageSnapshot {
  const record = asObject(value, path);
  const categories = asObject(record['categories'], `${path}.categories`);
  const designs = asObject(record['designs'], `${path}.designs`);
  const credentialStore = asObject(record['credential_store'], `${path}.credential_store`);
  return {
    data_dir: requireString(record, 'data_dir', path),
    total_bytes: requireNumber(record, 'total_bytes', path),
    quota_bytes: optionalNumber(record, 'quota_bytes', path),
    over_quota: requireBoolean(record, 'over_quota', path),
    categories: {
      journal_bytes: requireNumber(categories, 'journal_bytes', `${path}.categories`),
      artifacts_bytes: requireNumber(categories, 'artifacts_bytes', `${path}.categories`),
      artifact_count: requireInteger(categories, 'artifact_count', `${path}.categories`),
      workspaces_bytes: requireNumber(categories, 'workspaces_bytes', `${path}.categories`),
      plans_bytes: requireNumber(categories, 'plans_bytes', `${path}.categories`),
      client_state_bytes: requireNumber(categories, 'client_state_bytes', `${path}.categories`),
      settings_bytes: requireNumber(categories, 'settings_bytes', `${path}.categories`),
    },
    designs: {
      total_recorded: requireInteger(designs, 'total_recorded', `${path}.designs`),
      active_workspace_designs: stringArray(
        designs['active_workspace_designs'],
        `${path}.designs.active_workspace_designs`,
      ),
      default_keep_latest: requireInteger(designs, 'default_keep_latest', `${path}.designs`),
      prunable_artifacts: requireInteger(designs, 'prunable_artifacts', `${path}.designs`),
      prunable_bytes: requireNumber(designs, 'prunable_bytes', `${path}.designs`),
    },
    credential_store: {
      mode: requireString(credentialStore, 'mode', `${path}.credential_store`),
      active_backend: requireString(credentialStore, 'active_backend', `${path}.credential_store`),
    },
  };
}

function parseStoragePruneResult(value: unknown): StoragePruneResult {
  const path = 'storage_prune';
  const record = asObject(value, path);
  return {
    dry_run: requireBoolean(record, 'dry_run', path),
    keep_latest: requireInteger(record, 'keep_latest', path),
    removed_blobs: requireInteger(record, 'removed_blobs', path),
    reclaimed_bytes: requireNumber(record, 'reclaimed_bytes', path),
    protected_designs: requireInteger(record, 'protected_designs', path),
    journal_chain_preserved: requireBoolean(record, 'journal_chain_preserved', path),
    storage: parseStorageSnapshot(record['storage'], `${path}.storage`),
  };
}

/** `GET /api/studio/conversations` — conversations persisted in SQLite. */
export async function listBackendConversations(
  signal?: AbortSignal | undefined,
): Promise<ConversationsListResponse> {
  return apiRequest('/api/studio/conversations', {
    timeoutMs: BUDGETS.catalog,
    signal,
    parse: parseConversationsList,
  });
}

/** `PUT /api/studio/conversations/{id}` — upsert one conversation record. */
export async function saveBackendConversation(
  record: ConversationRecord,
  signal?: AbortSignal | undefined,
): Promise<ConversationRecord> {
  const path = conversationPath(record.id);
  return apiRequest(path, {
    method: 'PUT',
    body: record,
    timeoutMs: BUDGETS.boot,
    signal,
    parse: (value) => parseConversationRecord(value, 'conversation'),
  });
}

/** `DELETE /api/studio/conversations/{id}`. */
export async function deleteBackendConversation(
  id: string,
  signal?: AbortSignal | undefined,
): Promise<{ deleted: boolean }> {
  const path = conversationPath(id);
  return apiRequest(path, {
    method: 'DELETE',
    timeoutMs: BUDGETS.boot,
    signal,
    parse: parseDeletedFlag,
  });
}

/** `DELETE /api/studio/conversations` — clear every stored conversation. */
export async function clearBackendConversations(
  signal?: AbortSignal | undefined,
): Promise<{ deleted: number }> {
  return apiRequest('/api/studio/conversations', {
    method: 'DELETE',
    timeoutMs: BUDGETS.boot,
    signal,
    parse: parseDeletedCount,
  });
}

/** `GET /api/studio/preferences` — persisted UI preferences envelope. */
export async function getBackendPreferences(
  signal?: AbortSignal | undefined,
): Promise<PreferencesEnvelope> {
  return apiRequest('/api/studio/preferences', {
    timeoutMs: BUDGETS.boot,
    signal,
    parse: parsePreferencesEnvelope,
  });
}

/**
 * `PUT /api/studio/preferences` (or `?replace=1`) — merge or replace the
 * persisted preference document. The request body is the preferences map
 * itself; the backend refuses secret-shaped keys.
 */
export async function saveBackendPreferences(
  preferences: Record<string, unknown>,
  options: SaveBackendPreferencesOptions = {},
): Promise<PreferencesEnvelope> {
  const path = `/api/studio/preferences${queryString({
    replace: options.replace ? 1 : undefined,
  })}`;
  return apiRequest(path, {
    method: 'PUT',
    body: preferences,
    timeoutMs: BUDGETS.boot,
    signal: options.signal,
    parse: parsePreferencesEnvelope,
  });
}

/** `GET /api/studio/storage` — disk usage and artifact/credential inventory. */
export async function getStorageSnapshot(
  signal?: AbortSignal | undefined,
): Promise<StorageSnapshot> {
  return apiRequest('/api/studio/storage', {
    timeoutMs: BUDGETS.catalog,
    signal,
    parse: parseStorageSnapshot,
  });
}

/** `POST /api/studio/storage/prune` — preview or reclaim old binary artifacts. */
export async function pruneStorageArtifacts(
  request: StoragePruneRequest,
  signal?: AbortSignal | undefined,
): Promise<StoragePruneResult> {
  return apiRequest('/api/studio/storage/prune', {
    method: 'POST',
    body: request,
    timeoutMs: BUDGETS.design,
    signal,
    parse: parseStoragePruneResult,
  });
}
