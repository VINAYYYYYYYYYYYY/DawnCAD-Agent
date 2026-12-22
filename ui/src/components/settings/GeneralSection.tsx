import { useState } from 'react';

import type { ChatTextSize, Density, SendShortcut, ThemePreference } from '../../state/preferences';
import { usePreferences } from '../../state/preferences';
import type { MotionPreference } from '../../lib/motion';
import { Button } from '../shared/Button';
import { Confirm } from '../shared/Confirm';
import { Toggle } from '../shared/Toggle';
import { ChoiceGroup, SettingsGroup, SettingsSectionShell } from './settings-ui';

export interface GeneralSectionProps {
  theme: ThemePreference;
  density: Density;
  motion: MotionPreference;
  onThemeChange(theme: ThemePreference): void;
  onDensityChange(density: Density): void;
  onMotionChange(motion: MotionPreference): void;
  onResetPreferences(): void;
  /** Supplied by the app shell once it owns the start-up preference. */
  startup?: 'new' | 'restore' | undefined;
  onStartupChange?: ((startup: 'new' | 'restore') => void) | undefined;
}

export function GeneralSection({
  theme,
  density,
  motion,
  onThemeChange,
  onDensityChange,
  onMotionChange,
  onResetPreferences,
  startup,
  onStartupChange,
}: GeneralSectionProps) {
  const [confirmReset, setConfirmReset] = useState(false);
  const sendShortcut = usePreferences((state) => state.sendShortcut);
  const chatTextSize = usePreferences((state) => state.chatTextSize);
  const showTimestamps = usePreferences((state) => state.showTimestamps);
  const setSendShortcut = usePreferences((state) => state.setSendShortcut);
  const setChatTextSize = usePreferences((state) => state.setChatTextSize);
  const setShowTimestamps = usePreferences((state) => state.setShowTimestamps);

  return (
    <SettingsSectionShell title="General">
      <SettingsGroup title="Appearance">
        <ChoiceGroup
          label="Theme"
          value={theme}
          onChange={onThemeChange}
          options={[
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
            { value: 'system', label: 'System' },
          ]}
        />
        <ChoiceGroup
          label="Density"
          value={density}
          onChange={onDensityChange}
          options={[
            { value: 'comfortable', label: 'Comfortable' },
            { value: 'compact', label: 'Compact' },
          ]}
        />
        <Toggle
          label="Reduce motion"
          description="Turn off non-essential animations across the workspace."
          checked={motion === 'reduced'}
          onCheckedChange={(checked) => onMotionChange(checked ? 'reduced' : 'system')}
        />
      </SettingsGroup>

      <SettingsGroup title="Chat">
        <ChoiceGroup<SendShortcut>
          label="Send message with"
          value={sendShortcut}
          onChange={setSendShortcut}
          options={[
            { value: 'enter', label: 'Enter' },
            { value: 'mod-enter', label: 'Ctrl / ⌘ + Enter' },
          ]}
        />
        <ChoiceGroup<ChatTextSize>
          label="Text size"
          value={chatTextSize}
          onChange={setChatTextSize}
          options={[
            { value: 'small', label: 'Small' },
            { value: 'default', label: 'Default' },
            { value: 'large', label: 'Large' },
          ]}
        />
        <Toggle
          label="Show message times"
          checked={showTimestamps}
          onCheckedChange={setShowTimestamps}
        />
        {startup !== undefined && onStartupChange ? (
          <ChoiceGroup
            label="When Dawn CAD opens"
            value={startup}
            onChange={onStartupChange}
            options={[
              { value: 'new', label: 'New chat' },
              { value: 'restore', label: 'Restore last chat' },
            ]}
          />
        ) : null}
      </SettingsGroup>

      <SettingsGroup title="Reset">
        <div className="settings-static-row">
          <span className="settings-section__hint">
            Restore default appearance, chat, and layout settings.
          </span>
          <Button size="sm" variant="ghost" onClick={() => setConfirmReset(true)}>
            Reset preferences
          </Button>
        </div>
      </SettingsGroup>

      <Confirm
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title="Reset preferences?"
        paragraph="Appearance, chat, start-up, layout and model preferences return to their defaults."
        consequence="Conversations, API keys and designs are kept."
        confirmLabel="Reset"
        tone="primary"
        onConfirm={() => {
          onResetPreferences();
          setConfirmReset(false);
        }}
      />
    </SettingsSectionShell>
  );
}
