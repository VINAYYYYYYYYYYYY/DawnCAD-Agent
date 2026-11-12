import { ArrowUp, Check, CheckCircle2, Square, Upload, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import { MAX_FOCUS_LENGTH, MAX_PROMPT_LENGTH, isDesignId } from '../../lib/ids';
import { formatCount } from '../../lib/format';
import { providerDisplayName, isLocalProviderId } from '../../lib/providerNames';
import { isReasoningEffort, usePreferences } from '../../state/preferences';
import { RECENT_CONTEXT_SUMMARY } from '../../lib/conversationCopy';
import { providerReadiness } from '../../lib/providerReadiness';
import type { ComposerProps } from './Composer';
import { CadPicker } from '../pickers/CadPicker';
import { ConsentControl } from '../pickers/ConsentControl';
import { PickerPopover } from '../pickers/PickerPopover';
import { Tooltip } from '../shared/Tooltip';
import { ProviderPicker } from '../pickers/ProviderPicker';
import { KeyHint } from '../shared/KeyHint';
import '../../styles/chat.css';

const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\t]/;

export function focusHasControlCharacters(value: string): boolean {
  return CONTROL_CHARACTERS.test(value);
}

export interface ComposerReviseState {
  designId: string;
  label: string;
}

export interface PromptComposerProps extends ComposerProps {
  revise?: ComposerReviseState | null;
  reviseParts?: string[];
  selectedParts?: string[];
  onTogglePart?(part: string): void;
  reviseFocus?: string;
  onReviseFocusChange?(value: string): void;
  onClearRevise?(): void;
  onReloadModels?(): void;
  onImportStep?(file: File): void;
  importing?: boolean;
  importError?: string | null;
  onOpenProviderSettings?(providerId: string): void;
  stopping?: boolean;
  /** Increment to open the CAD picker (the empty-state Choose action). */
  cadPickerOpenToken?: number | undefined;
  /** The user's earlier prompts, oldest first, for the up and down arrows. */
  history?: readonly string[];
}

/**
 * The single composer (SPEC §5.4). It sends through the supplied callbacks and
 * never persists the draft itself: the conversation store owns drafts.
 */
