import { Check, ChevronDown, RefreshCw } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import type { KeyboardEvent } from 'react';

import type { ModelRow } from '../../api/types';
import { PickerPopover } from './PickerPopover';

const DEFAULT_MODEL = '__default__';
/** The backend's own default-model row; our `__default__` row replaces it. */
const PROVIDER_DEFAULT_ID = 'default';

export interface ModelPickerProps {
  models: readonly ModelRow[];
  modelId: string | null;
  onModelChange(modelId: string | null): void;
  loading: boolean;
  error: string | null;
  onReload?: (() => void) | undefined;
  disabled?: boolean;
  /** The provider record's suggestion, shown when the catalogue is empty. */
  defaultModel?: string | null | undefined;
  consentRequired?: boolean;
  consentGranted?: boolean;
  /**
   * The catalogue itself is gated on consent. Defaults to {@link consentRequired}
   * for callers that only have the chat-egress flag.
   */
  catalogRequiresConsent?: boolean;
  /** `chip` opens an anchored dialog; `inline` renders the list in place. */
  variant?: 'chip' | 'inline';
  ariaLabel?: string;
}

interface ModelOption {
  value: string;
  label: string;
  meta: string | null;
  free: boolean | null;
}

function describeModel(model: ModelRow): ModelOption {
  const meta: string[] = [];
  if (model.id !== model.name) meta.push(model.id);
  if (model.free) meta.push('free');
  return {
    value: model.id,
    label: model.name,
    meta: meta.length > 0 ? meta.join(' · ') : null,
    free: model.free,
  };
}

function chipLabel(modelId: string | null): string {
  if (modelId === null) return 'default';
  if (modelId === 'default') return 'default (provider chooses)';
  return modelId;
}

/** Provider model selection with search, Free only and the real catalogue. */
export function ModelPicker({
  models,
  modelId,
  onModelChange,
  loading,
  error,
  onReload,
  disabled = false,
  defaultModel = null,
  consentRequired = false,
  consentGranted = false,
  catalogRequiresConsent,
  variant = 'chip',
  ariaLabel = 'Model',
}: ModelPickerProps) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [freeOnly, setFreeOnly] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const options = useMemo<ModelOption[]>(() => {
    const needle = query.trim().toLowerCase();
    const filtered = models
      // The picker's own "Default model" row means the same thing as the
      // backend's `default` entry; showing both duplicates the choice.
      .filter((model) => model.id !== PROVIDER_DEFAULT_ID)
      .filter((model) => !freeOnly || model.free)
      .filter(
        (model) =>
          needle.length === 0 ||
          model.name.toLowerCase().includes(needle) ||
          model.id.toLowerCase().includes(needle),
      )
      .map(describeModel);
    const suggestion =
      !freeOnly && models.length === 0 && defaultModel !== null && defaultModel !== PROVIDER_DEFAULT_ID
        ? [
            {
              value: defaultModel,
              label: defaultModel,
              meta: 'provider suggestion',
              free: null,
            },
          ]
        : [];
    return [
      {
        value: DEFAULT_MODEL,
        label: 'Default model',
        meta: 'the provider decides',
        free: null,
      },
      ...suggestion,
      ...filtered,
    ];
  }, [defaultModel, freeOnly, models, query]);

  const selectedValue = modelId ?? DEFAULT_MODEL;

  useEffect(() => {
    const selected = options.findIndex((option) => option.value === selectedValue);
    setActiveIndex(selected >= 0 ? selected : 0);
  }, [freeOnly, modelId, options, query, selectedValue]);

  useEffect(() => {
    if (activeIndex > options.length - 1) setActiveIndex(Math.max(0, options.length - 1));
  }, [activeIndex, options.length]);

  const choose = (value: string, close?: () => void): void => {
    onModelChange(value === DEFAULT_MODEL ? null : value);
    close?.();
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((current) => Math.min(options.length - 1, current + 1));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((current) => Math.max(0, current - 1));
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(Math.max(0, options.length - 1));
      return;
    }
    if (event.key === 'Enter') {
      const option = options[activeIndex];
      if (!option) return;
      event.preventDefault();
      choose(option.value);
    }
  };

  const renderPanel = (close?: () => void) => {
    const catalogGated = (catalogRequiresConsent ?? consentRequired) && !consentGranted;
    const note =
      catalogGated && !loading && models.length === 0
        ? 'Allow this provider to receive prompts before loading its remote catalogue.'
        : null;
    return (
      <div className={variant === 'inline' ? 'chat-model chat-model--inline' : 'chat-model'}>
        <div className="chat-model__heading">
          <span className="chat-popover__title">Model</span>
          {onReload ? (
            <button
              type="button"
              className="chat-model__reload"
              aria-label="Reload models"
              disabled={disabled || loading}
              onClick={onReload}
            >
              <RefreshCw
                size={14}
                strokeWidth={1.5}
                aria-hidden="true"
                data-spinning={loading ? 'true' : 'false'}
              />
              Reload
            </button>
          ) : null}
        </div>
        {note ? <p className="chat-popover__note">{note}</p> : null}
        <input
          className="input chat-model__search"
          type="search"
          value={query}
          placeholder="Search models…"
          aria-label="Search models"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            options[activeIndex] ? `${listId}-option-${activeIndex}` : undefined
          }
          data-autofocus="true"
          disabled={disabled}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
        />
        <label className="chat-model__filter">
          <input
            type="checkbox"
            checked={freeOnly}
            disabled={disabled}
            onChange={(event) => setFreeOnly(event.currentTarget.checked)}
          />
          Free only
        </label>
        {error ? (
          <p className="chat-model__error" role="alert">
            {error}
          </p>
        ) : null}
        {loading ? <p className="chat-popover__note">Loading models…</p> : null}
        <ul className="chat-model__list" id={listId} role="listbox" aria-label="Models">
          {options.map((option, index) => {
            const selected = option.value === selectedValue;
            return (
              <li key={option.value}>
                <button
                  type="button"
                  id={`${listId}-option-${index}`}
                  role="option"
                  aria-selected={selected}
                  className="chat-model__option"
                  data-active={index === activeIndex ? 'true' : 'false'}
                  disabled={disabled}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => choose(option.value, close)}
                >
                  <span className="chat-model__option-label">
                    {option.label}
                    {option.free ? <span className="chat-model__free">free</span> : null}
                  </span>
                  {option.meta ? <span className="chat-model__option-meta">{option.meta}</span> : null}
                  {selected ? (
                    <Check size={14} strokeWidth={1.5} aria-hidden="true" />
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
        {!loading && options.length === 1 ? (
          <p className="chat-popover__note">
            {freeOnly
              ? 'No free models were reported for this provider.'
              : 'No models were reported for this provider.'}
          </p>
        ) : null}
      </div>
    );
  };

  if (variant === 'inline') return renderPanel();

  return (
    <PickerPopover
      buttonLabel={`${ariaLabel}: ${chipLabel(modelId)}`}
      buttonClassName="chat-chip--model"
      buttonContent={
        <>
          <span className="chat-chip__label">Model: {chipLabel(modelId)}</span>
          <ChevronDown size={12} strokeWidth={1.5} aria-hidden="true" />
        </>
      }
      panelLabel="Model"
      align="start"
      disabled={disabled}
    >
      {(close) => renderPanel(close)}
    </PickerPopover>
  );
}
