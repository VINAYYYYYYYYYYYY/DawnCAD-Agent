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
  MISSING,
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
      return 'Uses the subscription session already signed in on this machine.';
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
  const canLoadModels = isChatProviderId(chatId);
  const remote = canLoadModels && chatId !== 'local';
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
    } catch (error) {
      setCatalogError(formatApiError(error));
    } finally {
      setCatalogLoading(false);
    }
  };

  const catalogOptions = [
    { value: 'default', label: 'Provider default' },
    ...(catalog?.models ?? []).map((model) => ({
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
      <header className="settings-provider__head">
        <div className="settings-provider__identity">
          <h4 className="settings-provider__name">{provider.name}</h4>
          <span className="settings-provider__id">{provider.id}</span>
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </header>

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

      {provider.notes ? <p className="settings-provider__notes">{provider.notes}</p> : null}
      {readiness.reason ? (
        <p className="settings-provider__reason">{readiness.reason}</p>
      ) : null}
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
              ? 'No key is stored in Kala; the CLI keeps its own session.'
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

export function ModelsSection({
  settings,
  settingsLoading,
  settingsError,
  onRefreshSettings,
  onSaveKey,
  onClearKey,
  defaultModels,
  onDefaultModelChange,
  providersLoading = false,
  providersProbeTimedOut = false,
  onRefreshProviders,
  providers: liveProviders,
}: ModelsSectionProps) {
  const providers = liveProviders
    ? foldProviderRecords(liveProviders)
    : settings
      ? foldProviderRecords(settings.providers)
      : [];
  const credentials = settings?.credentials ?? [];
  const busy = settingsLoading || providersLoading;
  const refreshProviderStatus = onRefreshProviders ?? onRefreshSettings;

  return (
    <SettingsSectionShell
      title="Models & API keys"
      description="Provider status and credentials. Key entry is one-way: the backend never returns a key, so this window can only show whether a credential exists and where it comes from."
    >
      <SettingsNotice>
        Keys are sent once to the local backend and stored on this machine. They are never returned
        to this window, never logged and never placed in browser storage.
      </SettingsNotice>

      {settingsLoading && providers.length === 0 ? (
        <Skeleton rows={4} label="Loading provider records" />
      ) : null}

      {settingsError ? (
        <SettingsNotice tone="error" role="alert">
          <div className="settings-inline-error">
            <span>{settingsError}</span>
            <Button size="sm" onClick={onRefreshSettings}>
              Retry
            </Button>
          </div>
        </SettingsNotice>
      ) : null}

      {!settingsLoading && !settingsError && providers.length === 0 ? (
        <SettingsNotice tone="warning">
          The backend reported no provider records.
        </SettingsNotice>
      ) : null}

      <SettingsGroup
        title="Providers"
        description={
          providers.length > 0
            ? `${providers.length} routes reported by the backend. A checking row is a live probe result, never a claim of availability.`
            : undefined
        }
        actions={
          <Button
            size="sm"
            variant="ghost"
            loading={busy}
            onClick={refreshProviderStatus}
          >
            Check again
          </Button>
        }
      >
        {providers.map((provider) => (
          <ProviderCard
            key={provider.id}
            provider={provider}
            credential={credentialFor(credentials, provider.id)}
            probeTimedOut={providersProbeTimedOut}
            onRefreshProviders={refreshProviderStatus}
            providersRefreshing={busy}
            defaultModel={defaultModels?.[provider.id] ?? null}
            onDefaultModelChange={onDefaultModelChange}
            onSaveKey={onSaveKey}
            onClearKey={onClearKey}
          />
        ))}
      </SettingsGroup>

      <SettingsGroup title="What this window can and cannot show">
        <ul className="settings-bullets">
          <li>Configured or not, and the credential source, are backend facts.</li>
          <li>
            The key itself is never readable after it is saved. Clearing and replacing are the only
            actions.
          </li>
          <li>
            A remote model catalog is requested only after you tick the provider&apos;s consent box
            and choose Load models.
          </li>
          <li>
            A legacy <code>codex</code> row is folded into <code>codex_cli</code>; the same route is
            never listed twice.
          </li>
        </ul>
        {providers.some((provider) => provider.available === null) ? (
          <p className="settings-section__hint">
            Availability shows {MISSING} for a provider the backend did not probe; it is never
            assumed to be available.
          </p>
        ) : null}
      </SettingsGroup>
    </SettingsSectionShell>
  );
}
