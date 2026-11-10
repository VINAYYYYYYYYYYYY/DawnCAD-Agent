import { Play } from 'lucide-react';
import { useState } from 'react';

import { usePreferences } from '../../state/preferences';
import { Button } from '../shared/Button';
import { Toggle } from '../shared/Toggle';
import { ChoiceGroup, SettingsGroup, SettingsSectionShell } from './settings-ui';
import type { ChatTextSize, SendShortcut } from '../../state/preferences';

export interface ChatSectionProps {
  /** Jump to General, where the global motion preference lives. */
  onOpenGeneral?: (() => void) | undefined;
}

/**
 * A small, honest preview of the thread motion: one user message and one
 * reply. It contains no backend data and is never announced to assistive
 * technology as a real conversation.
 */
function ChatAnimationPreview({ animations }: { animations: boolean }) {
  const [take, setTake] = useState(0);
  return (
    <div className="settings-preview">
      <div
        className="settings-preview__stage"
        data-animate={animations ? 'on' : 'off'}
        key={`${animations}-${take}`}
        aria-hidden="true"
      >
        <div className="settings-preview__bubble">Size an L-bracket with two ⌀8 holes.</div>
        <div className="settings-preview__reply">
          <span className="settings-preview__mark">K</span>
          <span className="settings-preview__lines">
            <i />
            <i />
            <i />
          </span>
        </div>
      </div>
      <div className="settings-preview__foot">
        <span className="settings-section__hint">A sample message and reply.</span>
        <Button
          size="sm"
          variant="ghost"
          leadingIcon={<Play size={14} strokeWidth={1.5} aria-hidden="true" />}
          onClick={() => setTake((value) => value + 1)}
        >
          Replay
        </Button>
      </div>
    </div>
  );
}

export function ChatSection({ onOpenGeneral }: ChatSectionProps) {
  const sendShortcut = usePreferences((state) => state.sendShortcut);
  const chatTextSize = usePreferences((state) => state.chatTextSize);
  const showTimestamps = usePreferences((state) => state.showTimestamps);
  const autoScroll = usePreferences((state) => state.autoScroll);
  const chatAnimations = usePreferences((state) => state.chatAnimations);
  const setSendShortcut = usePreferences((state) => state.setSendShortcut);
  const setChatTextSize = usePreferences((state) => state.setChatTextSize);
  const setShowTimestamps = usePreferences((state) => state.setShowTimestamps);
  const setAutoScroll = usePreferences((state) => state.setAutoScroll);
  const setChatAnimations = usePreferences((state) => state.setChatAnimations);

  return (
    <SettingsSectionShell
      title="Chat"
      description="How messages are written, sent, followed and animated."
    >
      <SettingsGroup title="Messaging">
        <ChoiceGroup<SendShortcut>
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
        <ChoiceGroup<ChatTextSize>
          label="Message text size"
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
          description="Print the recorded time beside each message."
          checked={showTimestamps}
          onCheckedChange={setShowTimestamps}
        />
      </SettingsGroup>

      <SettingsGroup title="Reading">
        <Toggle
          label="Follow replies as they arrive"
          description="Keep the newest reply in view. When off, the thread stays where you are and Jump to latest brings you back."
          checked={autoScroll}
          onCheckedChange={setAutoScroll}
        />
      </SettingsGroup>

      <SettingsGroup
        title="Animation"
        description="New messages and design cards enter with a short rise."
      >
        <Toggle
          label="Animate new messages"
          description="When off, messages appear in place without a transition."
          checked={chatAnimations}
          onCheckedChange={setChatAnimations}
        />
        <ChatAnimationPreview animations={chatAnimations} />
        <p className="settings-section__hint">
          The Motion preference in General is the master switch: Reduced turns every animation off,
          including this one.
          {onOpenGeneral ? (
            <>
              {' '}
              <button type="button" className="settings-link" onClick={onOpenGeneral}>
                Open General
              </button>
            </>
          ) : null}
        </p>
      </SettingsGroup>
    </SettingsSectionShell>
  );
}
