import {
  Boxes,
  Database,
  Info,
  KeyRound,
  Keyboard,
  SlidersHorizontal,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/** The six streamlined settings destinations. */
export type SettingsSection =
  | 'general'
  | 'models'
  | 'cad'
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
  { id: 'models', label: 'AI & Models', icon: KeyRound },
  { id: 'cad', label: 'CAD & Analysis', icon: Boxes },
  { id: 'data', label: 'Data & storage', icon: Database },
  { id: 'shortcuts', label: 'Shortcuts', icon: Keyboard },
  { id: 'about', label: 'About', icon: Info },
];

const SEARCH_TERMS: Record<SettingsSection, string> = {
  general:
    'appearance theme light dark system density compact motion reduce motion animation startup restore reset preferences chat send enter text size timestamps messages history',
  models:
    'ai models providers api keys credentials api-key reasoning effort opencode go zen anthropic openai google gemini xai mistral deepseek moonshot kimi zai zhipu qwen minimax vercel openrouter bedrock aws azure together fireworks groq cerebras ollama lm studio local default model region resource base url',
  cad: 'cad analysis fea calculix gmsh solvers closed-loop feedback safety factor material tools freecad opencascade solid edge solidworks ansys abaqus comsol nastran optistruct fusion autocad connectors build target build engine integrations step stl export destinations',
  data: 'data privacy storage local history save export conversations clear delete cleanup prune artifacts folder disk usage',
  shortcuts: 'keyboard shortcuts keys commands hotkeys',
  about: 'about version licence license copyright notices diagnostics connection backend server address reconnect disconnect setup status local backend',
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

export function isSettingsSection(value: string): value is SettingsSection {
  return SETTINGS_SECTIONS.some((entry) => entry.id === value);
}

export function settingsSectionLabel(section: SettingsSection): string {
  return SETTINGS_SECTIONS.find((entry) => entry.id === section)?.label ?? 'General';
}
