import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown } from 'lucide-react';

export interface MultiSelectOption {
  value: string;
  label: string;
  count?: number;
}

export interface MultiSelectMenuProps {
  /** The accessible name of the trigger, e.g. "Status filter". */
  ariaLabel: string;
  /** The visible prefix, e.g. "Status". */
  prefix: string;
  options: readonly MultiSelectOption[];
  selected: readonly string[];
  onChange(selected: string[]): void;
  disabled?: boolean;
}

function selectionLabel(
  prefix: string,
  selected: readonly string[],
  options: readonly MultiSelectOption[],
): string {
  if (selected.length === 0) return `${prefix}: All`;
  if (selected.length === 1) {
    const value = selected[0] ?? '';
    return `${prefix}: ${options.find((option) => option.value === value)?.label ?? value}`;
  }
  return `${prefix}: ${selected.length} selected`;
}

/**
 * An accessible multi-select built on Radix's checkbox menu. Selecting an
 * option keeps the menu open; the caller owns the selected set.
 */
export function MultiSelectMenu({
  ariaLabel,
  prefix,
  options,
  selected,
  onChange,
  disabled = false,
}: MultiSelectMenuProps) {
  const selectedSet = new Set(selected);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="multi-filter-trigger"
          aria-label={ariaLabel}
          disabled={disabled}
        >
          <span>{selectionLabel(prefix, selected, options)}</span>
          <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu-content multi-filter-menu" align="start" sideOffset={4}>
          <DropdownMenu.Item
            className="menu-item multi-filter-item"
            aria-label={`All ${prefix.toLowerCase()}`}
            onSelect={(event) => {
              event.preventDefault();
              onChange([]);
            }}
          >
            <span className="multi-filter-check" aria-hidden="true">
              {selectedSet.size === 0 ? <Check size={14} strokeWidth={1.5} /> : null}
            </span>
            <span className="multi-filter-label">All</span>
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="menu-separator" />
          {options.map((option) => {
            const checked = selectedSet.has(option.value);
            return (
              <DropdownMenu.CheckboxItem
                key={option.value}
                className="menu-item multi-filter-item"
                checked={checked}
                aria-label={option.label}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(next) => {
                  const values = new Set(selected);
                  if (next) values.add(option.value);
                  else values.delete(option.value);
                  onChange([...values]);
                }}
              >
                <span className="multi-filter-check" aria-hidden="true">
                  {checked ? <Check size={14} strokeWidth={1.5} /> : null}
                </span>
                <span className="multi-filter-label">{option.label}</span>
                {option.count !== undefined ? (
                  <span className="multi-filter-count">{option.count}</span>
                ) : null}
              </DropdownMenu.CheckboxItem>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
