import { Play } from 'lucide-react';
import { useState } from 'react';

import { isReasoningEffort, usePreferences } from '../../state/preferences';
import { Button } from '../shared/Button';
import { Select } from '../shared/Select';
import { Toggle } from '../shared/Toggle';
import { SettingsGroup, SettingsSectionShell } from './settings-ui';
import { SunMark } from '../shared/BrandMarks';

export interface GenerationSectionProps {
  /** Jump to Chat, where message motion lives. */
  onOpenChat?: (() => void) | undefined;
}

/** A sample waiting row; it uses no backend data. */
function GenerationAnimationPreview({ animations }: { animations: boolean }) {
  const [take, setTake] = useState(0);
  return (
    <div className="settings-preview">
      <div
        className="settings-preview__stage settings-preview__stage--generation"
        data-animate={animations ? 'on' : 'off'}
        key={`${animations}-${take}`}
        aria-hidden="true"
      >
        <div className="settings-preview__working">
          <SunMark size={24} animation="cycle" />
          <span className="settings-preview__working-title">Working…</span>
          <span className="settings-preview__working-clock mono">0.6 s</span>
        </div>
        <div className="settings-preview__rail">
          <span />
        </div>
        <div className="settings-preview__stages">
          <span>design.intent</span>
          <span>design.compiled</span>
          <span>design.measured — 5/5 checks</span>
        </div>
      </div>
      <div className="settings-preview__foot">
        <span className="settings-section__hint">A sample waiting state.</span>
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

export function GenerationSection({ onOpenChat }: GenerationSectionProps) {
  const reasoning = usePreferences((state) => state.reasoningEffort);
  const setReasoning = usePreferences((state) => state.setReasoningEffort);
  const generationAnimations = usePreferences((state) => state.generationAnimations);
  const showStageLines = usePreferences((state) => state.showStageLines);
  const setGenerationAnimations = usePreferences((state) => state.setGenerationAnimations);
  const setShowStageLines = usePreferences((state) => state.setShowStageLines);

  return (
    <SettingsSectionShell
      title="Generation"
      description="The waiting state while a model and a CAD tool prepare a reply or a design."
    >
      <SettingsGroup title="Reasoning effort">
        <Select label="Reasoning effort" ariaLabel="Reasoning effort" value={reasoning} placeholder="Auto" onValueChange={(value) => { if (isReasoningEffort(value)) setReasoning(value); }} options={[
          { value: 'auto', label: 'Auto (recommended)' }, { value: 'off', label: 'Off' },
          { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' },
        ]} />
        <p className="settings-section__hint">Auto: Dawn picks per step (full thinking for the first design and the parts plan, low for each part, repairs and the self-check).</p>
        <p className="settings-section__hint">Off: no thinking where the provider can switch it off (fastest; weaker on hard geometry).</p>
        <p className="settings-section__hint">Low / Medium / High: the level for the conversation and the parts plan. Each part, repair and self-check always uses Low, because more thinking there only makes big assemblies slow.</p>
      </SettingsGroup>
      <SettingsGroup
        title="Waiting state"
        description="While a turn is in flight the thread shows an honest waiting row: the elapsed clock and the real journal steps. It never fakes a percentage or streams text the backend did not return."
      >
        <Toggle
          label="Animate the waiting row"
          description="A pulsing mark, a sweeping rail and staggered journal lines."
          checked={generationAnimations}
          onCheckedChange={setGenerationAnimations}
        />
        <Toggle
          label="Show journal stage lines"
          description="Up to three real steps reported for this turn. Turning this off leaves the clock and the indicator."
          checked={showStageLines}
          onCheckedChange={setShowStageLines}
        />
        <GenerationAnimationPreview animations={generationAnimations} />
        <p className="settings-section__hint">
          The Motion preference in General is the master switch: Reduced turns every animation off,
          including these. The journal lines stay honest either way.
        </p>
      </SettingsGroup>

      <SettingsGroup title="Results">
        <p className="settings-section__hint">
          A design card appears only after the backend returns measured results. Its entrance uses
          the message animation from Chat, so a quiet thread stays quiet.
          {onOpenChat ? (
            <>
              {' '}
              <button type="button" className="settings-link" onClick={onOpenChat}>
                Open Chat
              </button>
            </>
          ) : null}
        </p>
      </SettingsGroup>
    </SettingsSectionShell>
  );
}
