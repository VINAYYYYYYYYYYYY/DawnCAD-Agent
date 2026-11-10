import {
  Boxes,
  Database,
  Info,
  KeyRound,
  Keyboard,
  MessageSquareText,
  Plug,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/** The settings destinations (SPEC §5.10 plus the chat/motion additions). */
export type SettingsSection =
  | 'general'
  | 'chat'
  | 'generation'
  | 'models'
  | 'cad'
  | 'connection'
  | 'data'
  | 'shortcuts'
  | 'about';

/** A visual grouping in the settings rail. */
export type SettingsGroupId = 'preferences' | 'workspace' | 'system';

export interface SettingsGroupEntry {
  id: SettingsGroupId;
  label: string;
}

export const SETTINGS_GROUPS: readonly SettingsGroupEntry[] = [
  { id: 'preferences', label: 'Preferences' },
  { id: 'workspace', label: 'Workspace' },
  { id: 'system', label: 'System' },
];

export interface SettingsSectionEntry {
  id: SettingsSection;
  label: string;
  icon: LucideIcon;
  group: SettingsGroupId;
}

export const SETTINGS_SECTIONS: readonly SettingsSectionEntry[] = [
  { id: 'general', label: 'General', icon: SlidersHorizontal, group: 'preferences' },
  { id: 'chat', label: 'Chat', icon: MessageSquareText, group: 'preferences' },
  { id: 'generation', label: 'Generation', icon: Sparkles, group: 'preferences' },
  { id: 'models', label: 'AI providers', icon: KeyRound, group: 'workspace' },
  { id: 'cad', label: 'CAD tools', icon: Boxes, group: 'workspace' },
  { id: 'connection', label: 'Connection', icon: Plug, group: 'workspace' },
  { id: 'data', label: 'Data & privacy', icon: Database, group: 'system' },
  { id: 'shortcuts', label: 'Shortcuts', icon: Keyboard, group: 'system' },
  { id: 'about', label: 'About', icon: Info, group: 'system' },
];

const SEARCH_TERMS: Record<SettingsSection, string> = {
  general:
    'appearance theme light dark system density compact motion startup restore reset preferences',
  chat: 'chat send enter keyboard text size timestamps messages animation animate scroll history threads',
  generation:
    'generation model output working waiting animation animate shimmer stages journal steps design card reveal motion',
  models:
    'ai models providers api keys credentials api-key opencode go zen anthropic openai google gemini xai mistral deepseek moonshot kimi zai zhipu qwen minimax vercel openrouter bedrock aws azure together fireworks groq cerebras ollama lm studio local default model region resource base url',
  cad: 'cad tools freecad opencascade solid edge build target integrations step export',
  connection: 'connection backend server address reconnect disconnect setup status diagnostics',
  data: 'data privacy local history save storage export conversations clear delete',
  shortcuts: 'keyboard shortcuts keys commands hotkeys',
  about: 'about version licence license notices diagnostics',
};

/** The label plus its searchable synonyms, for command-palette matching. */
export function settingsSectionSearchText(entry: SettingsSectionEntry): string {
  return `${entry.label} ${SEARCH_TERMS[entry.id]}`;
}

export function matchingSettingsSections(query: string): readonly SettingsSectionEntry[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return SETTINGS_SECTIONS.filter((entry) => words.every((word) =>
    settingsSectionSearchText(entry).toLowerCase().includes(word)));
}

/** The visible sections for a group, preserving the canonical order. */
export function sectionsInGroup(
  sections: readonly SettingsSectionEntry[],
  group: SettingsGroupId,
): readonly SettingsSectionEntry[] {
  return sections.filter((entry) => entry.group === group);
}

export function isSettingsSection(value: string): value is SettingsSection {
  return SETTINGS_SECTIONS.some((entry) => entry.id === value);
}

export function settingsSectionLabel(section: SettingsSection): string {
  return SETTINGS_SECTIONS.find((entry) => entry.id === section)?.label ?? 'General';
}

export function settingsSectionGroup(section: SettingsSection): SettingsGroupId {
  return SETTINGS_SECTIONS.find((entry) => entry.id === section)?.group ?? 'preferences';
}

export function settingsGroupLabel(group: SettingsGroupId): string {
  return SETTINGS_GROUPS.find((entry) => entry.id === group)?.label ?? 'Preferences';
}
