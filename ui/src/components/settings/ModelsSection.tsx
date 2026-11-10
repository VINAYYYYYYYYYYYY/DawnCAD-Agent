import { providerDisplayName } from '../../lib/providerNames';
import { ChevronDown } from 'lucide-react';
import { useState } from 'react';

import { formatApiError } from '../../api/errors';
import { foldProviderRecords, listModels } from '../../api/providers';
import type { CredentialProvider } from '../../api/settings';
import type {
  CredentialStatus,
  ModelCatalog,
  ProviderRecord,
  SettingsResponse,
} from '../../api/types';
import { formatCount } from '../../lib/format';
import type { CredentialSource } from '../../api/types';
import { foldChatProviderId, isChatProviderId } from '../../lib/ids';
import { providerReadiness } from '../../lib/providerReadiness';
import type { ProviderReadiness } from '../../lib/providerReadiness';
import { Badge } from '../shared/Badge';
import type { BadgeTone } from '../shared/Badge';
import { Button } from '../shared/Button';
import { Confirm } from '../shared/Confirm';
import { Input } from '../shared/Input';
import { Select } from '../shared/Select';
import { Skeleton } from '../shared/Skeleton';
import {
  SettingsGroup,
  SettingsNotice,
  SettingsSectionShell,
} from './settings-ui';

export interface ModelsSectionProps {
  settings: SettingsResponse | null;
  settingsLoading: boolean;
  settingsError: string | null;
  onRefreshSettings(): void;
  onSaveKey(provider: CredentialProvider, apiKey: string): Promise<void>;
  onClearKey(provider: CredentialProvider): Promise<void>;
  /** Optional per-provider last-used model ids, persisted by the app shell. */
  defaultModels?: Readonly<Record<string, string | null>> | undefined;
  onDefaultModelChange?: ((providerId: string, modelId: string | null) => void) | undefined;
  /** The live provider query is fetching a new probe verdict. */
  providersLoading?: boolean | undefined;
  /** The bounded probe window elapsed while a row still checks. */
  providersProbeTimedOut?: boolean | undefined;
  /** Re-probe every subscription CLI now (and refresh the settings rows). */
  onRefreshProviders?: (() => void) | undefined;
  /** The live provider registry; its probe verdicts win over stale settings. */
  providers?: readonly ProviderRecord[] | undefined;
}

function isKeyProvider(value: string): value is CredentialProvider {
  return value === 'openai' || value === 'openrouter';
}

function credentialFor(
  credentials: readonly CredentialStatus[],
  providerId: string,
): CredentialStatus | null {
  return (
    credentials.find(
      (entry) =>
        entry.provider === providerId ||
        (providerId === 'codex_cli' && entry.provider === 'codex'),
    ) ?? null
  );
}

function sourceSentence(source: CredentialSource, envVar: string): string {
  switch (source) {
    case 'stored':
      return `Key stored in Studio settings (${envVar})`;
    case 'environment':
      return `Key loaded from the environment (${envVar})`;
    case 'subscription':
      return "Uses the CLI's own sign-in session; no API key is stored in Dawn CAD.";
    default:
      return 'No credential';
  }
}

interface ProviderStatus {
  label: string;
  tone: BadgeTone;
}

function statusOf(readiness: ProviderReadiness): ProviderStatus {
  return { label: readiness.badgeLabel, tone: readiness.tone };
}

/** Do not let a backend detail line echo a key back into this window. */
function redact(text: string, secret: string): string {
  if (secret.length === 0) return text;
  return text.split(secret).join('••••');
}

