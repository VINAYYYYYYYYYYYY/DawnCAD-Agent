/**
 * The API layer: one module per route family, typed DTOs and validators from
 * SPEC §10.6–§10.7, the connection in memory and the error model.
 *
 * No other module calls `fetch`.
 */

export { API_PREFIX, BUDGETS, apiRequest, apiRequestBytes, apiRequestStream, apiUploadBytes, chatBudgetMs, errorKind, notifyUnauthorized, onUnauthorized, publicRequest, queryString } from './client';
export type { BinaryResponse, HttpMethod, JsonRequestOptions, StreamBodyConsumer, StreamRequestOptions } from './client';
export { ApiError, formatApiError, isApiError, isUnauthorized } from './errors';
export type { ApiErrorInit, ApiErrorKind } from './errors';
export {
  ConnectionError,
  MAX_TOKEN_LENGTH,
  MIN_TOKEN_LENGTH,
  clearConnection,
  getConnection,
  isLoopbackHost,
  normalizeBaseUrl,
  pageOrigin,
  resolveBridgeConnection,
  setConnection,
  subscribeConnection,
  validateConnection,
  validateToken,
} from './connection';
export type { Connection, DawnCadBridge } from './connection';
export { getHealth, probeHealth } from './health';
export { listIntegrations } from './integrations';
export { listCadProviders, listModels, listProviders } from './providers';
export {
  credentialForProvider,
  getSettings,
  providerRecordFor,
  saveProviderKey,
  saveProviderOptions,
  saveProviderSettings,
} from './settings';
export type { CredentialProvider, ProviderOptionValues } from './settings';
export { CHAT_TIMEOUT_FALLBACK_MS, sendChat } from './chat';
export type { ChatOptions, ChatStageEvent } from './chat';
export {
  clearBackendConversations,
  deleteBackendConversation,
  getBackendPreferences,
  getStorageSnapshot,
  listBackendConversations,
  pruneStorageArtifacts,
  saveBackendConversation,
  saveBackendPreferences,
} from './state';
export type {
  ConversationsListResponse,
  CredentialStoreStatus,
  PreferencesEnvelope,
  SaveBackendPreferencesOptions,
  StorageCategories,
  StorageDesigns,
  StoragePruneRequest,
  StoragePruneResult,
  StorageSnapshot,
} from './state';
export { getArtifact, getDrawing, getSection } from './design';
export { getJournalPage, verifyJournal } from './journal';
export { exportDesign, exportPrimitive, handoff } from './export';
export { STEP_CONTENT_TYPE, importStep } from './import';
export type { StepFile } from './import';
export { previewPrimitive } from './preview';
export * from './types';
export {
  ValidationError,
  assertArtifactKind,
  assertCadProvider,
  assertChatProvider,
  assertDesignId,
  assertExportFormat,
  assertFocus,
  assertHandoff,
  assertJournalAfter,
  assertJournalLimit,
  assertModelId,
  assertOffset,
  assertPlane,
  assertPrimitive,
  assertPrompt,
  assertViews,
} from './validators';
