import { ChevronDown, Cpu } from 'lucide-react';
import { useId } from 'react';

import type { ModelRow, ProviderRecord } from '../../api/types';
import { ConsentControl } from './ConsentControl';
import { ModelPicker } from './ModelPicker';
import { PickerPopover } from './PickerPopover';

export interface ProviderPickerProps {
  providers: readonly ProviderRecord[];
  providerId: string | null;
  onProviderChange(providerId: string): void;
  models: readonly ModelRow[];
  modelId: string | null;
  onModelChange(modelId: string | null): void;
  modelsLoading: boolean;
  modelsError: string | null;
  onReloadModels?: (() => void) | undefined;
  consentRequired: boolean;
  consentGranted: boolean;
  onConsentChange(granted: boolean): void;
  offline: boolean;
  disabled?: boolean;
  onOpenProviderSettings?: ((providerId: string) => void) | undefined;
}

type ProviderState = 'configured' | 'unconfigured' | 'unavailable' | 'not-probed';

function providerState(provider: ProviderRecord): ProviderState {
  if (provider.available === false) return 'unavailable';
  if (!provider.configured) return 'unconfigured';
  if (provider.available === null) return 'not-probed';
  return 'configured';
}

const STATE_LABELS: Record<ProviderState, string> = {
  configured: 'configured',
  unconfigured: 'not configured',
  unavailable: 'unavailable',
  'not-probed': 'not probed',
};

function providerModelLabel(providerId: string | null, modelId: string | null): string {
  if (providerId === null) return 'Choose provider';
  if (providerId === 'local') return 'local · offline';
  const model = modelId === null ? 'default' : modelId === 'default' ? 'default (CLI chooses)' : modelId;
  return `${providerId} · ${model}`;
}

/**
 * The provider and model chip. The dialog holds the live registry rows, the
 * consent control and the model catalogue, exactly as the backend reports them.
 */
export function ProviderPicker({
  providers,
  providerId,
  onProviderChange,
  models,
  modelId,
  onModelChange,
  modelsLoading,
  modelsError,
  onReloadModels,
  consentRequired,
  consentGranted,
  onConsentChange,
  offline,
  disabled = false,
  onOpenProviderSettings,
}: ProviderPickerProps) {
  const groupName = useId();
  const label = providerModelLabel(providerId, modelId);

  return (
    <PickerPopover
      buttonLabel={`Model: ${label}`}
      buttonClassName={providerId === null ? 'chat-chip--attention' : undefined}
      buttonContent={
        <>
          <Cpu size={14} strokeWidth={1.5} aria-hidden="true" />
          <span className="chat-chip__label">{label}</span>
          <ChevronDown size={12} strokeWidth={1.5} aria-hidden="true" />
        </>
      }
      panelLabel="Provider and model"
      align="start"
      disabled={disabled}
    >
      {(close) => (
        <div className="chat-provider-panel">
          <div className="chat-popover__heading">
            <span className="chat-popover__title">Provider</span>
            {providerId === 'local' && offline ? (
              <span className="chat-popover__note">The local helper is template-only.</span>
            ) : null}
          </div>
          {providers.length === 0 ? (
            <p className="chat-popover__note">No provider list has been reported by the backend.</p>
          ) : (
            <div className="chat-option-list" role="radiogroup" aria-label="Chat provider">
              {providers.map((provider) => {
                const state = providerState(provider);
                const blocked = provider.available === false;
                return (
                  <label
                    key={provider.id}
                    className="chat-option"
                    data-unavailable={blocked ? 'true' : 'false'}
                  >
                    <input
                      className="visually-hidden"
                      type="radio"
                      name={groupName}
                      value={provider.id}
                      checked={providerId === provider.id}
                      disabled={blocked || disabled}
                      onChange={() => onProviderChange(provider.id)}
                    />
                    <span className="chat-option__dot" data-status={state} aria-hidden="true" />
                    <span className="chat-option__body">
                      <span className="chat-option__name">
                        {provider.name}
                        <span className="mono chat-option__id">{provider.id}</span>
                      </span>
                      <span className="chat-option__meta">
                        <span className="chat-option__status">{STATE_LABELS[state]}</span>
                        {provider.notes ? ` · ${provider.notes}` : ''}
                      </span>
                      {provider.reason ? (
                        <span className="chat-option__reason">{provider.reason}</span>
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
          <ConsentControl
            required={consentRequired}
            granted={consentGranted}
            providerId={providerId}
            onConsentChange={onConsentChange}
            disabled={disabled}
            alwaysVisible
            className="chat-consent--panel"
          />
          <ModelPicker
            models={models}
            modelId={modelId}
            onModelChange={onModelChange}
            loading={modelsLoading}
            error={modelsError}
            onReload={onReloadModels}
            disabled={disabled || providerId === null}
            consentRequired={consentRequired}
            consentGranted={consentGranted}
            variant="inline"
          />
          {onOpenProviderSettings && providerId !== null ? (
            <div className="chat-popover__footer">
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  close();
                  onOpenProviderSettings(providerId);
                }}
              >
                Open provider settings
              </button>
            </div>
          ) : null}
        </div>
      )}
    </PickerPopover>
  );
}