function ProviderCard({
  provider,
  credential,
  probeTimedOut,
  onRefreshProviders,
  providersRefreshing,
  defaultModel,
  onDefaultModelChange,
  onSaveKey,
  onClearKey,
}: {
  provider: ProviderRecord;
  credential: CredentialStatus | null;
  probeTimedOut: boolean;
  onRefreshProviders?: (() => void) | undefined;
  providersRefreshing: boolean;
  defaultModel?: string | null;
  onDefaultModelChange?: ((providerId: string, modelId: string | null) => void) | undefined;
  onSaveKey(provider: CredentialProvider, apiKey: string): Promise<void>;
  onClearKey(provider: CredentialProvider): Promise<void>;
}) {
  const keyProvider = isKeyProvider(provider.id) ? provider.id : null;
  const chatId = foldChatProviderId(provider.id);
  const canLoadModels = isChatProviderId(chatId) && chatId !== 'local';
  const remote = keyProvider !== null || chatId === 'opencode_cli';
  const readiness = providerReadiness(provider, { probeTimedOut });
  const status = statusOf(readiness);

  const [draft, setDraft] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const [consent, setConsent] = useState(false);
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const clearDraft = (): void => {
    setDraft('');
    setShowKey(false);
  };

  const save = async (): Promise<void> => {
    const secret = draft;
    if (!keyProvider || secret.length === 0 || saving) return;
    // The key leaves the component before the request starts, so a refusal
    // never leaves it on screen (SPEC §5.10.2, §7.7).
    clearDraft();
    setSaved(false);
    setKeyError(null);
    setSaving(true);
    try {
      await onSaveKey(keyProvider, secret);
      setSaved(true);
    } catch (error) {
      setKeyError(redact(formatApiError(error), secret));
    } finally {
      setSaving(false);
    }
  };

  const clearStored = async (): Promise<void> => {
    if (!keyProvider) return;
    setClearing(true);
    setKeyError(null);
    setSaved(false);
    try {
      await onClearKey(keyProvider);
      clearDraft();
      setConfirmClear(false);
    } catch (error) {
      setKeyError(formatApiError(error));
      setConfirmClear(false);
    } finally {
      setClearing(false);
    }
  };

  const loadCatalog = async (): Promise<void> => {
    if (!canLoadModels || catalogLoading) return;
    if (remote && !consent) return;
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const result = await listModels(chatId, remote && consent);
      setCatalog(result);
      setCatalogError(result.error ?? null);
    } catch (error) {
      setCatalogError(formatApiError(error));
    } finally {
      setCatalogLoading(false);
    }
  };

  const catalogOptions = [
    { value: 'default', label: 'Provider default' },
    ...(catalog?.models ?? []).filter((model) => model.id !== 'default').map((model) => ({
      value: model.id,
      label: model.name,
      meta: model.free ? 'free' : undefined,
    })),
  ];
  if (defaultModel && !catalogOptions.some((option) => option.value === defaultModel)) {
    catalogOptions.push({ value: defaultModel, label: defaultModel });
  }

  return (
    <article className="settings-provider" data-provider={provider.id}>
      <details className="settings-provider__disclosure" onToggle={(event) => {
        if (!event.currentTarget.open) {
          clearDraft();
          setConsent(false);
          return;
        }
        // Subscription and static catalogues are free of egress; opening the
        // card can fill the default-model list without an extra click. The
        // gated API routes still wait for the explicit consent and button.
        if (!remote && catalog === null && !catalogLoading) void loadCatalog();
      }}>
      <summary className="settings-provider__head" aria-label={`${providerDisplayName(provider.id)} settings`}>
        <div className="settings-provider__identity">
          <span className="settings-provider__name">{providerDisplayName(provider.id)}</span>
          <span className="settings-provider__id">{keyProvider ? 'API key' : provider.id === 'local' ? 'Built-in' : 'Subscription'}</span>
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
        <ChevronDown size={16} className="settings-provider__chevron" aria-hidden="true" />
      </summary>
      <div className="settings-provider__body">

      <div className="settings-provider__source">
        {credential
          ? sourceSentence(credential.source, credential.env_var)
          : provider.source
            ? `Source: ${provider.source}`
            : 'No credential'}
        {credential?.source === 'environment' ? (
          <span className="settings-provider__source-note">
            This key comes from the backend&apos;s environment. Remove it there to clear it; this
            window can only replace it with a stored key.
          </span>
        ) : null}
      </div>

      {(provider.notes || readiness.reason) ? <details className="settings-disclosure settings-provider__technical">
        <summary>Connection details</summary>
        <p className="settings-provider__notes">{provider.notes}</p>
        {readiness.reason ? <p className="settings-provider__reason">{readiness.reason}</p> : null}
      </details> : null}
      {readiness.guidance ? (
        <p className="settings-provider__guidance" role="status">
          {readiness.guidance}
          {readiness.pending && onRefreshProviders ? (
            <Button
              size="sm"
              variant="ghost"
              loading={providersRefreshing}
              onClick={onRefreshProviders}
            >
              Check again
            </Button>
          ) : null}
        </p>
      ) : null}

      {keyProvider ? (
        <div className="settings-key">
          <div className="settings-key__row">
            <Input
              type={showKey ? 'text' : 'password'}
              value={draft}
              placeholder="Paste an API key"
              aria-label={`API key for ${provider.name}`}
              hint="Sent once to the local backend. It is never returned."
              autoComplete="new-password"
              spellCheck={false}
              data-1p-ignore
              disabled={saving}
              onChange={(event) => {
                setDraft(event.target.value);
                setSaved(false);
                setKeyError(null);
              }}
              onBlur={() => setShowKey(false)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void save();
                }
              }}
            />
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={showKey}
              disabled={draft.length === 0}
              onClick={() => setShowKey((value) => !value)}
            >
              {showKey ? 'Hide key' : 'Show key'}
            </Button>
          </div>
          <div className="settings-key__actions">
            <Button
              size="sm"
              variant="primary"
              disabled={draft.length === 0}
              loading={saving}
              onClick={() => void save()}
            >
              Save key
            </Button>
            <Button
              size="sm"
              disabled={credential?.source !== 'stored' || clearing}
              onClick={() => setConfirmClear(true)}
            >
              Clear key
            </Button>
            {credential?.source === 'stored' ? (
              <span className="settings-key__hint">The stored key can be cleared.</span>
            ) : null}
          </div>
          {keyError ? (
            <p className="settings-key__error" role="alert">
              {keyError}
            </p>
          ) : null}
          {saved ? (
            <p className="settings-key__saved" role="status">
              Key saved. The field was cleared and the key cannot be read back.
            </p>
          ) : null}
        </div>
      ) : (
        <p className="settings-provider__cli">
          {provider.id === 'local'
            ? 'The local helper runs on this machine; no key is involved.'
            : credential?.source === 'subscription'
              ? 'No key is stored in Dawn CAD; the CLI keeps its own session.'
              : 'No key field: this route does not accept an API key.'}
        </p>
      )}

      {canLoadModels ? (
        <div className="settings-models">
          {remote ? (
            <label className="settings-consent">
              <input
                type="checkbox"
                checked={consent}
                onChange={(event) => {
                  setConsent(event.target.checked);
                  setCatalogError(null);
                }}
              />
              <span>
                Allow this window to fetch the {provider.name} model catalog from the network. No
                catalog is requested until you choose Load models.
              </span>
            </label>
          ) : null}
          <div className="settings-models__actions">
            <Button
              size="sm"
              variant="ghost"
              loading={catalogLoading}
              disabled={remote && !consent}
              onClick={() => void loadCatalog()}
            >
              Load models
            </Button>
            {catalog ? (
              <span className="settings-models__summary">
                {formatCount(catalog.models.length)} models · source {catalog.source}
              </span>
            ) : null}
          </div>
          {catalog ? (
            <details className="settings-model-list">
              <summary>
                {formatCount(catalog.models.length)} models · source {catalog.source}
              </summary>
              {catalog.models.length === 0 ? (
                <p className="settings-section__hint">The provider reported no models.</p>
              ) : (
                <ul>
                  {catalog.models.slice(0, 100).map((model) => (
                    <li key={model.id}>
                      <span>{model.name}</span>
                      <span className="settings-model-list__id">{model.id}</span>
                      {model.free ? <Badge tone="success">free</Badge> : null}
                    </li>
                  ))}
                </ul>
              )}
              {catalog.models.length > 100 ? (
                <p className="settings-section__hint">
                  Showing the first 100 of {formatCount(catalog.models.length)}; the composer picker
                  lists the full catalog.
                </p>
              ) : null}
            </details>
          ) : null}
          {catalogError ? (
            <p className="settings-key__error" role="alert">
              {catalogError}
            </p>
          ) : null}
          {onDefaultModelChange ? (
            <Select
              label="Default model"
              ariaLabel={`Default model for ${provider.name}`}
              value={defaultModel ?? 'default'}
              onValueChange={(value) =>
                onDefaultModelChange(provider.id, value === 'default' ? null : value)
              }
              options={catalogOptions}
              placeholder="Provider default"
            />
          ) : null}
        </div>
      ) : null}

      </div></details>
      <Confirm
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title={`Clear the ${provider.name} API key?`}
        paragraph="The stored key is removed from the backend's data directory."
        consequence="A key loaded from the environment is not affected. This window cannot display the key before or after clearing it."
        confirmLabel="Clear key"
        busy={clearing}
        onConfirm={() => void clearStored()}
      />
    </article>
  );
}

