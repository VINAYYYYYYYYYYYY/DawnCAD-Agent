/** Identifiers, the closed provider sets and request-value guards (SPEC §10.5). */

export const DESIGN_ID_PATTERN = /^[0-9a-f]{64}$/;
export const MAX_PROMPT_LENGTH = 32_768;
export const MAX_TITLE_LENGTH = 120;
export const MAX_FOCUS_LENGTH = 1_024;
export const MAX_MODEL_ID_LENGTH = 256;
/** The frozen additive history contract of `POST /chat` (WAVE 2026-11-03). */
export const MAX_HISTORY_MESSAGES = 24;
export const MAX_HISTORY_MESSAGE_LENGTH = 32_768;
export const MAX_HISTORY_TOTAL_LENGTH = 131_072;
export const CHAT_HISTORY_ROLES = ['user', 'assistant'] as const;
export type ChatHistoryRole = (typeof CHAT_HISTORY_ROLES)[number];

/** Count Unicode code points, the unit the backend uses for history bounds. */
export function unicodeLength(value: string): number {
  return Array.from(value).length;
}

export function isChatHistoryRole(value: unknown): value is ChatHistoryRole {
  return value === 'user' || value === 'assistant';
}

/**
 * Chat providers: every id the backend registry can report. The registry is
 * authoritative, but these guards keep a request from naming a route the
 * product removed (the CLI ids are listed separately as legacy values).
 */
export const CHAT_PROVIDER_IDS = [
  'local',
  'opencode_go',
  'opencode_zen',
  'anthropic',
  'openai',
  'google',
  'bedrock',
  'vercel',
  'openrouter',
  'deepseek',
  'xai',
  'mistral',
  'groq',
  'azure_openai',
  'together',
  'fireworks',
  'cerebras',
  'moonshot',
  'zhipu',
  'qwen',
  'minimax',
  'ollama',
  'lmstudio',
] as const;

export type ChatProviderId = (typeof CHAT_PROVIDER_IDS)[number];

/** Provider ids the CLI integrations used; a saved preference may name one. */
export const LEGACY_CHAT_PROVIDER_IDS = [
  'codex',
  'codex_cli',
  'claude_code',
  'opencode_cli',
  'dsh',
] as const;

export type LegacyChatProviderId = (typeof LEGACY_CHAT_PROVIDER_IDS)[number];

/** CAD providers, the closed ADR-0011 set. */
export const CAD_PROVIDER_IDS = ['opencascade', 'freecad', 'solidedge'] as const;

export type CadProviderId = (typeof CAD_PROVIDER_IDS)[number];

export const SECTION_PLANES = ['XY', 'XZ', 'YZ'] as const;
export type SectionPlane = (typeof SECTION_PLANES)[number];

export const DRAWING_VIEWS = ['front', 'top', 'right', 'iso'] as const;
export type DrawingViewName = (typeof DRAWING_VIEWS)[number];

export const ARTIFACT_KINDS = ['script', 'step', 'fcstd', 'stl'] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const EXPORT_FORMATS = ['step', 'stl'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Exactly 64 lowercase hex characters. */
export function isDesignId(value: string | null | undefined): value is string {
  return typeof value === 'string' && DESIGN_ID_PATTERN.test(value);
}

export function isChatProviderId(value: string): value is ChatProviderId {
  return (CHAT_PROVIDER_IDS as readonly string[]).includes(value);
}

/** Whether a saved id names one of the removed CLI providers. */
export function isLegacyChatProviderId(value: string): value is LegacyChatProviderId {
  return (LEGACY_CHAT_PROVIDER_IDS as readonly string[]).includes(value);
}

export function isCadProviderId(value: string): value is CadProviderId {
  return (CAD_PROVIDER_IDS as readonly string[]).includes(value);
}

export function isSectionPlane(value: string): value is SectionPlane {
  return (SECTION_PLANES as readonly string[]).includes(value);
}

export function isDrawingViewName(value: string): value is DrawingViewName {
  return (DRAWING_VIEWS as readonly string[]).includes(value);
}

export function isArtifactKind(value: string): value is ArtifactKind {
  return (ARTIFACT_KINDS as readonly string[]).includes(value);
}

export function isExportFormat(value: string): value is ExportFormat {
  return (EXPORT_FORMATS as readonly string[]).includes(value);
}

/**
 * A client-generated id. `crypto.randomUUID` exists in every supported
 * runtime; the fallback keeps the contract when a test environment omits it.
 */
export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The first 8 characters of a digest or design id. */
export function shortId(value: string | null | undefined): string {
  if (!value) return '—';
  return value.length > 8 ? value.slice(0, 8) : value;
}
