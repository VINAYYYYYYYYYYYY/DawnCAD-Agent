import { ChevronDown, ExternalLink, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { formatApiError } from '../../api/errors';
import { listModels } from '../../api/providers';
import type { CredentialProvider } from '../../api/settings';
import type {
  CredentialStatus,
  ModelCatalog,
  ProviderOption,
  ProviderRecord,
  SettingsResponse,
} from '../../api/types';
import { formatCount } from '../../lib/format';
import { providerDisplayName, isBuiltinProviderId, isLocalProviderId } from '../../lib/providerNames';
import {
  OTHER_PROVIDER_GROUP,
  PROVIDER_GROUPS,
  providerGroupId,
  providerGroupLabel,
} from '../../lib/providerNames';
import { providerReadiness } from '../../lib/providerReadiness';
import { Badge } from '../shared/Badge';
import type { BadgeTone } from '../shared/Badge';
import { Button } from '../shared/Button';
import { Confirm } from '../shared/Confirm';
import { Input } from '../shared/Input';
import { Select } from '../shared/Select';
import { Skeleton } from '../shared/Skeleton';
import { SettingsGroup, SettingsNotice, SettingsSectionShell } from './settings-ui';

export interface ModelsSectionProps {
  settings: SettingsResponse | null;
  settingsLoading: boolean;
  settingsError: string | null;
  onRefreshSettings(): void;
  onSaveKey(provider: CredentialProvider, apiKey: string): Promise<void>;
  onClearKey(provider: CredentialProvider): Promise<void>;
  /** Save region/resource/base URL through the same `POST /settings` route. */
  onSaveOptions?:
    | ((provider: string, options: Record<string, string | null>) => Promise<void>)
    | undefined;
  /** Optional per-provider last-used model ids, persisted by the app shell. */
  defaultModels?: Readonly<Record<string, string | null>> | undefined;
  onDefaultModelChange?: ((providerId: string, modelId: string | null) => void) | undefined;
  /** The live provider registry; a saved key updates it without a reload. */
  providers?: readonly ProviderRecord[] | undefined;
  /** Open (and scroll to) one provider, e.g. from the composer's "Set up…" row. */
  focusProviderId?: string | null | undefined;
}

function credentialFor(
  credentials: readonly CredentialStatus[],
  providerId: string,
): CredentialStatus | null {
  return credentials.find((entry) => entry.provider === providerId) ?? null;
}

function sourceSentence(source: CredentialStatus['source'], envVar: string): string {
  switch (source) {
    case 'stored':
      return `Key stored in Studio settings (${envVar})`;
    case 'environment':
      return `Key loaded from the environment (${envVar})`;
    default:
      return 'No key is stored for this provider.';
  }
}

interface ProviderStatus {
  label: string;
  tone: BadgeTone;
}

function statusOf(provider: ProviderRecord): ProviderStatus {
  return provider.configured
    ? { label: 'Configured', tone: 'success' }
    : { label: 'Not configured', tone: 'neutral' };
}

/** Do not let a backend detail line echo a key back into this window. */
function redact(text: string, secret: string): string {
  if (secret.length === 0) return text;
  return text.split(secret).join('••••');
}

function optionDraft(provider: ProviderRecord): Record<string, string> {
  const draft: Record<string, string> = {};
  for (const option of provider.options) draft[option.name] = option.value ?? '';
  return draft;
}

function optionValues(
  options: readonly ProviderOption[],
  draft: Readonly<Record<string, string>>,
): Record<string, string | null> {
  const values: Record<string, string | null> = {};
  for (const option of options) {
    const value = (draft[option.name] ?? '').trim();
    values[option.name] = value.length === 0 ? null : value;
  }
  return values;
}

function ProviderCard({
  provider,
  credential,
  focus,
  defaultModel,
  onDefaultModelChange,
  onSaveKey,
  onClearKey,
  onSaveOptions,
}: {
  provider: ProviderRecord;
  credential: CredentialStatus | null;
  focus: boolean;
  defaultModel?: string | null;
  onDefaultModelChange?: ((providerId: string, modelId: string | null) => void) | undefined;
  onSaveKey(provider: CredentialProvider, apiKey: string): Promise<void>;
  onClearKey(provider: CredentialProvider): Promise<void>;
  onSaveOptions?:
    | ((provider: string, options: Record<string, string | null>) => Promise<void>)
    | undefined;
}) {
  const readiness = providerReadiness(provider);
  const status = statusOf(provider);
  const cardRef = useRef<HTMLElement | null>(null);
  const [expanded, setExpanded] = useState(false);

  const keyProvider = provider.kind === 'api_key' ? provider.id : null;
  const canLoadModels = !isBuiltinProviderId(provider.id);
  const remote = !isLocalProviderId(provider.id);

  const [draft, setDraft] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const [optionDrafts, setOptionDrafts] = useState<Record<string, string>>(() =>
    optionDraft(provider),
  );
  const [optionsSaving, setOptionsSaving] = useState(false);
  const [optionsSaved, setOptionsSaved] = useState(false);
  const [optionsError, setOptionsError] = useState<string | null>(null);

  const [consent, setConsent] = useState(false);
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const optionsKey = JSON.stringify(provider.options);
  useEffect(() => {
    setOptionDrafts(optionDraft(provider));
  }, [optionsKey]);

  useEffect(() => {
    if (!focus) return;
    setExpanded(true);
    const node = cardRef.current;
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [focus]);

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

  const saveOptions = async (): Promise<void> => {
    if (!onSaveOptions || optionsSaving) return;
    setOptionsSaving(true);
    setOptionsSaved(false);
    setOptionsError(null);
    try {
      await onSaveOptions(provider.id, optionValues(provider.options, optionDrafts));
      setOptionsSaved(true);
    } catch (error) {
      setOptionsError(formatApiError(error));
    } finally {
      setOptionsSaving(false);
    }
  };

  const loadCatalog = async (): Promise<void> => {
    if (!canLoadModels || catalogLoading) return;
    if (remote && !consent) return;
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const result = await listModels(provider.id, remote && consent);
      setCatalog(result);
      setCatalogError(result.error ?? null);
    } catch (error) {
      setCatalogError(formatApiError(error));
    } finally {
      setCatalogLoading(false);
    }
  };

  const modelOptions = [
    { value: 'default', label: 'Provider default', meta: undefined },
    ...(provider.default_model && provider.default_model !== 'default'
      ? [
          {
            value: provider.default_model,
            label: `Suggested: ${provider.default_model}`,
            meta: undefined,
          },
        ]
      : []),
    ...(catalog?.models ?? [])
      .filter((model) => model.id !== 'default' && model.id !== provider.default_model)
      .map((model) => ({
        value: model.id,
        label: model.name,
        meta: model.free ? 'free' : undefined,
      })),
  ];
  if (defaultModel && !modelOptions.some((option) => option.value === defaultModel)) {
    modelOptions.push({ value: defaultModel, label: defaultModel, meta: undefined });
  }

  const kindLabel =
    provider.kind === 'api_key' ? 'API key' : provider.kind === 'local' ? 'Local' : 'Built-in';

  return (
    <article className="settings-provider" data-provider={provider.id} ref={cardRef}>
      <details
        className="settings-provider__disclosure"
        open={expanded}
        onToggle={(event) => {
          const open = event.currentTarget.open;
          setExpanded(open);
          if (!open) {
            clearDraft();
            setConsent(false);
            return;
          }
          // Local catalogues are free of egress; opening the card can fill the
          // model list without another click. Remote catalogues stay gated.
          if (!remote && catalog === null && !catalogLoading) void loadCatalog();
        }}
      >
        <summary
          className="settings-provider__head"
          aria-label={`${providerDisplayName(provider.id)} settings`}
        >
          <div className="settings-provider__identity">
            <span className="settings-provider__name">
              {providerDisplayName(provider.id)}
            </span>
            <span className="settings-provider__id">{kindLabel}</span>
          </div>
          <Badge tone={status.tone}>{status.label}</Badge>
          <ChevronDown size={16} className="settings-provider__chevron" aria-hidden="true" />
        </summary>
        <div className="settings-provider__body">
          <div className="settings-provider__source">
            {credential
              ? sourceSentence(credential.source, credential.env_var)
              : provider.kind === 'api_key'
                ? 'No key is stored for this provider.'
                : provider.kind === 'local'
                  ? 'No key is needed; this provider runs on this machine.'
                  : 'The built-in helper needs no key.'}
            {credential?.source === 'environment' ? (
              <span className="settings-provider__source-note">
                This key comes from the backend&apos;s environment. Remove it there to clear it;
                this window can only replace it with a stored key.
              </span>
            ) : null}
          </div>

          {provider.key_env ? (
            <p className="settings-provider__hint">
              Environment variable: <code>{provider.key_env}</code>
            </p>
          ) : null}

          {provider.key_url ? (
            <p className="settings-provider__hint">
              <a
                className="settings-link"
                href={provider.key_url}
                target="_blank"
                rel="noreferrer noopener"
              >
                Get a key <ExternalLink size={12} strokeWidth={1.5} aria-hidden="true" />
              </a>
            </p>
          ) : null}

          {provider.notes || readiness.reason ? (
            <details className="settings-disclosure settings-provider__technical">
              <summary>Connection details</summary>
              <p className="settings-provider__notes">{provider.notes}</p>
              {readiness.reason ? (
                <p className="settings-provider__reason">{readiness.reason}</p>
              ) : null}
            </details>
          ) : null}
          {readiness.guidance ? (
            <p className="settings-provider__guidance" role="status">
              {readiness.guidance}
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
              {provider.kind === 'local'
                ? 'This provider runs on this machine; no key is involved.'
                : 'The local helper runs on this machine; no key is involved.'}
            </p>
          )}

          {provider.options.length > 0 ? (
            <div className="settings-options">
              <div className="settings-options__fields">
                {provider.options.map((option) => (
                  <Input
                    key={option.name}
                    label={`${option.label}${option.required ? ' (required)' : ''}`}
                    value={optionDrafts[option.name] ?? ''}
                    placeholder={option.placeholder ?? undefined}
                    aria-label={`${option.label} for ${provider.name}`}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={optionsSaving}
                    onChange={(event) => {
                      setOptionDrafts((current) => ({
                        ...current,
                        [option.name]: event.target.value,
                      }));
                      setOptionsSaved(false);
                      setOptionsError(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void saveOptions();
                      }
                    }}
                  />
                ))}
              </div>
              {onSaveOptions ? (
                <div className="settings-options__actions">
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={optionsSaving}
                    onClick={() => void saveOptions()}
                  >
                    Save options
                  </Button>
                  {optionsSaved ? (
                    <span className="settings-key__saved" role="status">
                      Options saved.
                    </span>
                  ) : null}
                </div>
              ) : null}
              {optionsError ? (
                <p className="settings-key__error" role="alert">
                  {optionsError}
                </p>
              ) : null}
            </div>
          ) : null}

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
                    Allow this window to fetch the {provider.name} model catalog from the network.
                    No catalog is requested until you choose Load models.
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
                      Showing the first 100 of {formatCount(catalog.models.length)}; the composer
                      picker lists the full catalog.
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
                  options={modelOptions}
                  placeholder="Provider default"
                />
              ) : null}
            </div>
          ) : null}
        </div>
      </details>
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

