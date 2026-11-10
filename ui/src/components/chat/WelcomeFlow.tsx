import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  ArrowRight,
  Check,
  ChevronLeft,
  Eye,
  EyeOff,
  RefreshCw,
  Settings2,
  X,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

import { formatApiError } from '../../api/errors';
import type { CredentialProvider } from '../../api/settings';
import type {
  CadProviderRecord,
  ModelRow,
  ProviderRecord,
  SettingsResponse,
} from '../../api/types';
import { EM_DASH, formatCount } from '../../lib/format';
import { providerReadiness } from '../../lib/providerReadiness';
import { modelCatalogNeedsConsent } from '../../lib/modelCatalog';
import type { OnboardingProps } from './Onboarding';
import { ConsentControl } from '../pickers/ConsentControl';
import { ModelPicker } from '../pickers/ModelPicker';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { Input } from '../shared/Input';
import '../../styles/chat.css';

type WelcomeStep = 0 | 1 | 2 | 3 | 4;
export type WelcomeDestination = 'chat' | 'playground';
type CheckStatus = 'passed' | 'failed' | 'skipped';

interface WelcomeConnection {
  baseUrl: string;
  mode?: 'bridge' | 'browser' | undefined;
}

export interface WelcomeFlowProps extends OnboardingProps {
  connection?: WelcomeConnection | null;
  testingConnection?: boolean;
  connectionError?: string | null;
  onTestConnection?(): void;
  settingsLoading?: boolean;
  settingsError?: string | null;
  models?: readonly ModelRow[];
  modelId?: string | null;
  onModelChange?(modelId: string | null): void;
  modelsLoading?: boolean;
  modelsError?: string | null;
  onReloadModels?(): void;
  providersProbeTimedOut?: boolean;
  providersRefreshing?: boolean;
  onRefreshProviders?(): void;
  onSaveKey?(provider: CredentialProvider, apiKey: string): Promise<void>;
  onClearKey?(provider: CredentialProvider): Promise<void>;
  consentProviderId?: string | null;
  onConsentChange?(granted: boolean): void;
  cadProviders?: readonly CadProviderRecord[];
  cadProviderId?: string | null;
  onCadProviderChange?(cadProviderId: string | null): void;
  cadLoading?: boolean;
  cadError?: string | null;
  onReprobeCad?(): void;
  onOpenPlayground?(): void;
  onFinish?(destination: WelcomeDestination): void;
  onSkip?(): void;
  initialStep?: number;
}

const STEP_TITLES = ['Connect', 'Model', 'CAD tool', 'Test', 'Done'] as const;

function normalizeStep(value: number | undefined): WelcomeStep {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(4, Math.max(0, Math.trunc(value))) as WelcomeStep;
}

function isCredentialProvider(value: string): value is CredentialProvider {
  return value === 'openai' || value === 'openrouter';
}

function credentialSentence(settings: SettingsResponse | null, providerId: string): string {
  const source = settings?.credentials.find((record) => record.provider === providerId)?.source;
  switch (source) {
    case 'stored':
      return 'Key stored by the backend.';
    case 'environment':
      return 'Set in the backend environment; remove it there.';
    case 'subscription':
      return "Uses the CLI's own sign-in. Dawn CAD never sees or stores the credential.";
    case 'none':
      return 'No credential is reported for this provider.';
    default:
      return `Credential source: ${EM_DASH}`;
  }
}

function providerCheck(
  provider: ProviderRecord | null,
  models: readonly ModelRow[] | undefined,
  modelsError: string | null,
  probeTimedOut: boolean,
): { status: CheckStatus; detail: string } {
  if (!provider) return { status: 'failed', detail: 'No provider is selected.' };
  const readiness = providerReadiness(provider, { probeTimedOut });
  if (readiness.pending) {
    return {
      status: 'skipped',
      detail: `${provider.name} is still being checked. You can continue; Send is not blocked while the probe runs.`,
    };
  }
  if (readiness.blocked) {
    return {
      status: 'failed',
      detail: `${readiness.reason ?? readiness.badgeLabel}${
        readiness.guidance ? ` ${readiness.guidance}` : ''
      }`,
    };
  }
  if (modelsError) return { status: 'failed', detail: modelsError };
  if (models !== undefined) {
    return {
      status: 'passed',
      detail: `${provider.name} · ${formatCount(models.length)} models reported`,
    };
  }
  return { status: 'passed', detail: `${provider.name} is configured.` };
}

