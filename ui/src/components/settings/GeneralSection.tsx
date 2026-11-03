import { useState } from 'react';

import type { Density, ThemePreference } from '../../state/preferences';
import type { MotionPreference } from '../../lib/motion';
import { Button } from '../shared/Button';
import { Confirm } from '../shared/Confirm';
import {
  ChoiceGroup,
  SettingsGroup,
  SettingsSectionShell,
} from './settings-ui';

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
  const startupValue = startup ?? 'new';
  const startupWired = startup !== undefined && onStartupChange !== undefined;

  return (
    <SettingsSectionShell
      title="General"
      description="How the window looks and moves. Every choice here is a local preference; none of it is sent to a provider."
    >
      <SettingsGroup title="Appearance">
        <ChoiceGroup
          label="Theme"
          value={theme}
          onChange={onThemeChange}
          options={[
            { value: 'light', label: 'Light', description: 'Vellum' },
            { value: 'dark', label: 'Dark', description: 'Slate' },
            {
              value: 'system',
              label: 'System',
              description: 'Follows the operating system and updates live.',
            },
          ]}
        />
        <ChoiceGroup
          label="Density"
          value={density}
          onChange={onDensityChange}
          options={[
            { value: 'comfortable', label: 'Comfortable' },
            {
              value: 'compact',
              label: 'Compact',
              description: 'Shorter rows and tighter padding; no text below 11 px.',
            },
          ]}
        />
        <ChoiceGroup
          label="Motion"
          value={motion}
          onChange={onMotionChange}
          options={[
            { value: 'system', label: 'Follow system' },
            { value: 'reduced', label: 'Reduced', description: 'Forces reduced motion.' },
            {
              value: 'full',
              label: 'Full',
              description: 'Cannot override an operating system reduce request.',
            },
          ]}
          hint="Reduced removes every translate, scale and pulse. Full never overrides the operating system's reduce request for large movements."
        />
      </SettingsGroup>

      <SettingsGroup title="Start-up">
        {startupWired ? (
          <ChoiceGroup
            label="Start-up"
            value={startupValue}
            onChange={onStartupChange}
            options={[
              { value: 'new', label: 'New chat' },
              {
                value: 'restore',
                label: 'Restore last conversation',
                description: 'Opens the last conversation when it still exists; otherwise a new chat.',
              },
            ]}
          />
        ) : (
          <>
            <ChoiceGroup
              label="Start-up"
              value={startupValue}
              onChange={() => undefined}
              disabled
              options={[
                { value: 'new', label: 'New chat' },
                { value: 'restore', label: 'Restore last conversation' },
              ]}
              hint="The app shell has not supplied the start-up preference to this window."
            />
          </>
        )}
      </SettingsGroup>

      <SettingsGroup title="Language and updates">
        <div className="settings-static-row">
          <div>
            <div className="settings-static-row__label">Language</div>
            <p className="settings-static-row__note">This build ships one language.</p>
          </div>
          <span className="settings-static-row__value" aria-disabled="true">
            English
          </span>
        </div>
        <div className="settings-static-row">
          <div>
            <div className="settings-static-row__label">Check for updates</div>
            <p className="settings-static-row__note">This build has no update endpoint.</p>
          </div>
          <Button size="sm" disabled>
            Check for updates
          </Button>
        </div>
      </SettingsGroup>

      <SettingsGroup title="Reset">
        <p className="settings-section__hint">
          Resets theme, density, motion and start-up. It does not clear history, keys or designs.
        </p>
        <div>
          <Button size="sm" variant="ghost" onClick={() => setConfirmReset(true)}>
            Reset preferences
          </Button>
        </div>
      </SettingsGroup>

      <Confirm
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title="Reset preferences?"
        paragraph="Theme, density, motion and start-up return to their defaults."
        consequence="Conversations, local history, API keys and backend designs are kept."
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