export function PromptComposer({
  draft,
  onDraftChange,
  onSend,
  onStop,
  sending,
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
  revise = null,
  reviseParts = [],
  selectedParts = [],
  onTogglePart,
  reviseFocus = '',
  onReviseFocusChange,
  onClearRevise,
  onReloadModels,
  onImportStep,
  importing = false,
  importError: importErrorProp = null,
  onOpenProviderSettings,
  cadPickerOpenToken,
  history = [],
}: PromptComposerProps) {
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  // Where the arrows are in the prompt history, and the draft to come back to.
  const recall = useRef<{ index: number; saved: string } | null>(null);
  const showRecalled = (text: string) => {
    onDraftChange(text);
    requestAnimationFrame(() => {
      const area = textAreaRef.current;
      if (area) area.setSelectionRange(text.length, text.length);
    });
  };
  const frameRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const helpId = useId();
  const counterId = useId();
  const focusId = useId();
  const [focusError, setFocusError] = useState<string | null>(null);
  const [localImportError, setLocalImportError] = useState<string | null>(null);
  const importError = importErrorProp ?? localImportError;

  const trimmed = draft.trim();
  const sendShortcut = usePreferences((state) => state.sendShortcut);
  const overLimit = Array.from(draft).length > MAX_PROMPT_LENGTH;
  const provider = providerId === null ? null : providers.find((item) => item.id === providerId) ?? null;
  const readiness = provider === null ? null : providerReadiness(provider);
  const focusProblem =
    focusError ??
    (focusHasControlCharacters(reviseFocus)
      ? 'The focus cannot contain tabs or control characters.'
      : null);

  let localReason: string | null = null;
  if (overLimit) {
    const extra = Array.from(draft).length - MAX_PROMPT_LENGTH;
    localReason = `The prompt is ${extra} ${extra === 1 ? 'character' : 'characters'} over the ${formatCount(MAX_PROMPT_LENGTH)} limit.`;
  } else if (providerId === null) {
    localReason = 'Choose a provider before sending.';
  } else if (readiness?.blocked) {
    // The badge plus the recovery step; the backend's full reason stays in
    // Settings → AI providers so the composer never shows a paragraph.
    localReason = `${providerDisplayName(providerId)}: ${readiness.badgeLabel}.${
      readiness.guidance ? ` ${readiness.guidance}` : ''
    }`;
  } else if (consentRequired && !consentGranted) {
    localReason = `Allow sharing with ${providerDisplayName(providerId)} before sending.`;
  } else if (revise && !isDesignId(revise.designId)) {
    localReason = 'The active design id is invalid. Open the design again.';
  } else if (revise && providerId === 'local') {
    localReason = 'The local helper cannot revise a design. Choose a remote provider.';
  } else if (revise && cadProviderId === null) {
    localReason = 'Choose a CAD tool before revising.';
  } else if (focusProblem) {
    localReason = focusProblem;
  }

  const blockedReason = disabledReason ?? localReason;
  const canSend =
    !sending &&
    trimmed.length > 0 &&
    !overLimit &&
    providerId !== null &&
    blockedReason === null &&
    focusProblem === null;

  useEffect(() => {
    setFocusError(null);
  }, [revise?.designId]);

  useEffect(() => {
    const area = textAreaRef.current;
    if (!area) return;
    area.style.height = 'auto';
    const next = Math.max(88, Math.min(240, area.scrollHeight || 88));
    area.style.height = `${next}px`;
  }, [draft]);

  // Publish how much room the composer occupies so floating chrome (toasts)
  // can stay clear of the send button at every width.
  useEffect(() => {
    const node = frameRef.current;
    if (!node || typeof window === 'undefined' || typeof document === 'undefined') return;
    const root = document.documentElement;
    const update = (): void => {
      const rect = node.getBoundingClientRect();
      const offset = Math.max(0, Math.round(window.innerHeight - rect.top));
      root.style.setProperty('--composer-offset', `${offset}px`);
    };
    update();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(node);
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
      root.style.removeProperty('--composer-offset');
    };
  }, []);

  const insertPlainText = (text: string): void => {
    const area = textAreaRef.current;
    if (!area) {
      onDraftChange(`${draft}${text}`.slice(0, MAX_PROMPT_LENGTH * 2));
      return;
    }
    const start = area.selectionStart ?? draft.length;
    const end = area.selectionEnd ?? start;
    const next = `${draft.slice(0, start)}${text}${draft.slice(end)}`.slice(
      0,
      MAX_PROMPT_LENGTH * 2,
    );
    onDraftChange(next);
    const caret = start + text.length;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        area.selectionStart = caret;
        area.selectionEnd = caret;
      });
    }
  };

  const consentStatus = (() => {
    if (providerId === null) {
      return null;
    }
    if (providerId === 'local') {
      return 'Local helper · current message only. Nothing is sent remotely.';
    }
    if (isLocalProviderId(providerId)) {
      return `${providerDisplayName(providerId)} · runs on this machine; nothing is sent remotely.`;
    }
    if (consentRequired && consentGranted) {
      return `Sharing this message and recent context with ${providerDisplayName(providerId)}.`;
    }
    if (!consentRequired) return 'This provider reports no egress requirement.';
    return null;
  })();

  return (
    <div className="chat-composer-frame" ref={frameRef}>
      {banner}
      <div
        className="chat-composer"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          const mod = event.metaKey || event.ctrlKey;
          if (mod && !event.shiftKey && event.key === 'Enter') {
            event.preventDefault();
            if (canSend) onSend();
          }
          if (mod && event.key === '.') {
            event.preventDefault();
            if (sending) onStop();
          }
        }}
      >
        {revise ? (
          <div className="chat-revise">
            <div className="chat-revise__chip">
              <span>
                Revising <strong>{revise.label}</strong>{' '}
                <span className="mono">{revise.designId.slice(0, 8)}</span>
              </span>
              {onClearRevise ? (
                <button
                  type="button"
                  className="chat-revise__clear"
                  aria-label={`Stop revising ${revise.label}`}
                  onClick={onClearRevise}
                >
                  <X size={14} strokeWidth={1.5} aria-hidden="true" />
                </button>
              ) : null}
            </div>
            {reviseParts.length >= 2 ? (
              <div className="chat-revise__parts" role="group" aria-label="Parts to revise">
                <span className="chat-revise__label">
                  {selectedParts.length === 0
                    ? 'Parts to revise: none picked, the whole design is revised'
                    : `Parts to revise: ${selectedParts.length} of ${reviseParts.length}; the others stay as built`}
                </span>
                <div className="chat-revise__part-list">
                  {reviseParts.map((part) => {
                    const on = selectedParts.includes(part);
                    return (
                      <button
                        key={part}
                        type="button"
                        className="chat-revise__part"
                        aria-pressed={on}
                        onClick={() => onTogglePart?.(part)}
                      >
                        {on ? <Check size={12} aria-hidden="true" /> : null}
                        {part}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {onReviseFocusChange ? (
              <div className="chat-revise__focus">
                <label className="chat-revise__label" htmlFor={focusId}>
                  What should change? (optional)
                </label>
                <input
                  id={focusId}
                  className="input"
                  type="text"
                  value={reviseFocus}
                  maxLength={MAX_FOCUS_LENGTH}
                  aria-invalid={focusProblem ? true : undefined}
                  aria-describedby={focusProblem ? `${focusId}-error` : undefined}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    if (focusHasControlCharacters(value)) {
                      setFocusError('The focus cannot contain tabs or control characters.');
                      return;
                    }
                    setFocusError(null);
                    onReviseFocusChange(value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      onReviseFocusChange('');
                    }
                  }}
                />
                {focusProblem ? (
                  <p className="chat-field-error" id={`${focusId}-error`} role="alert">
                    {focusProblem}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        <label className="visually-hidden" htmlFor="composer-input">
          Message Dawn CAD
        </label>
        <textarea
          ref={textAreaRef}
          id="composer-input"
          data-composer-input="true"
          className="chat-composer__textarea"
          placeholder="Ask Dawn CAD to design or explain…"
          value={draft}
          rows={3}
          maxLength={MAX_PROMPT_LENGTH * 2}
          disabled={sending}
          aria-label="Message Dawn CAD"
          aria-describedby={`${helpId} ${counterId}`}
          aria-invalid={overLimit ? true : undefined}
          onChange={(event) => {
            recall.current = null;
            onDraftChange(event.currentTarget.value);
          }}
          onPaste={(event) => {
            const text = event.clipboardData.getData('text/plain');
            if (!text) return;
            event.preventDefault();
            insertPlainText(text);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const area = event.currentTarget;
            const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
            const caret = area.selectionStart === area.selectionEnd ? area.selectionStart : -1;
            // Up on the first line walks back through earlier prompts, down on
            // the last line walks forward and ends at the draft you had.
            if (plain && event.key === 'ArrowUp' && history.length > 0 && caret >= 0 && !area.value.slice(0, caret).includes('\n')) {
              const state = recall.current ?? { index: history.length, saved: area.value };
              if (state.index > 0) {
                event.preventDefault();
                state.index -= 1;
                recall.current = state;
                showRecalled(history[state.index]!);
              }
              return;
            }
            if (plain && event.key === 'ArrowDown' && recall.current && caret >= 0 && !area.value.slice(caret).includes('\n')) {
              event.preventDefault();
              const state = recall.current;
              state.index += 1;
              if (state.index >= history.length) {
                recall.current = null;
                showRecalled(state.saved);
              } else {
                showRecalled(history[state.index]!);
              }
              return;
            }
            if (sendShortcut === 'enter' && event.key === 'Enter' && !event.shiftKey && !(event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              recall.current = null;
              if (canSend) onSend();
            }
          }}
        />

        <div className="chat-composer__toolbar">
          <div className="chat-composer__left">
            <ProviderPicker
              providers={providers}
              providerId={providerId}
              onProviderChange={onProviderChange}
              models={models}
              modelId={modelId}
              onModelChange={onModelChange}
              modelsLoading={modelsLoading}
              modelsError={modelsError}
              onReloadModels={onReloadModels}
              consentRequired={consentRequired}
              consentGranted={consentGranted}
              onConsentChange={onConsentChange}
              offline={offline}
              disabled={sending}
              onOpenProviderSettings={onOpenProviderSettings}
            />
            <ReasoningPicker provider={providers.find((item) => item.id === providerId)} disabled={sending} />
            <CadPicker
              cadProviders={cadProviders}
              cadProviderId={cadProviderId}
              onCadProviderChange={onCadProviderChange}
              loading={cadLoading}
              error={cadError}
              disabled={sending}
              openToken={cadPickerOpenToken}
            />
            {onImportStep ? (
              <>
                <button
                  type="button"
                  className="chat-chip chat-chip--icon"
                  aria-label="Import STEP"
                  title="Import STEP for inspection (view-only)"
                  disabled={sending || importing}
                  onClick={() => fileRef.current?.click()}
                >
                  <Upload size={14} strokeWidth={1.5} aria-hidden="true" />
                  <span>{importing ? 'Importing…' : 'STEP'}</span>
                </button>
                <input
                  ref={fileRef}
                  className="visually-hidden"
                  type="file"
                  accept=".step,.stp"
                  tabIndex={-1}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (!file) return;
                    const name = file.name.toLowerCase();
                    if (!name.endsWith('.step') && !name.endsWith('.stp')) {
                      setLocalImportError('Only .step or .stp files can be imported.');
                      return;
                    }
                    setLocalImportError(null);
                    onImportStep(file);
                  }}
                />
              </>
            ) : null}
          </div>
          <div className="chat-composer__right">
            <span
              id={counterId}
              className={Array.from(draft).length >= MAX_PROMPT_LENGTH - 296 ? 'chat-counter' : 'visually-hidden'}
              data-over={overLimit ? 'true' : 'false'}
              aria-live={Array.from(draft).length >= MAX_PROMPT_LENGTH - 296 ? 'polite' : 'off'}
            >
              {formatCount(Array.from(draft).length)} / {formatCount(MAX_PROMPT_LENGTH)}
              {overLimit ? ' · too long' : ''}
            </span>
            <span className="chat-composer__keyhint">
              <KeyHint keys={sendShortcut === 'enter' ? 'enter' : 'mod+enter'} />
            </span>
            {sending ? (
              <button
                type="button"
                className="chat-send chat-send--stop"
                aria-label="Stop"
                title="Stop this turn. The backend may still finish a build that has started."
                onClick={onStop}
              >
                <Square size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className="chat-send"
                aria-label="Send message"
                title="Send message"
                disabled={!canSend}
                onClick={onSend}
              >
                <ArrowUp size={16} strokeWidth={1.5} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {importError ? (
          <p className="chat-field-error" role="alert">
            {importError}
          </p>
        ) : null}

        <div className="chat-composer__consent">
          {consentRequired && !consentGranted ? (
            <ConsentControl
              required={consentRequired}
              granted={consentGranted}
              providerId={providerId}
              onConsentChange={onConsentChange}
              disabled={sending}
            />
          ) : consentStatus ? (
            <span className="chat-consent-status">
              {consentRequired && consentGranted ? (
                <CheckCircle2 size={14} strokeWidth={1.5} aria-hidden="true" />
              ) : null}
              <span>{consentStatus}</span>
              {providerId !== null && consentRequired && consentGranted ? (
                <button
                  type="button"
                  className="chat-consent-status__revoke"
                  onClick={() => onConsentChange(false)}
                >
                  Revoke
                </button>
              ) : null}
            </span>
          ) : null}
        </div>

        {cadProviderId === null && providerId !== null && providerId !== 'local' && !sending ? (
          <p className="chat-no-cad" role="status">
            No CAD tool selected: Dawn will only chat and nothing is built. Choose one with the CAD button to build.
          </p>
        ) : null}

        {blockedReason && !sending ? (
          <p
            className={
              trimmed.length === 0 && !overLimit ? 'chat-blocked chat-blocked--quiet' : 'chat-blocked'
            }
            role="status"
          >
            {blockedReason}
          </p>
        ) : null}

        <p className="visually-hidden" id={helpId}>
          {RECENT_CONTEXT_SUMMARY}
        </p>
      </div>
    </div>
  );
}

function ReasoningPicker({ provider, disabled }: { provider: import('../../api/types').ProviderRecord | undefined; disabled: boolean }) {
  const reasoning = usePreferences((state) => state.reasoningEffort);
  const setReasoning = usePreferences((state) => state.setReasoningEffort);
  const supported = provider?.reasoning_supported === true;
  if (!supported) return <Tooltip label="This provider does not support reasoning control."><span tabIndex={0}><button type="button" className="chat-chip" disabled aria-label={`Reasoning: ${reasoning}`}>Reasoning: {reasoning}</button></span></Tooltip>;
  return <PickerPopover buttonLabel={`Reasoning: ${reasoning}`} buttonContent={`Reasoning: ${reasoning}`} panelLabel="Reasoning effort" disabled={disabled}>
    {(close) => <div>{['auto', 'off', 'low', 'medium', 'high'].map((value) => <label className="chat-option" key={value}><input type="radio" name="reasoning-effort" value={value} checked={reasoning === value} onChange={() => { if (isReasoningEffort(value)) setReasoning(value); close(); }} /> {value === 'auto' ? 'Auto (recommended)' : value[0]?.toUpperCase() + value.slice(1)}</label>)}<p className="chat-option__hint">Sets the conversation and the parts plan. Each part, repair and self-check always uses Low.</p></div>}
  </PickerPopover>;
}