/**
 * The first-run wizard (SPEC §5.1): connect, provider and model, CAD tool,
 * real tests and a destination. It is skippable and every fact comes from the
 * supplied backend data; the CAD target has no default.
 */
export function WelcomeFlow({
  health,
  settings,
  providers,
  selectedProviderId,
  onChooseProvider,
  onNewChat,
  onOpenSettings,
  connection = null,
  testingConnection = false,
  connectionError = null,
  onTestConnection,
  settingsLoading = false,
  settingsError = null,
  models,
  modelId = null,
  onModelChange,
  modelsLoading = false,
  modelsError = null,
  onReloadModels,
  providersProbeTimedOut = false,
  providersRefreshing = false,
  onRefreshProviders,
  onSaveKey,
  onClearKey,
  consentProviderId = null,
  onConsentChange,
  cadProviders,
  cadProviderId = null,
  onCadProviderChange,
  cadLoading = false,
  cadError = null,
  onReprobeCad,
  onOpenPlayground,
  onFinish,
  onSkip,
  initialStep,
}: WelcomeFlowProps) {
  const [step, setStep] = useState<WelcomeStep>(() => normalizeStep(initialStep));
  const [destination, setDestination] = useState<WelcomeDestination>('chat');
  const [cadSkipped, setCadSkipped] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [keyVisible, setKeyVisible] = useState(false);
  const [keySaving, setKeySaving] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [keySaved, setKeySaved] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const groupName = useId();
  const continueReasonId = useId();

  const selectedProvider =
    selectedProviderId === null
      ? null
      : providers.find((provider) => provider.id === selectedProviderId) ?? null;
  const keyProvider =
    selectedProviderId !== null && isCredentialProvider(selectedProviderId)
      ? selectedProviderId
      : null;
  const credentialSource = keyProvider
    ? settings?.credentials.find((record) => record.provider === keyProvider)?.source ?? 'none'
    : 'none';
  const consentGranted =
    selectedProviderId !== null && consentProviderId === selectedProviderId;
  const consentRequired = selectedProviderId !== null && selectedProviderId !== 'local';
  const needsModel = selectedProviderId === 'openai' || selectedProviderId === 'openrouter';

  useEffect(() => {
    bodyRef.current?.focus();
  }, [step]);

  useEffect(() => {
    setApiKey('');
    setKeyVisible(false);
    setKeyError(null);
    setKeySaved(false);
  }, [selectedProviderId]);

  useEffect(() => {
    if (selectedProviderId !== null || providers.length === 0) return;
    const candidate = providers.find(
      (provider) => provider.configured && provider.available === true,
    );
    if (candidate) onChooseProvider(candidate.id);
  }, [onChooseProvider, providers, selectedProviderId]);

  const consentReady = onConsentChange === undefined || !consentRequired || consentGranted;
  const modelReady = !needsModel || onModelChange === undefined || modelId !== null;
  const cadReady =
    cadProviders === undefined || onCadProviderChange === undefined || cadSkipped || cadProviderId !== null;

  const backendCheck: { status: CheckStatus; detail: string } = health
    ? {
        status: 'passed',
        detail: `${health.service} v${health.version} · design ${
          health.design_available === undefined
            ? 'not reported'
            : health.design_available
              ? 'available'
              : 'unavailable'
        } · STEP ${health.step_available ? 'available' : 'unavailable'}`,
      }
    : { status: 'failed', detail: 'No health response has been received.' };

  const providerTest = providerCheck(
    selectedProvider,
    models,
    modelsError,
    providersProbeTimedOut,
  );
  const selectedProviderReadiness =
    selectedProvider === null
      ? null
      : providerReadiness(selectedProvider, { probeTimedOut: providersProbeTimedOut });

  const selectedCad =
    cadProviderId === null
      ? null
      : cadProviders?.find((provider) => provider.id === cadProviderId) ?? null;
  const cadCheck: { status: CheckStatus; detail: string } = !health
    ? { status: 'skipped', detail: 'CAD cannot be checked before the backend connects.' }
    : cadProviders === undefined
      ? { status: 'skipped', detail: 'CAD providers are chosen in the composer.' }
      : cadProviderId === null
        ? { status: 'skipped', detail: 'No CAD tool selected.' }
        : selectedCad === null
          ? { status: 'failed', detail: `CAD provider ${cadProviderId} was not reported.` }
          : selectedCad.available
            ? {
                status: 'passed',
                detail: `${selectedCad.name}${selectedCad.version ? ` ${selectedCad.version}` : ''}`,
              }
            : { status: 'failed', detail: selectedCad.reason ?? `${selectedCad.name} is unavailable.` };

  let continueReason: string | null = null;
  if (step === 0 && !health) {
    continueReason = connection
      ? 'Test the connection before continuing.'
      : 'Connect to the local backend before continuing.';
  }
  if (step === 1) {
    if (!selectedProvider) continueReason = 'Choose a provider before continuing.';
    else if (selectedProviderReadiness?.blocked) {
      continueReason = `${selectedProvider.name}: ${
        selectedProviderReadiness.reason ?? selectedProviderReadiness.badgeLabel
      }${selectedProviderReadiness.guidance ? ` ${selectedProviderReadiness.guidance}` : ''}`;
    } else if (!consentReady) {
      continueReason = `Grant consent for ${selectedProvider.name} before continuing.`;
    } else if (!modelReady) {
      continueReason = `Choose a model for ${selectedProvider.name} before continuing.`;
    }
  }
  if (step === 2 && !cadReady) {
    continueReason = 'Select a CAD tool, or choose Skip for now.';
  }
  if (step === 3 && backendCheck.status !== 'passed') {
    continueReason = 'The backend check must pass before finishing.';
  }
  if (step === 3 && providerTest.status === 'failed') {
    continueReason = 'The provider check must pass before finishing.';
  }

  const finish = (): void => {
    if (onFinish) {
      onFinish(destination);
      return;
    }
    if (destination === 'playground' && onOpenPlayground) {
      onOpenPlayground();
      return;
    }
    onNewChat();
  };

  const advance = (): void => {
    if (continueReason !== null) return;
    if (step === 4) {
      finish();
      return;
    }
    setStep((current) => (current + 1) as WelcomeStep);
  };

  const skip = (): void => {
    if (onSkip) {
      onSkip();
      return;
    }
    onNewChat();
  };

  const saveKey = async (): Promise<void> => {
    if (!keyProvider || !onSaveKey || apiKey.trim().length === 0) return;
    setKeySaving(true);
    setKeyError(null);
    try {
      await onSaveKey(keyProvider, apiKey);
      setApiKey('');
      setKeyVisible(false);
      setKeySaved(true);
    } catch (error) {
      setKeyError(formatApiError(error));
    } finally {
      setKeySaving(false);
    }
  };

  const clearKey = async (): Promise<void> => {
    if (!keyProvider || !onClearKey) return;
    setKeySaving(true);
    setKeyError(null);
    try {
      await onClearKey(keyProvider);
      setKeySaved(false);
    } catch (error) {
      setKeyError(formatApiError(error));
    } finally {
      setKeySaving(false);
    }
  };

  const summary = useMemo(
    () => ({
      origin: connection?.baseUrl ?? EM_DASH,
      mode: connection
        ? connection.mode === 'bridge'
          ? 'Desktop app'
          : connection.mode === 'browser'
            ? 'Browser'
            : EM_DASH
        : EM_DASH,
      provider:
        selectedProviderId === null
          ? EM_DASH
          : `${selectedProviderId} · ${modelId ?? 'default'}`,
      cad: selectedCad
        ? `${selectedCad.name}${selectedCad.version ? ` ${selectedCad.version}` : ''}`
        : cadProviderId === null
          ? cadSkipped
            ? 'No CAD tool (skipped)'
            : 'No CAD tool selected'
          : cadProviderId,
      consent:
        selectedProviderId === null
          ? EM_DASH
          : selectedProviderId === 'local'
            ? 'Not required (local helper)'
            : onConsentChange === undefined
              ? 'Requested in the composer'
              : consentGranted
                ? 'Granted for this session'
                : 'Not granted',
    }),
    [
      cadProviderId,
      cadSkipped,
      connection,
      consentGranted,
      modelId,
      onConsentChange,
      selectedCad,
      selectedProviderId,
    ],
  );

  return (
    <DialogPrimitive.Root open>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="welcome-overlay" />
        <DialogPrimitive.Content
          className="welcome-card"
          onEscapeKeyDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <div className="welcome-card__head">
            <div>
              <DialogPrimitive.Title className="welcome-title">Dawn CAD</DialogPrimitive.Title>
              <DialogPrimitive.Description className="visually-hidden">
                Set up the local connection, a model provider and an optional CAD tool.
              </DialogPrimitive.Description>
            </div>
            <button
              type="button"
              className="icon-btn icon-btn--sm"
              aria-label="Close setup"
              onClick={skip}
            >
              <X size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>

          <div className="welcome-card__body">
            <ol className="welcome-rail" aria-label="Setup steps">
              {STEP_TITLES.map((title, index) => {
                const state = index < step ? 'done' : index === step ? 'current' : 'pending';
                return (
                  <li
                    key={title}
                    className="welcome-rail__item"
                    data-state={state}
                    aria-current={index === step ? 'step' : undefined}
                  >
                    <span className="welcome-rail__number" aria-hidden="true">
                      {state === 'done' ? <Check size={12} strokeWidth={2} /> : index + 1}
                    </span>
                    <span className="welcome-rail__title">{title}</span>
                  </li>
                );
              })}
            </ol>

            <div
              ref={bodyRef}
              className="welcome-content"
              tabIndex={-1}
              key={step}
              aria-label={`Step ${step + 1}: ${STEP_TITLES[step]}`}
            >
              <h2 className="welcome-step__title">
                {step === 0
                  ? 'Connect to the local backend'
                  : step === 1
                    ? 'Choose a model provider'
                    : step === 2
                      ? 'Choose a CAD tool'
                      : step === 3
                        ? 'Test the setup'
                        : 'Ready to start'}
              </h2>

              {step === 0 ? (
                <div className="welcome-step">
                  <table className="welcome-facts">
                    <tbody>
                      <tr>
                        <th scope="row">Mode</th>
                        <td>{summary.mode}</td>
                      </tr>
                      <tr>
                        <th scope="row">Origin</th>
                        <td className="mono">{summary.origin}</td>
                      </tr>
                      <tr>
                        <th scope="row">Token</th>
                        <td>
                          {connection
                            ? connection.mode === 'bridge'
                              ? 'Held by the app (not displayed)'
                              : 'Held in memory (not displayed)'
                            : EM_DASH}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                  <div className="welcome-inline">
                    <Button
                      size="sm"
                      variant="ghost"
                      leadingIcon={<Settings2 size={14} strokeWidth={1.5} />}
                      onClick={() => onOpenSettings('connection')}
                    >
                      Connection settings
                    </Button>
                    {onTestConnection ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={testingConnection}
                        onClick={onTestConnection}
                      >
                        Test connection
                      </Button>
                    ) : null}
                    {health ? (
                      <span className="welcome-ok">
                        <Check size={14} strokeWidth={1.5} aria-hidden="true" />
                        {`Health ok · backend v${health.version}`}
                      </span>
                    ) : null}
                  </div>
                  {connectionError ? (
                    <p className="welcome-error" role="alert">
                      {connectionError}
                    </p>
                  ) : null}
                  {health ? (
                    <p className="welcome-note">
                      {health.service} v{health.version} · design{' '}
                      {health.design_available === undefined
                        ? 'not reported'
                        : health.design_available
                          ? 'available'
                          : 'unavailable'}{' '}
                      · STEP {health.step_available ? 'available' : 'unavailable'}
                    </p>
                  ) : (
                    <p className="welcome-note">
                      No health response yet. The boot card handles a missing session token.
                    </p>
                  )}
                  <p className="welcome-note">
                    The token stays in memory for this session. It is never stored, shown or logged,
                    and it changes when the backend restarts.
                  </p>
                </div>
              ) : null}

              {step === 1 ? (
                <div className="welcome-step">
                  {settingsLoading ? <p className="welcome-note">Loading provider settings…</p> : null}
                  {settingsError ? (
                    <p className="welcome-error" role="alert">
                      {settingsError}
                    </p>
                  ) : null}
                  {providers.length === 0 ? (
                    <p className="welcome-note">No provider list has been reported by the backend.</p>
                  ) : (
                    <>
                      <div className="welcome-inline">
                        <span className="welcome-note">
                          A checking row is a live probe; it is never marked available before the
                          CLI answers.
                        </span>
                        {onRefreshProviders ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={providersRefreshing}
                            leadingIcon={<RefreshCw size={14} strokeWidth={1.5} />}
                            onClick={onRefreshProviders}
                          >
                            Check again
                          </Button>
                        ) : null}
                      </div>
                      <div className="welcome-rows" role="radiogroup" aria-label="Chat provider">
                      {providers.map((provider) => {
                        const readiness = providerReadiness(provider, {
                          probeTimedOut: providersProbeTimedOut,
                        });
                        // Not-configured rows remain selectable so their key
                        // and sign-in controls stay reachable in the wizard.
                        const blocked =
                          readiness.blocked &&
                          readiness.kind !== 'unconfigured' &&
                          readiness.kind !== 'unprobed';
                        return (
                          <label
                            key={provider.id}
                            className="welcome-row"
                            data-selected={provider.id === selectedProviderId ? 'true' : 'false'}
                            data-unavailable={blocked ? 'true' : 'false'}
                          >
                            <input
                              className="visually-hidden"
                              type="radio"
                              name={groupName}
                              value={provider.id}
                              checked={provider.id === selectedProviderId}
                              disabled={blocked}
                              onChange={() => onChooseProvider(provider.id)}
                            />
                            <span className="welcome-row__main">
                              <span className="welcome-row__title">
                                {provider.name}
                                <span className="mono welcome-row__id">{provider.id}</span>
                              </span>
                              {provider.notes ? (
                                <span className="welcome-row__note">{provider.notes}</span>
                              ) : null}
                              <span className="welcome-row__note">
                                {credentialSentence(settings, provider.id)}
                              </span>
                              {readiness.reason ? (
                                <span className="welcome-row__reason">{readiness.reason}</span>
                              ) : null}
                              {readiness.guidance ? (
                                <span className="welcome-row__reason">{readiness.guidance}</span>
                              ) : null}
                            </span>
                            <Badge tone={readiness.tone}>{readiness.badgeLabel}</Badge>
                          </label>
                        );
                      })}
                      </div>
                    </>
                  )}

                  {selectedProviderId !== null && consentRequired && onConsentChange ? (
                    <ConsentControl
                      required={consentRequired}
                      granted={consentGranted}
                      providerId={selectedProviderId}
                      onConsentChange={onConsentChange}
                      alwaysVisible
                    />
                  ) : null}
                  {selectedProviderId !== null && consentRequired && !onConsentChange ? (
                    <p className="welcome-note">
                      Consent is requested in the composer before a remote turn.
                    </p>
                  ) : null}

                  {selectedProviderId !== null && keyProvider && onSaveKey ? (
                    <div className="welcome-key">
                      <div
                        className="welcome-key__field"
                        onBlur={(event) => {
                          const next = event.relatedTarget;
                          if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
                            setKeyVisible(false);
                          }
                        }}
                      >
                        <Input
                          label={`${keyProvider} API key`}
                          type={keyVisible ? 'text' : 'password'}
                          value={apiKey}
                          autoComplete="off"
                          spellCheck={false}
                          hint="The key is posted once and never shown again."
                          onChange={(event) => setApiKey(event.currentTarget.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              void saveKey();
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="welcome-key__eye"
                          aria-label={keyVisible ? 'Hide API key' : 'Show API key'}
                          aria-pressed={keyVisible}
                          onClick={() => setKeyVisible((current) => !current)}
                        >
                          {keyVisible ? (
                            <EyeOff size={16} strokeWidth={1.5} aria-hidden="true" />
                          ) : (
                            <Eye size={16} strokeWidth={1.5} aria-hidden="true" />
                          )}
                        </button>
                      </div>
                      <div className="welcome-inline">
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={keySaving}
                          disabled={apiKey.trim().length === 0}
                          onClick={() => void saveKey()}
                        >
                          Save key
                        </Button>
                        {credentialSource === 'stored' && onClearKey ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={keySaving}
                            onClick={() => void clearKey()}
                          >
                            Clear key
                          </Button>
                        ) : null}
                        {keySaved ? <span className="welcome-ok">Key saved</span> : null}
                        {credentialSource === 'environment' ? (
                          <span className="welcome-note">
                            Set in the backend environment; remove it there.
                          </span>
                        ) : null}
                      </div>
                      {keyError ? (
                        <p className="welcome-error" role="alert">
                          {keyError}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  {selectedProviderId !== null && onModelChange ? (
                    <ModelPicker
                      models={models ?? []}
                      modelId={modelId}
                      onModelChange={onModelChange}
                      loading={modelsLoading}
                      error={modelsError}
                      onReload={onReloadModels}
                      consentRequired={consentRequired}
                      consentGranted={consentGranted}
                      catalogRequiresConsent={modelCatalogNeedsConsent(selectedProviderId)}
                      variant="inline"
                    />
                  ) : selectedProviderId !== null ? (
                    <p className="welcome-note">
                      Model choice is requested in the composer, after the provider is configured.
                    </p>
                  ) : null}
                </div>
              ) : null}

              {step === 2 ? (
                <div className="welcome-step">
                  {cadProviders === undefined || onCadProviderChange === undefined ? (
                    <>
                      <p className="welcome-note">
                        CAD availability is not loaded here. No tool is selected on your behalf; you
                        can choose one in the composer.
                      </p>
                      <Button
                        size="sm"
                        variant="ghost"
                        leadingIcon={<Settings2 size={14} strokeWidth={1.5} />}
                        onClick={() => onOpenSettings('cad')}
                      >
                        Open CAD settings
                      </Button>
                    </>
                  ) : (
                    <>
                      <div className="welcome-inline">
                        <span className="welcome-note">
                          No CAD tool is selected by default. Re-probe reads the live backend list.
                        </span>
                        {onReprobeCad ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={cadLoading}
                            leadingIcon={<RefreshCw size={14} strokeWidth={1.5} />}
                            onClick={onReprobeCad}
                          >
                            Re-probe
                          </Button>
                        ) : null}
                      </div>
                      {cadError ? (
                        <p className="welcome-error" role="alert">
                          {cadError}
                        </p>
                      ) : null}
                      {cadProviders.length === 0 && !cadLoading ? (
                        <p className="welcome-note">No CAD provider was reported by the backend.</p>
                      ) : null}
                      <div className="welcome-rows" role="radiogroup" aria-label="CAD tool">
                        {cadProviders.map((provider) => (
                          <label
                            key={provider.id}
                            className="welcome-row"
                            data-selected={cadProviderId === provider.id ? 'true' : 'false'}
                            data-unavailable={provider.available ? 'false' : 'true'}
                          >
                            <input
                              className="visually-hidden"
                              type="radio"
                              name={`${groupName}-cad`}
                              value={provider.id}
                              checked={cadProviderId === provider.id}
                              disabled={!provider.available}
                              onChange={() => {
                                setCadSkipped(false);
                                onCadProviderChange?.(provider.id);
                              }}
                            />
                            <span className="welcome-row__main">
                              <span className="welcome-row__title">
                                {provider.name}
                                <span className="mono welcome-row__id">{provider.id}</span>
                              </span>
                              <span className="welcome-row__note">
                                {provider.mode} · version {provider.version ?? EM_DASH} · measured by{' '}
                                {provider.measured_by}
                              </span>
                              {provider.reason ? (
                                <span className="welcome-row__reason">{provider.reason}</span>
                              ) : null}
                            </span>
                            <Badge tone={provider.available ? 'success' : 'danger'}>
                              {provider.available ? 'Available' : 'Unavailable'}
                            </Badge>
                          </label>
                        ))}
                      </div>
                      <div className="welcome-inline">
                        <Button
                          size="sm"
                          variant={cadSkipped ? 'primary' : 'ghost'}
                          onClick={() => {
                            setCadSkipped(true);
                            onCadProviderChange?.(null);
                          }}
                        >
                          Skip for now
                        </Button>
                        {cadSkipped ? (
                          <span className="welcome-note">No CAD target will be set.</span>
                        ) : null}
                      </div>
                    </>
                  )}
                </div>
              ) : null}

              {step === 3 ? (
                <ul className="welcome-tests" aria-live="polite">
                  <TestRow
                    label="Backend"
                    status={backendCheck.status}
                    detail={backendCheck.detail}
                    onRetry={onTestConnection}
                  />
                  <TestRow
                    label="Provider"
                    status={providerTest.status}
                    detail={providerTest.detail}
                    onRetry={onReloadModels}
                  />
                  <TestRow
                    label="CAD tool"
                    status={cadCheck.status}
                    detail={cadCheck.detail}
                    onRetry={onReprobeCad}
                  />
                </ul>
              ) : null}

              {step === 4 ? (
                <div className="welcome-step">
                  <table className="welcome-facts">
                    <tbody>
                      <tr>
                        <th scope="row">Origin</th>
                        <td className="mono">{summary.origin}</td>
                      </tr>
                      <tr>
                        <th scope="row">Provider</th>
                        <td>{summary.provider}</td>
                      </tr>
                      <tr>
                        <th scope="row">CAD tool</th>
                        <td>{summary.cad}</td>
                      </tr>
                      <tr>
                        <th scope="row">Consent</th>
                        <td>{summary.consent}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div className="welcome-destinations" role="radiogroup" aria-label="Destination">
                    <label className="welcome-destination">
                      <input
                        type="radio"
                        name={`${groupName}-destination`}
                        checked={destination === 'chat'}
                        onChange={() => setDestination('chat')}
                      />
                      Start a new chat
                    </label>
                    <label className="welcome-destination">
                      <input
                        type="radio"
                        name={`${groupName}-destination`}
                        checked={destination === 'playground'}
                        disabled={!onFinish && !onOpenPlayground}
                        onChange={() => setDestination('playground')}
                      />
                      Open the primitive playground
                      {!onFinish && !onOpenPlayground ? (
                        <span className="welcome-note">Playground navigation is not available.</span>
                      ) : null}
                    </label>
                  </div>
                </div>
              ) : null}

              {continueReason ? (
                <p className="welcome-blocked" id={continueReasonId} role="status">
                  {continueReason}
                </p>
              ) : null}
            </div>
          </div>

          <div className="welcome-footer">
            <div className="welcome-footer__left">
              <button type="button" className="btn btn--ghost btn--sm" onClick={skip}>
                Set up later
              </button>
              <Button
                size="sm"
                variant="secondary"
                leadingIcon={<ChevronLeft size={14} strokeWidth={1.5} />}
                disabled={step === 0}
                onClick={() => setStep((current) => (current > 0 ? ((current - 1) as WelcomeStep) : current))}
              >
                Back
              </Button>
            </div>
            <div className="welcome-footer__right">
              <Button
                size="sm"
                variant="primary"
                disabled={continueReason !== null}
                aria-describedby={continueReason ? continueReasonId : undefined}
                leadingIcon={
                  step === 4 ? undefined : <ArrowRight size={14} strokeWidth={1.5} />
                }
                onClick={advance}
              >
                {step === 4 ? 'Finish' : 'Continue'}
              </Button>
            </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function TestRow({
  label,
  status,
  detail,
  onRetry,
}: {
  label: string;
  status: CheckStatus;
  detail: string;
  onRetry?: (() => void) | undefined;
}) {
  const tone = status === 'passed' ? 'success' : status === 'failed' ? 'danger' : 'neutral';
  const word = status === 'passed' ? 'Passed' : status === 'failed' ? 'Failed' : 'Skipped';
  return (
    <li className="welcome-test" data-status={status}>
      <span className="welcome-test__label">{label}</span>
      <span className="welcome-test__detail">{detail}</span>
      <Badge tone={tone}>{word}</Badge>
      {status === 'failed' && onRetry ? (
        <button type="button" className="btn btn--ghost btn--sm" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </li>
  );
}
