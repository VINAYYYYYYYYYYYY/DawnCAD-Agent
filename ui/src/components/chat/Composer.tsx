import { ArrowUp, Square } from 'lucide-react';
import type { ReactNode } from 'react';

import type { CadProviderRecord, ModelRow, ProviderRecord } from '../../api/types';
import { formatTimer } from '../../lib/format';
import { RECENT_CONTEXT_SUMMARY } from '../../lib/conversationCopy';
import { MAX_PROMPT_LENGTH } from '../../lib/ids';
import { Button } from '../shared/Button';
import { KeyHint } from '../shared/KeyHint';
import { Select } from '../shared/Select';
import { Toggle } from '../shared/Toggle';

export interface ComposerProps {
  draft: string;
  onDraftChange(value: string): void;
  onSend(): void;
  onStop(): void;
  sending: boolean;
  elapsedMs: number | null;
  providers: readonly ProviderRecord[];
  providerId: string | null;
  onProviderChange(providerId: string): void;
  models: readonly ModelRow[];
  modelId: string | null;
  onModelChange(modelId: string | null): void;
  modelsLoading: boolean;
  modelsError: string | null;
  cadProviders: readonly CadProviderRecord[];
  cadProviderId: string | null;
  onCadProviderChange(cadProviderId: string | null): void;
  cadLoading: boolean;
  cadError: string | null;
  consentRequired: boolean;
  consentGranted: boolean;
  onConsentChange(granted: boolean): void;
  offline: boolean;
  /** A precise reason the composer cannot send, or null. */
  disabledReason: string | null;
  banner?: ReactNode;
}

const DEFAULT_MODEL = '__default__';
const NO_CAD = '__none__';

/** The composer: the prompt, the provider/model/CAD chips and honest waiting. */
export function Composer({
  draft,
  onDraftChange,
  onSend,
  onStop,
  sending,
  elapsedMs,
  providers,
  providerId,
  onProviderChange,
  models,
  modelId,
  onModelChange,
  modelsLoading,
  modelsError,
  cadProviders,
  cadProviderId,
  onCadProviderChange,
  cadLoading,
  cadError,
  consentRequired,
  consentGranted,
  onConsentChange,
  offline,
  disabledReason,
  banner,
}: ComposerProps) {
  const trimmed = draft.trim();
  const overLimit = Array.from(draft).length > MAX_PROMPT_LENGTH;
  const canSend =
    !sending &&
    trimmed.length > 0 &&
    !overLimit &&
    providerId !== null &&
    disabledReason === null;

  const providerOptions = providers.map((provider) => ({
    value: provider.id,
    label: provider.name,
    meta: provider.configured ? 'configured' : 'not configured',
  }));
  if (providerId && !providerOptions.some((option) => option.value === providerId)) {
    providerOptions.push({ value: providerId, label: providerId, meta: 'reported by health' });
  }

  const modelOptions = [
    { value: DEFAULT_MODEL, label: 'Default model' },
    ...models.map((model) => ({
      value: model.id,
      label: model.name,
      meta: model.free ? 'free' : undefined,
    })),
  ];

  const cadOptions = [
    { value: NO_CAD, label: 'No CAD tool' },
    ...cadProviders.map((provider) => ({
      value: provider.id,
      label: provider.version ? `${provider.name} ${provider.version}` : provider.name,
      meta: provider.available ? undefined : 'unavailable',
      disabled: !provider.available,
    })),
  ];

  return (
    <div className="composer-frame">
      {banner}
      <div className="composer-box">
        <div className="composer-options">
          <Select
            value={providerId}
            onValueChange={onProviderChange}
            options={providerOptions}
            placeholder={providers.length === 0 ? 'No providers reported' : 'Choose a provider'}
            ariaLabel="Chat provider"
            disabled={sending || providers.length === 0}
          />
          <Select
            value={modelId ?? DEFAULT_MODEL}
            onValueChange={(value) => onModelChange(value === DEFAULT_MODEL ? null : value)}
            options={modelOptions}
            placeholder={modelsLoading ? 'Loading models…' : 'Default model'}
            ariaLabel="Model"
            disabled={sending || providerId === null || models.length === 0}
          />
          <Select
            value={cadProviderId ?? NO_CAD}
            onValueChange={(value) => onCadProviderChange(value === NO_CAD ? null : value)}
            options={cadOptions}
            placeholder={cadLoading ? 'Probing CAD tools…' : 'CAD: not selected'}
            ariaLabel="CAD target"
            disabled={sending || cadLoading || cadProviders.length === 0}
          />
        </div>
        {modelsError ? <div className="composer-note">{modelsError}</div> : null}
        {cadError ? <div className="composer-note">{cadError}</div> : null}
        {disabledReason ? <div className="composer-note">{disabledReason}</div> : null}
        {sending ? (
          <div className="composer-working" role="status">
            <span className="working-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span>Working… {formatTimer(elapsedMs)}</span>
            <span className="mono-small">
              Stop ends this window&apos;s wait; the backend may still finish the build.
            </span>
          </div>
        ) : null}
        <label className="visually-hidden" htmlFor="composer-input">
          Ask Dawn CAD to design or explain
        </label>
        <textarea
          id="composer-input"
          data-composer-input="true"
          className="composer-textarea"
          placeholder="Ask Dawn CAD to design or explain…"
          value={draft}
          rows={2}
          maxLength={MAX_PROMPT_LENGTH * 2}
          disabled={sending}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (canSend) onSend();
            }
          }}
        />
        <div className="composer-footer">
          <div className="composer-footer__left">
            {consentRequired ? (
              <Toggle
                checked={consentGranted}
                onCheckedChange={onConsentChange}
                label={`Allow remote egress for ${providerId ?? 'this provider'}`}
                disabled={sending}
              />
            ) : (
              <span className="mono-small">
                {providerId === null
                  ? 'Choose a chat provider. No prompt leaves this machine until you send.'
                  : providerId === 'local'
                    ? offline
                      ? 'No remote provider is configured. The local helper is template-only and uses the current message only.'
                      : 'Local helper selected. It uses the current message only; no prompt leaves this machine.'
                    : 'This provider reports no egress requirement.'}
              </span>
            )}
            <span className="mono-small">{RECENT_CONTEXT_SUMMARY}</span>
          </div>
          <div className="composer-footer__right">
            <span className="mono-small" aria-live="off">
              {Array.from(draft).length} / {MAX_PROMPT_LENGTH}
              {overLimit ? ' · too long' : ''}
            </span>
            <KeyHint keys="mod+enter" />
            {sending ? (
              <Button
                variant="secondary"
                leadingIcon={<Square size={14} strokeWidth={1.5} />}
                onClick={onStop}
              >
                Stop
              </Button>
            ) : (
              <Button
                variant="primary"
                leadingIcon={<ArrowUp size={16} strokeWidth={1.5} />}
                disabled={!canSend}
                onClick={onSend}
              >
                Send
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
