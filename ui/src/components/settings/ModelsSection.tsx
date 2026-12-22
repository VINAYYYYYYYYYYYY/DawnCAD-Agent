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
import { isReasoningEffort, usePreferences } from '../../state/preferences';
import type { ReasoningEffort } from '../../state/preferences';
import { Badge } from '../shared/Badge';
import type { BadgeTone } from '../shared/Badge';
import { Button } from '../shared/Button';
import { Confirm } from '../shared/Confirm';
import { Input } from '../shared/Input';
import { Select } from '../shared/Select';
import { Skeleton } from '../shared/Skeleton';
import {
  ChoiceGroup,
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

interface ProviderStatus {
  label: string;
  tone: BadgeTone;
}

function statusOf(provider: ProviderRecord): ProviderStatus {
  return provider.configured
    ? { label: 'Configured', tone: 'success' }
    : { label: 'Not set', tone: 'neutral' };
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
  const isLocal = provider.kind === 'local' || provider.kind === 'builtin';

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
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const result = await listModels(provider.id, remote);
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

  const sourceText =
    credential?.source === 'stored'
      ? 'Stored locally'
      : credential?.source === 'environment'
        ? `From environment (${credential.env_var})`
        : keyProvider
          ? 'No API key saved'
          : provider.kind === 'local'
            ? 'Runs on this machine; no key needed.'
            : 'Built-in helper; no key needed.';
  const guidance =
    readiness.guidance && !(keyProvider && !provider.configured)
      ? readiness.guidance.replaceAll('Settings → AI providers', 'Settings → AI & Models')
      : null;

  return (
    <article className="settings-provider" data-provider={provider.id} ref={cardRef}>
      <details
        className="settings-provider__disclosure"
        open={expanded}
        onToggle={(event) => {
          const open = event.currentTarget.open;
          setExpanded(open);
          if (!open) clearDraft();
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
            {isLocal ? <span className="settings-pill">Local</span> : null}
          </div>
          <Badge tone={status.tone}>{status.label}</Badge>
          <ChevronDown size={16} className="settings-provider__chevron" aria-hidden="true" />
        </summary>
        <div className="settings-provider__body">
          <div className="settings-provider__status">
            <span>{sourceText}</span>
            {provider.key_url ? (
              <a
                className="settings-link"
                href={provider.key_url}
                target="_blank"
                rel="noreferrer noopener"
              >
                Get a key <ExternalLink size={12} strokeWidth={1.5} aria-hidden="true" />
              </a>
            ) : null}
          </div>
          {credential?.source === 'environment' ? (
            <p className="settings-provider__source-note">
              This key comes from the backend environment. Remove it there to clear it.
            </p>
          ) : null}
          {guidance ? (
            <p className="settings-provider__guidance" role="status">
              {guidance}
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
                  hint="Saved locally on this device and never shown again."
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
                  {showKey ? 'Hide' : 'Show'}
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
                  Save
                </Button>
                <Button
                  size="sm"
                  disabled={credential?.source !== 'stored' || clearing}
                  onClick={() => setConfirmClear(true)}
                >
                  Clear
                </Button>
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
          ) : null}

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
              <div className="settings-models__row">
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
                <Button
                  size="sm"
                  variant="secondary"
                  loading={catalogLoading}
                  onClick={() => void loadCatalog()}
                >
                  Fetch models
                </Button>
              </div>
              {catalog ? (
                <p className="settings-models__status" role="status">
                  {formatCount(catalog.models.length)} models loaded
                </p>
              ) : null}
              {catalogError ? (
                <p className="settings-key__error" role="alert">
                  {catalogError}
                </p>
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
  const reasoning = usePreferences((state) => state.reasoningEffort);
  const setReasoning = usePreferences((state) => state.setReasoningEffort);
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (focusProviderId !== null) setShowAll(true);
  }, [focusProviderId]);

  const needle = query.trim().toLowerCase();
  const filtering = needle.length > 0;
  const matched = providers.filter((provider) => matchesQuery(provider, needle));
  const visible =
    showAll || filtering ? matched : matched.filter((provider) => provider.configured);

  const groups = [...PROVIDER_GROUPS, OTHER_PROVIDER_GROUP].map((group) => ({
    ...group,
    rows: visible.filter((provider) => providerGroupId(provider.id) === group.id),
  }));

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
      title="AI & Models"
      description="Connect a provider with an API key, or use a model that runs on this machine. Keys are saved locally and cannot be read back."
    >
      <SettingsGroup title="Reasoning">
        <ChoiceGroup<ReasoningEffort>
          label="Reasoning effort"
          value={reasoning}
          onChange={(value) => {
            if (isReasoningEffort(value)) setReasoning(value);
          }}
          options={[
            { value: 'auto', label: 'Auto' },
            { value: 'off', label: 'Off' },
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
          ]}
          hint="Auto adapts thinking depth per step; Off skips thinking where supported."
        />
      </SettingsGroup>

      <SettingsGroup title="Providers">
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
            No providers reported.{' '}
            <Button size="sm" onClick={onRefreshSettings}>
              Retry
            </Button>
          </SettingsNotice>
        ) : null}

        {providers.length > 0 ? (
          <>
            <div className="settings-models-bar">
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
              <div className="settings-filter" role="group" aria-label="Provider filter">
                <button
                  type="button"
                  className="settings-filter__option"
                  aria-pressed={!showAll}
                  data-active={!showAll ? 'true' : 'false'}
                  onClick={() => setShowAll(false)}
                >
                  Configured
                </button>
                <button
                  type="button"
                  className="settings-filter__option"
                  aria-pressed={showAll}
                  data-active={showAll ? 'true' : 'false'}
                  onClick={() => setShowAll(true)}
                >
                  All
                </button>
              </div>
            </div>

            {groups.map((group) =>
              group.rows.length === 0 ? null : (
                <SettingsGroup key={group.id} title={group.label}>
                  {group.rows.map(card)}
                </SettingsGroup>
              ),
            )}

            {visible.length === 0 ? (
              <SettingsNotice>No provider matches “{query.trim()}”.</SettingsNotice>
            ) : null}
          </>
        ) : null}
      </SettingsGroup>
    </SettingsSectionShell>
  );
}
