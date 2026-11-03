import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ChevronDown, CircleCheck, CircleHelp, CircleX } from 'lucide-react';

import { formatTimestamp } from '../../lib/format';
import { shortId } from '../../lib/ids';
import type { DesignSwitcherEntry } from './result-model';
import { entryName } from './result-model';

export interface DesignSwitcherProps {
  entries: readonly DesignSwitcherEntry[];
  activeDesignId: string | null;
  onSelectDesign(designId: string): void;
}

function VerificationMark({ verified }: { verified: boolean | null }) {
  if (verified === true) {
    return (
      <span className="result-switcher__verified result-switcher__verified--true">
        <CircleCheck size={12} strokeWidth={1.5} aria-hidden="true" />
        Verified
      </span>
    );
  }
  if (verified === false) {
    return (
      <span className="result-switcher__verified">
        <CircleX size={12} strokeWidth={1.5} aria-hidden="true" />
        Not verified
      </span>
    );
  }
  return (
    <span className="result-switcher__verified">
      <CircleHelp size={12} strokeWidth={1.5} aria-hidden="true" />
      Verification —
    </span>
  );
}

/** The design menu in the panel header: every design in the conversation, newest first. */
export function DesignSwitcher({
  entries,
  activeDesignId,
  onSelectDesign,
}: DesignSwitcherProps) {
  const active = entries.find((entry) => entry.designId === activeDesignId) ?? null;
  const label = active ? entryName(active) : 'No design';
  const disabled = entries.length === 0;

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="result-switcher"
          aria-label={
            active
              ? `Design switcher: ${entryName(active)}, ${shortId(active.designId)}`
              : 'Design switcher: no design'
          }
          aria-haspopup="menu"
          disabled={disabled}
        >
          <span className="result-switcher__label">Design</span>
          <span className="result-switcher__name">{label}</span>
          {active ? (
            <span className="result-switcher__id mono">· {shortId(active.designId)}</span>
          ) : null}
          <ChevronDown className="result-switcher__caret" size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu-content result-switcher__menu" align="start" sideOffset={4}>
          <DropdownMenu.Label className="menu-label">
            Designs in this conversation · newest first
          </DropdownMenu.Label>
          {entries.map((entry) => (
            <DropdownMenu.Item
              key={entry.designId}
              className="menu-item result-switcher__item"
              data-active={entry.designId === activeDesignId ? 'true' : 'false'}
              aria-current={entry.designId === activeDesignId ? 'true' : undefined}
              onSelect={() => onSelectDesign(entry.designId)}
            >
              <span className="result-switcher__item-main">
                <span className="result-switcher__item-name">{entryName(entry)}</span>
                <span className="result-switcher__item-meta mono">
                  {shortId(entry.designId)} · {formatTimestamp(entry.timeIso)}
                  {entry.missing ? ' · not held in this session' : ''}
                </span>
              </span>
              <VerificationMark verified={entry.verified} />
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
