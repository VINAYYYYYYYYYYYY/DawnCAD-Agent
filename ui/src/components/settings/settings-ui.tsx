import { AlertTriangle, Check } from 'lucide-react';
import { useId, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';


export interface SettingsSectionShellProps {
  title: string;
  description?: string | undefined;
  children: ReactNode;
}

/** One titled settings section with a stable heading for the dialog. */
export function SettingsSectionShell({
  title,
  description,
  children,
}: SettingsSectionShellProps) {
  const id = useId();
  return (
    <section className="settings-section" aria-labelledby={id}>
      <h2 className="settings-section__title" id={id}>
        {title}
      </h2>
      {description ? <p className="settings-section__lead">{description}</p> : null}
      <div className="settings-section__body">{children}</div>
    </section>
  );
}

export interface SettingsGroupProps {
  title?: string | undefined;
  description?: string | undefined;
  children: ReactNode;
  actions?: ReactNode;
}

/** A titled group of related controls inside a section. */
export function SettingsGroup({
  title,
  description,
  children,
  actions,
}: SettingsGroupProps) {
  const id = useId();
  return (
    <section className="settings-group" aria-labelledby={title ? id : undefined}>
      {title ? (
        <div className="settings-group__head">
          <div>
            <h3 className="settings-group__title" id={id}>
              {title}
            </h3>
            {description ? <p className="settings-group__lead">{description}</p> : null}
          </div>
          {actions ? <div className="settings-group__actions">{actions}</div> : null}
        </div>
      ) : null}
      <div className="settings-group__body">{children}</div>
    </section>
  );
}

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  description?: string;
  disabled?: boolean;
}

export interface ChoiceGroupProps<T extends string> {
  label: string;
  value: T;
  options: readonly ChoiceOption<T>[];
  onChange(value: T): void;
  disabled?: boolean;
  /** Shown under the group, e.g. the motion caveat. */
  hint?: string;
}

/**
 * An accessible radiogroup with roving focus: arrow keys, Home and End move
 * through the enabled choices and select them (SPEC §3.8, §6.11).
 */
export function ChoiceGroup<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  hint,
}: ChoiceGroupProps<T>) {
  const refs = useRef(new Map<T, HTMLButtonElement>());
  const enabled = options.filter((option) => !option.disabled);
  const selectedEnabled = enabled.some((option) => option.value === value);
  const tabStop = selectedEnabled ? value : enabled[0]?.value;

  const move = (direction: 1 | -1, current: T): void => {
    if (enabled.length === 0) return;
    const index = enabled.findIndex((option) => option.value === current);
    const next = enabled[(index + direction + enabled.length) % enabled.length];
    if (!next) return;
    onChange(next.value);
    refs.current.get(next.value)?.focus();
  };

  const moveTo = (position: 'first' | 'last'): void => {
    if (enabled.length === 0) return;
    const next = position === 'first' ? enabled[0] : enabled[enabled.length - 1];
    if (!next) return;
    onChange(next.value);
    refs.current.get(next.value)?.focus();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, current: T): void => {
    if (disabled) return;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowRight':
        event.preventDefault();
        move(1, current);
        break;
      case 'ArrowUp':
      case 'ArrowLeft':
        event.preventDefault();
        move(-1, current);
        break;
      case 'Home':
        event.preventDefault();
        moveTo('first');
        break;
      case 'End':
        event.preventDefault();
        moveTo('last');
        break;
      default:
        break;
    }
  };

  return (
    <div className="settings-choice-field">
      <span className="settings-choice__legend">{label}</span>
      <div
        className="settings-choice"
        role="radiogroup"
        aria-label={label}
        aria-disabled={disabled || undefined}
      >
        {options.map((option) => {
          const checked = option.value === value;
          const optionDisabled = disabled || option.disabled;
          return (
            <button
              key={option.value}
              ref={(node) => {
                if (node) refs.current.set(option.value, node);
                else refs.current.delete(option.value);
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={tabStop === option.value && !optionDisabled ? 0 : -1}
              className="settings-choice__option"
              data-checked={checked ? 'true' : 'false'}
              disabled={optionDisabled}
              onClick={() => {
                if (!optionDisabled) onChange(option.value);
              }}
              onKeyDown={(event) => onKeyDown(event, option.value)}
            >
              <span className="settings-choice__mark" aria-hidden="true">
                {checked ? <Check size={12} strokeWidth={2} /> : null}
              </span>
              <span className="settings-choice__text">
                <span className="settings-choice__label">{option.label}</span>
                {option.description ? (
                  <span className="settings-choice__description">{option.description}</span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
      {hint ? <p className="settings-section__hint">{hint}</p> : null}
    </div>
  );
}

export interface Fact {
  label: string;
  value: string;
  /** Render the value in the mono stack; defaults to true. */
  mono?: boolean;
  title?: string | undefined;
}

/** A two-column definition list for backend facts. */
export function FactList({
  facts,
  ariaLabel,
}: {
  facts: readonly Fact[];
  ariaLabel: string;
}) {
  return (
    <dl className="settings-facts" aria-label={ariaLabel}>
      {facts.map((fact) => (
        <div className="settings-facts__row" key={fact.label}>
          <dt>{fact.label}</dt>
          <dd
            className={fact.mono === false ? undefined : 'settings-facts__mono'}
            title={fact.title}
          >
            {fact.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function SettingsNotice({
  tone = 'info',
  children,
  role = 'status',
}: {
  tone?: 'info' | 'warning' | 'error';
  children: ReactNode;
  role?: 'status' | 'alert' | 'note';
}) {
  return (
    <div className={`notice notice--${tone} settings-notice`} role={role}>
      {tone === 'error' || tone === 'warning' ? (
        <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
      ) : null}
      <div>{children}</div>
    </div>
  );
}

export const MISSING = '—';
