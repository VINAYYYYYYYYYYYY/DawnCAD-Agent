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
  { id: 'models', label: 'Models & keys', icon: KeyRound },
  { id: 'cad', label: 'CAD tools', icon: Boxes },
  { id: 'connection', label: 'Connection', icon: Plug },
  { id: 'data', label: 'Data & privacy', icon: Database },
  { id: 'shortcuts', label: 'Shortcuts', icon: Keyboard },
  { id: 'about', label: 'About', icon: Info },
];

export function isSettingsSection(value: string): value is SettingsSection {
  return SETTINGS_SECTIONS.some((entry) => entry.id === value);
}

export function settingsSectionLabel(section: SettingsSection): string {
  return SETTINGS_SECTIONS.find((entry) => entry.id === section)?.label ?? 'General';
}
