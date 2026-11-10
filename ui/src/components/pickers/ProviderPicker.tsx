import { ChevronDown, Cpu, RefreshCw } from 'lucide-react';
import { useId } from 'react';

import type { ModelRow, ProviderRecord } from '../../api/types';
import { providerReadiness } from '../../lib/providerReadiness';
import { modelCatalogNeedsConsent } from '../../lib/modelCatalog';
import { providerDisplayName } from '../../lib/providerNames';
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
  /** The bounded provider probe window elapsed while a row still checks. */
  providersProbeTimedOut?: boolean;
  providersRefreshing?: boolean;
  onRefreshProviders?: (() => void) | undefined;
}

function providerModelLabel(providerId: string | null, modelId: string | null): string {
  if (providerId === null) return 'Choose provider';
  if (providerId === 'local') return 'Local helper';
  const model = modelId === null || modelId === 'default' ? 'Default' : modelId;
  return `${providerDisplayName(providerId)} · ${model}`;
}

/**
 * The provider and model chip. The dialog holds the live registry rows, the
 * consent control and the model catalogue, exactly as the backend reports them.
 * A subscription row that is still being probed stays selectable; only a
 * terminal backend verdict disables it.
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
  providersProbeTimedOut = false,
  providersRefreshing = false,
  onRefreshProviders,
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
            {onRefreshProviders ? (
              <button
                type="button"
                className="chat-model__reload"
                aria-label="Check providers again"
                disabled={disabled || providersRefreshing}
                onClick={onRefreshProviders}
              >
                <RefreshCw
                  size={14}
                  strokeWidth={1.5}
                  aria-hidden="true"
                  data-spinning={providersRefreshing ? 'true' : 'false'}
                />
                Check again
              </button>
            ) : null}
            {providerId === 'local' && offline ? (
              <span className="chat-popover__note">The local helper is template-only.</span>
            ) : null}
          </div>
          {providers.length === 0 ? (
            <p className="chat-popover__note">No provider list has been reported by the backend.</p>
          ) : (
            <div className="chat-option-list" role="radiogroup" aria-label="Chat provider">
              {providers.map((provider) => {
                const readiness = providerReadiness(provider, {
                  probeTimedOut: providersProbeTimedOut,
                });
                // A not-configured provider stays selectable so the user can
                // reach its key/sign-in controls; only a terminal probe failure
                // (missing binary, sign-out, timeout) disables the row.
                const blocked =
                  readiness.blocked &&
                  readiness.kind !== 'unconfigured' &&
                  readiness.kind !== 'unprobed';
                // One short line for a provider that is not ready: the recovery
                // step when there is one, else the backend's reason. The full
                // reason stays on hover and in Settings → AI providers.
                const hint =
                  readiness.kind === 'ready' ? null : (readiness.guidance ?? readiness.reason);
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
                        <span className="chat-option__status">{readiness.label}</span>
                      </span>
                      {hint ? (
                        <span
                          className="chat-option__guidance"
                          title={readiness.reason ?? undefined}
                        >
                          {hint}
                        </span>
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
            catalogRequiresConsent={modelCatalogNeedsConsent(providerId)}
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
