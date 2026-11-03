import * as TabsPrimitive from '@radix-ui/react-tabs';
import type { ReactNode } from 'react';

export interface TabItem {
  value: string;
  label: string;
  content?: ReactNode;
  disabled?: boolean;
}

export interface TabsProps {
  value: string;
  onValueChange(value: string): void;
  items: readonly TabItem[];
  /** Required accessible name for the tab list. */
  ariaLabel: string;
  className?: string;
}

/** Radix tabs: arrow/Home/End navigation and a labelled tab list. */
export function Tabs({ value, onValueChange, items, ariaLabel, className }: TabsProps) {
  return (
    <TabsPrimitive.Root
      value={value}
      onValueChange={onValueChange}
      className={['tabs', className ?? ''].filter(Boolean).join(' ')}
    >
      <TabsPrimitive.List className="tabs__list" aria-label={ariaLabel}>
        {items.map((item) => (
          <TabsPrimitive.Trigger
            key={item.value}
            value={item.value}
            className="tabs__trigger"
            disabled={item.disabled ?? false}
          >
            {item.label}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      {items.map((item) => (
        <TabsPrimitive.Content key={item.value} value={item.value} className="tabs__content">
          {item.content}
        </TabsPrimitive.Content>
      ))}
    </TabsPrimitive.Root>
  );
}