export function ModelsSection({ settings, settingsLoading, settingsError, onRefreshSettings,
  onSaveKey, onClearKey, defaultModels, onDefaultModelChange, providersLoading = false,
  providersProbeTimedOut = false, onRefreshProviders, providers: liveProviders }: ModelsSectionProps) {
  const providers = foldProviderRecords(liveProviders ?? settings?.providers ?? []);
  const credentials = settings?.credentials ?? [];
  const refresh = onRefreshProviders ?? onRefreshSettings;
  const subscriptions = providers.filter((p) => p.id !== 'local' && !isKeyProvider(p.id));
  const apiProviders = providers.filter((p) => isKeyProvider(p.id));
  const localProviders = providers.filter((p) => p.id === 'local');
  // A subscription that is installed but signed out (or missing its binary)
  // gets one visible, actionable line instead of only a badge on a collapsed
  // row. These are terminal verdicts, not a probe in progress.
  const subscriptionHelp = subscriptions
    .map((provider) => ({
      provider,
      readiness: providerReadiness(provider, { probeTimedOut: providersProbeTimedOut }),
    }))
    .filter(({ readiness }) =>
      readiness.blocked &&
      !readiness.pending &&
      readiness.kind !== 'unconfigured' &&
      readiness.kind !== 'unprobed' &&
      readiness.guidance !== null,
    );
  const card = (provider: ProviderRecord) => <ProviderCard key={provider.id} provider={provider}
    credential={credentialFor(credentials, provider.id)} probeTimedOut={providersProbeTimedOut}
    onRefreshProviders={refresh} providersRefreshing={settingsLoading || providersLoading}
    defaultModel={defaultModels?.[provider.id] ?? null} onDefaultModelChange={onDefaultModelChange}
    onSaveKey={onSaveKey} onClearKey={onClearKey} />;
  return (
    <SettingsSectionShell title="AI providers" description="Use a signed-in subscription or connect an API provider. Open a provider to configure its models and credentials.">
      {settingsLoading && providers.length === 0 ? <Skeleton rows={4} label="Loading providers" /> : null}
      {settingsError ? <SettingsNotice tone="error" role="alert"><div className="settings-inline-error">
        <span>{settingsError}</span><Button size="sm" onClick={onRefreshSettings}>Retry</Button>
      </div></SettingsNotice> : null}
      {!settingsLoading && !settingsError && providers.length === 0 ? <SettingsNotice>No providers reported. <Button size="sm" onClick={refresh}>Check again</Button></SettingsNotice> : null}
      {subscriptions.length ? <SettingsGroup title="Subscriptions" description="Uses each CLI's own sign-in. No API key needed."
        actions={<Button size="sm" variant="ghost" loading={settingsLoading || providersLoading} onClick={refresh}>Check again</Button>}>
        {subscriptionHelp.map(({ provider, readiness }) => (
          <SettingsNotice key={`help-${provider.id}`} tone="warning" role="note">
            <strong>{provider.name}:</strong> {readiness.guidance}
          </SettingsNotice>
        ))}
        {subscriptions.map(card)}
      </SettingsGroup> : null}
      {apiProviders.length ? <SettingsGroup title="API providers" description="Keys are saved locally and cannot be read back.">
        {apiProviders.map(card)}
      </SettingsGroup> : null}
      {localProviders.length ? <SettingsGroup title="Built-in" description="A template helper for offline work.">
        {localProviders.map(card)}
      </SettingsGroup> : null}
    </SettingsSectionShell>
  );
}
