import {
  Boxes,
  Database,
  Info,
  KeyRound,
  Keyboard,
  Plug,
  SlidersHorizontal,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/** The seven settings destinations (SPEC §5.10). */
export type SettingsSection =
  | 'general'
  | 'models'
  | 'cad'
  | 'connection'
  | 'data'
  | 'shortcuts'
  | 'about';

export interface SettingsSectionEntry {
  id: SettingsSection;
  label: string;
  icon: LucideIcon;
}

export const SETTINGS_SECTIONS: readonly SettingsSectionEntry[] = [
  { id: 'general', label: 'General', icon: SlidersHorizontal },
  { id: 'models', label: 'AI providers', icon: KeyRound },
  { id: 'cad', label: 'CAD tools', icon: Boxes },
  { id: 'connection', label: 'Connection', icon: Plug },
  { id: 'data', label: 'Data & privacy', icon: Database },
  { id: 'shortcuts', label: 'Shortcuts', icon: Keyboard },
  { id: 'about', label: 'About', icon: Info },
];

const SEARCH_TERMS: Record<SettingsSection, string> = {
  general: 'appearance theme light dark system density compact motion startup restore chat send enter keyboard text size timestamps reset',
  models: 'ai models providers subscriptions codex claude opencode openai openrouter api keys credentials sign in default model',
  cad: 'cad tools freecad opencascade solid edge build target integrations step export',
  connection: 'connection backend server address reconnect disconnect setup status diagnostics',
  data: 'data privacy local history save storage export conversations clear delete',
  shortcuts: 'keyboard shortcuts keys commands hotkeys',
  about: 'about version licence license notices diagnostics',
};

export function matchingSettingsSections(query: string): readonly SettingsSectionEntry[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return SETTINGS_SECTIONS.filter((entry) => words.every((word) =>
    `${entry.label.toLowerCase()} ${SEARCH_TERMS[entry.id]}`.includes(word)));
}

export function isSettingsSection(value: string): value is SettingsSection {
  return SETTINGS_SECTIONS.some((entry) => entry.id === value);
}

export function settingsSectionLabel(section: SettingsSection): string {
  return SETTINGS_SECTIONS.find((entry) => entry.id === section)?.label ?? 'General';
}
