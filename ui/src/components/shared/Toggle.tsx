import * as SwitchPrimitive from '@radix-ui/react-switch';
import { useId } from 'react';

export interface ToggleProps {
  checked: boolean;
  onCheckedChange(checked: boolean): void;
  label: string;
  description?: string;
  disabled?: boolean;
  id?: string;
}

/** Radix switch with a visible label and an optional description. */
export function Toggle({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  id,
}: ToggleProps) {
  const generated = useId();
  const inputId = id ?? generated;
  const descriptionId = description ? `${inputId}-description` : undefined;
  return (
    <div className="switch">
      <SwitchPrimitive.Root
        id={inputId}
        className="switch__control"
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        aria-describedby={descriptionId}
      >
        <SwitchPrimitive.Thumb className="switch__thumb" />
      </SwitchPrimitive.Root>
      <div>
        <label className="field__label" htmlFor={inputId}>
          {label}
        </label>
        {description ? (
          <div className="field__hint" id={descriptionId}>
            {description}
          </div>
        ) : null}
      </div>
    </div>
  );
}