function matchesQuery(provider: ProviderRecord, needle: string): boolean {
  if (needle.length === 0) return true;
  return (
    provider.name.toLowerCase().includes(needle) ||
    provider.id.toLowerCase().includes(needle) ||
    (provider.key_env ?? '').toLowerCase().includes(needle) ||
    providerGroupLabel(provider.id).toLowerCase().includes(needle)
  );
}

export function ModelsSection({
  settings,
  settingsLoading,
  settingsError,
  onRefreshSettings,
  onSaveKey,
  onClearKey,
  onSaveOptions,
  defaultModels,
  onDefaultModelChange,
  providers: liveProviders,
  focusProviderId = null,
}: ModelsSectionProps) {
  const providers = liveProviders ?? settings?.providers ?? [];
  const credentials = settings?.credentials ?? [];
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (focusProviderId !== null) setShowAll(true);
  }, [focusProviderId]);

  const needle = query.trim().toLowerCase();
  const filtering = needle.length > 0;
  const matched = providers.filter((provider) => matchesQuery(provider, needle));
  const hiddenUnconfigured = filtering
    ? 0
    : matched.filter((provider) => !provider.configured).length;
  const visible =
    showAll || filtering ? matched : matched.filter((provider) => provider.configured);

  const groups = [...PROVIDER_GROUPS, OTHER_PROVIDER_GROUP].map((group) => {
    const members = matched.filter((provider) => providerGroupId(provider.id) === group.id);
    return {
      ...group,
      rows: visible.filter((provider) => providerGroupId(provider.id) === group.id),
      memberCount: members.length,
      configuredCount: members.filter((provider) => provider.configured).length,
    };
  });

  const card = (provider: ProviderRecord) => (
    <ProviderCard
      key={provider.id}
      provider={provider}
      credential={credentialFor(credentials, provider.id)}
      focus={focusProviderId === provider.id}
      defaultModel={defaultModels?.[provider.id] ?? null}
      onDefaultModelChange={onDefaultModelChange}
      onSaveKey={onSaveKey}
      onClearKey={onClearKey}
      onSaveOptions={onSaveOptions}
    />
  );

  return (
    <SettingsSectionShell
      title="AI providers"
      description="Connect a provider with an API key, or use a model that runs on this machine. Keys are saved locally and cannot be read back."
    >
      {settingsLoading && providers.length === 0 ? (
        <Skeleton rows={4} label="Loading providers" />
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
        <SettingsNotice>
          No providers reported. <Button size="sm" onClick={onRefreshSettings}>Retry</Button>
        </SettingsNotice>
      ) : null}

      {providers.length > 0 ? (
        <>
          <div className="settings-search settings-search--inline">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              aria-label="Search providers"
              placeholder="Search providers…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>

          {groups.map((group) =>
            group.rows.length === 0 ? null : (
              <SettingsGroup
                key={group.id}
                title={group.label}
                description={`${group.configuredCount} of ${group.memberCount} configured.`}
              >
                {group.rows.map(card)}
              </SettingsGroup>
            ),
          )}

          {visible.length === 0 ? (
            <SettingsNotice>No provider matches “{query.trim()}”.</SettingsNotice>
          ) : null}

          {!showAll && hiddenUnconfigured > 0 ? (
            <div className="settings-inline-actions">
              <Button size="sm" variant="secondary" onClick={() => setShowAll(true)}>
                Show all providers
              </Button>
              <span className="settings-section__hint">
                {formatCount(hiddenUnconfigured)} unconfigured{' '}
                {hiddenUnconfigured === 1 ? 'provider is' : 'providers are'} hidden.
              </span>
            </div>
          ) : null}
        </>
      ) : null}
    </SettingsSectionShell>
  );
}
