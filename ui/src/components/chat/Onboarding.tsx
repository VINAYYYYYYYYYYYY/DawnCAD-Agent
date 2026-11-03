import { ArrowRight, Settings2 } from 'lucide-react';

import type { HealthResponse, ProviderRecord, SettingsResponse } from '../../api/types';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';

export interface OnboardingProps {
  health: HealthResponse | null;
  settings: SettingsResponse | null;
  providers: readonly ProviderRecord[];
  selectedProviderId: string | null;
  onChooseProvider(providerId: string): void;
  onNewChat(): void;
  onOpenSettings(section?: string): void;
}

/**
 * The first-run frame. Phase B replaces its body with the full wizard; the
 * props are final. Every fact below is reported by the backend, never a
 * placeholder.
 */
export function Onboarding({
  health,
  settings,
  providers,
  selectedProviderId,
  onChooseProvider,
  onNewChat,
  onOpenSettings,
}: OnboardingProps) {
  const configured = providers.filter((provider) => provider.configured);
  return (
    <div className="onboarding-frame">
      <div className="onboarding-card">
        <div className="row">
          <span className="app-mark app-mark--lg" aria-hidden="true">
            K
          </span>
          <div>
            <h1 className="onboarding-title">Kala Studio</h1>
            <p className="onboarding-text">
              A local-first mechanical-design agent. Describe a part; an external CAD tool measures
              it, and Kala names the tool that did.
            </p>
          </div>
        </div>

        <ol className="onboarding-steps">
          <li>
            <span className="onboarding-step__number" aria-hidden="true">
              1
            </span>
            <div>
              <div className="onboarding-step__title">Connect to the local backend</div>
              <div className="onboarding-step__text">
                {health
                  ? `Connected · backend v${health.version} · ${health.service}`
                  : 'Not connected. The boot card asks for the session token.'}
              </div>
            </div>
            <Badge tone={health ? 'success' : 'neutral'}>
              {health ? 'Connected' : 'Not connected'}
            </Badge>
          </li>
          <li>
            <span className="onboarding-step__number" aria-hidden="true">
              2
            </span>
            <div>
              <div className="onboarding-step__title">Choose a chat provider</div>
              <div className="onboarding-step__text">
                {providers.length === 0
                  ? 'No provider list has been reported yet.'
                  : `${configured.length} of ${providers.length} providers are configured.`}
                {settings?.offline
                  ? ' No remote provider is configured; the local helper is template-only.'
                  : ''}
              </div>
            </div>
            <Badge tone={configured.length > 0 ? 'success' : 'warning'}>
              {configured.length > 0 ? 'Configured' : 'Not configured'}
            </Badge>
          </li>
          <li>
            <span className="onboarding-step__number" aria-hidden="true">
              3
            </span>
            <div>
              <div className="onboarding-step__title">Pick a CAD tool when you design</div>
              <div className="onboarding-step__text">
                {health
                  ? health.step_available
                    ? 'STEP export is available. No CAD tool is selected for you.'
                    : 'STEP export is not available right now. Chat still works.'
                  : 'CAD availability is reported by the backend probe.'}
              </div>
            </div>
            <Badge tone={health?.step_available ? 'success' : 'warning'}>
              {health?.step_available ? 'STEP available' : 'STEP unavailable'}
            </Badge>
          </li>
        </ol>

        {providers.length > 0 ? (
          <div className="stack stack--tight">
            <div className="field__label">Start with</div>
            <div className="row">
              {providers.slice(0, 4).map((provider) => (
                <Button
                  key={provider.id}
                  variant={provider.id === selectedProviderId ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => onChooseProvider(provider.id)}
                >
                  {provider.name}
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="row row--between">
          <Button
            variant="ghost"
            leadingIcon={<Settings2 size={16} strokeWidth={1.5} />}
            onClick={() => onOpenSettings()}
          >
            Open settings
          </Button>
          <Button
            variant="primary"
            leadingIcon={<ArrowRight size={16} strokeWidth={1.5} />}
            onClick={onNewChat}
          >
            New chat
          </Button>
        </div>
        <p className="mono-small">
          No account, no cloud sync, no telemetry. Nothing leaves this machine unless you allow it.
        </p>
      </div>
    </div>
  );
}
