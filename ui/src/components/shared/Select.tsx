import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import { useId } from 'react';

export interface SelectOption {
  value: string;
  label: string;
  meta?: string | undefined;
  disabled?: boolean | undefined;
}

export interface SelectProps {
  value: string | null;
  onValueChange(value: string): void;
  options: readonly SelectOption[];
  placeholder: string;
  /** Required accessible name for the trigger. */
  ariaLabel: string;
  label?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
}

/** Radix Select with the studio trigger, popover and listbox styling. */
export function Select({
  value,
  onValueChange,
  options,
  placeholder,
  ariaLabel,
  label,
  disabled = false,
  id,
  className,
}: SelectProps) {
  const generated = useId();
  const triggerId = id ?? generated;
  const rootProps = value === null ? {} : { value };
  const selectedLabel = options.find((option) => option.value === value)?.label;
  return (
    <div className="field">
      {label ? (
        <label className="field__label" htmlFor={triggerId}>
          {label}
        </label>
      ) : null}
      <SelectPrimitive.Root
        {...rootProps}
        onValueChange={onValueChange}
        disabled={disabled}
      >
        <SelectPrimitive.Trigger
          id={triggerId}
          className={['select-trigger', className ?? ''].filter(Boolean).join(' ')}
          aria-label={ariaLabel}
        >
          <SelectPrimitive.Value placeholder={placeholder}>
            {selectedLabel ?? placeholder}
          </SelectPrimitive.Value>
          <SelectPrimitive.Icon aria-hidden="true">
            <ChevronDown size={16} strokeWidth={1.5} />
          </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
        <SelectPrimitive.Portal>
          <SelectPrimitive.Content className="select-content" position="popper" sideOffset={4}>
            <SelectPrimitive.Viewport>
              {options.map((option) => (
                <SelectPrimitive.Item
                  key={option.value}
                  className="select-item"
                  value={option.value}
                  disabled={option.disabled ?? false}
                >
                  <SelectPrimitive.ItemIndicator>
                    <Check size={14} strokeWidth={1.5} aria-hidden="true" />
                  </SelectPrimitive.ItemIndicator>
                  <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                  {option.meta ? <span className="select-item__meta">{option.meta}</span> : null}
                </SelectPrimitive.Item>
              ))}
            </SelectPrimitive.Viewport>
          </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
      </SelectPrimitive.Root>
    </div>
  );
}
