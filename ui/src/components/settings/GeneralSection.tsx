import { useState } from 'react';

import type { Density, ThemePreference } from '../../state/preferences';
import type { MotionPreference } from '../../lib/motion';
import { Button } from '../shared/Button';
import { Confirm } from '../shared/Confirm';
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
  /** Cross-links to the dedicated chat and generation pages. */
  onOpenSection?: ((section: 'chat' | 'generation') => void) | undefined;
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
  onOpenSection,
}: GeneralSectionProps) {
  const [confirmReset, setConfirmReset] = useState(false);

  return (
    <SettingsSectionShell
      title="General"
      description="Appearance, start-up and reset preferences."
    >
      <SettingsGroup title="Appearance">
        <ChoiceGroup
          label="Theme"
          value={theme}
          onChange={onThemeChange}
          options={[
            { value: 'light', label: 'First Light' },
            { value: 'dark', label: 'Last Light' },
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

      <SettingsGroup title="Chat and generation">
        <p className="settings-section__hint">
          Sending, message size, auto-scroll and the message animation live in Chat. The waiting-row
          animation and journal steps live in Generation. Motion above is the master switch for
          both.
        </p>
        {onOpenSection ? (
          <div className="settings-inline-actions">
            <Button size="sm" variant="secondary" onClick={() => onOpenSection('chat')}>
              Open Chat settings
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onOpenSection('generation')}>
              Open Generation settings
            </Button>
          </div>
        ) : null}
      </SettingsGroup>

      {startup !== undefined && onStartupChange ? (
        <SettingsGroup title="Start-up">
          <ChoiceGroup
            label="When Dawn CAD opens"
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
