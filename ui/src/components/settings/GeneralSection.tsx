import { useState } from 'react';

import { usePreferences } from '../../state/preferences';
import type { Density, ThemePreference } from '../../state/preferences';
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
  const { setSendShortcut, setChatTextSize, setShowTimestamps } = usePreferences.getState();

  return (
    <SettingsSectionShell
      title="General"
      description="Appearance, messaging and start-up preferences."
    >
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
        <ChoiceGroup
          label="Motion"
          value={motion}
          onChange={onMotionChange}
          options={[
            { value: 'system', label: 'System' },
            { value: 'reduced', label: 'Reduced' },
            { value: 'full', label: 'Full' },
          ]}
          hint="Your device’s reduced-motion setting is always respected."
        />
      </SettingsGroup>

      <SettingsGroup title="Chat">
        <ChoiceGroup
          label="Send message with"
          value={sendShortcut}
          onChange={setSendShortcut}
          options={[
            { value: 'enter', label: 'Enter' },
            { value: 'mod-enter', label: 'Ctrl / ⌘ + Enter' },
          ]}
          hint={
            sendShortcut === 'enter' ? 'Shift + Enter adds a new line.' : 'Enter adds a new line.'
          }
        />
        <ChoiceGroup
          label="Message text size"
          value={chatTextSize}
          onChange={setChatTextSize}
          options={[
            { value: 'small', label: 'Small' },
            { value: 'default', label: 'Default' },
            { value: 'large', label: 'Large' },
          ]}
        />
        <div className="settings-toggle-field">
          <span className="settings-choice__legend" aria-hidden="true">
            Timestamps
          </span>
          <Toggle
            label="Show message times"
            checked={showTimestamps}
            onCheckedChange={setShowTimestamps}
          />
        </div>
      </SettingsGroup>

      {startup !== undefined && onStartupChange ? (
        <SettingsGroup title="Start-up">
          <ChoiceGroup
            label="When Kala opens"
            value={startup}
            onChange={onStartupChange}
            options={[
              { value: 'new', label: 'New chat' },
              { value: 'restore', label: 'Restore last chat' },
            ]}
          />
        </SettingsGroup>
      ) : null}

      <SettingsGroup title="Reset preferences">
        <div className="settings-static-row">
          <p className="settings-section__hint">
            Restore appearance, chat and layout defaults. Conversations and connections are kept.
          </p>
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
