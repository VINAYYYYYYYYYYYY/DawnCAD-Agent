import { Check, ChevronDown, Cpu } from 'lucide-react';
import { useId } from 'react';

import type { ModelRow, ProviderRecord } from '../../api/types';
import { providerReadiness } from '../../lib/providerReadiness';
import { modelCatalogNeedsConsent } from '../../lib/modelCatalog';
import { isReasoningEffort, usePreferences } from '../../state/preferences';
import { isLocalProviderId, providerDisplayName } from '../../lib/providerNames';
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
  /** Open Settings at one provider, e.g. from a “Set up…” row. */
  onOpenProviderSettings?: ((providerId: string) => void) | undefined;
}

function providerModelLabel(
  provider: ProviderRecord | null,
  providerId: string | null,
  modelId: string | null,
  models: readonly ModelRow[],
): string {
  if (providerId === null) return 'Choose provider';
  const name = provider ? providerDisplayName(provider.id) : providerDisplayName(providerId);
  if (isLocalProviderId(providerId)) return name;
  // The record's suggestion is the real default before a catalogue arrives.
  const model = modelId ?? (models.length === 0 ? (provider?.default_model ?? null) : null);
  return `${name} · ${model ?? 'Default'}`;
}

/**
 * The provider and model chip. Configured providers come first, then the ones
 * that run on this machine. Unconfigured providers live in a “Set up…” group
 * that opens Settings at that provider instead of pretending to be usable.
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
  const reasoning = usePreferences((state) => state.reasoningEffort);
  const setReasoning = usePreferences((state) => state.setReasoningEffort);
  const selectedProvider =
    providerId === null
      ? null
      : (providers.find((provider) => provider.id === providerId) ?? null);
  const label = providerModelLabel(selectedProvider, providerId, modelId, models);

  const selectable = providers.filter(
    (provider) => provider.configured || provider.id === providerId,
  );
  const ready = selectable.filter((provider) => !isLocalProviderId(provider.id));
  const local = selectable.filter((provider) => isLocalProviderId(provider.id));
  const unconfigured = providers.filter(
    (provider) => !provider.configured && provider.id !== providerId,
  );

  const option = (provider: ProviderRecord) => {
    const readiness = providerReadiness(provider);
    const blocked = readiness.kind === 'unavailable';
    const hint = readiness.kind === 'ready' ? null : (readiness.guidance ?? readiness.reason);
    return (
      <label
        key={provider.id}
        className="chat-option"
        data-unavailable={blocked ? 'true' : 'false'}
        title={provider.id}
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
        <span
          className="chat-option__dot"
          data-status={readiness.kind}
          aria-hidden="true"
        />
        <span className="chat-option__body">
          <span className="chat-option__name">{provider.name}</span>
          <span className="chat-option__meta">
            <span className="chat-option__status">
              {isLocalProviderId(provider.id) ? `${readiness.label} · on this machine` : readiness.label}
            </span>
          </span>
          {hint ? (
            <span className="chat-option__guidance" title={readiness.reason ?? undefined}>
              {hint}
            </span>
          ) : null}
        </span>
        {providerId === provider.id ? (
          <Check size={14} strokeWidth={2} className="chat-option__check" aria-hidden="true" />
        ) : null}
      </label>
    );
  };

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
            <>
              {ready.length + local.length === 0 ? (
                <p className="chat-popover__note">
                  No provider is configured yet. Choose one under “Set up…” below.
                </p>
              ) : (
                <div className="chat-option-list" role="radiogroup" aria-label="Chat provider">
                  {ready.map(option)}
                  {local.length > 0 ? (
                    <p className="chat-option-group">On this machine</p>
                  ) : null}
                  {local.map(option)}
                </div>
              )}
              {unconfigured.length > 0 ? (
                <div className="chat-provider-setup">
                  <p className="chat-option-group">Set up…</p>
                  <ul>
                    {unconfigured.map((provider) => (
                      <li key={provider.id}>
                        <button
                          type="button"
                          className="chat-setup-row"
                          disabled={disabled || onOpenProviderSettings === undefined}
                          onClick={() => {
                            close();
                            onOpenProviderSettings?.(provider.id);
                          }}
                        >
                          <span className="chat-setup-row__name">{provider.name}</span>
                          <span
                            className="chat-setup-row__action"
                            title={provider.key_env ? `Reads ${provider.key_env} or a saved key` : undefined}
                          >
                            {provider.key_env ? 'Add key' : 'Open settings'}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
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
            defaultModel={selectedProvider?.default_model ?? null}
            onModelChange={onModelChange}
            loading={modelsLoading}
            error={modelsError}
            onReload={onReloadModels}
            disabled={disabled || providerId === null}
            consentRequired={consentRequired}
            consentGranted={consentGranted}
            catalogRequiresConsent={modelCatalogNeedsConsent(providerId)}
            variant="inline"
          />
          {selectedProvider?.reasoning_supported ? (
            <fieldset className="chat-reasoning" disabled={disabled}>
              <legend>Reasoning effort</legend>
              <div className="chat-reasoning__options">
                {['auto', 'off', 'low', 'medium', 'high'].map((value) => (
                  <label key={value} className="chat-reasoning__option">
                    <input type="radio" name="reasoning-effort" value={value} checked={reasoning === value}
                      onChange={() => { if (isReasoningEffort(value)) setReasoning(value); }} />
                    <span>{value === 'auto' ? 'Auto' : value[0]?.toUpperCase() + value.slice(1)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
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
