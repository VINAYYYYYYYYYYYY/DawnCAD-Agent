import { Box, CornerDownLeft, MessageSquare, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';

import { KeyHint } from '../shared/KeyHint';
import { Dialog } from '../shared/Dialog';
import { relativeTime } from '../../lib/time';
import { shortId } from '../../lib/ids';
import type { ConversationRecord } from '../../state/conversations';
import {
  SETTINGS_SECTIONS,
  settingsSectionLabel,
  settingsSectionSearchText,
} from './settings-sections';
import type { SettingsSection, SettingsSectionEntry } from './settings-sections';
import '../../styles/settings.css';

export interface PaletteAction {
  id: string;
  label: string;
  shortcut?: string;
  keywords?: string;
  icon?: LucideIcon;
  disabled?: boolean;
}

export interface PaletteDesign {
  id: string;
  label: string;
  conversationId?: string | null;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  actions: readonly PaletteAction[];
  onRun(actionId: string): void;
  conversations: readonly ConversationRecord[];
  onOpenConversation(conversationId: string): void;

  /* Additive, optional integration props. */
  designs?: readonly PaletteDesign[] | undefined;
  onOpenDesign?:
    | ((designId: string, conversationId: string | null) => void)
    | undefined;
  onOpenSettings?: ((section: SettingsSection) => void) | undefined;
  settingsSections?: readonly SettingsSectionEntry[] | undefined;
  platform?: 'mac' | 'other' | undefined;
}

type GroupId = 'conversations' | 'actions' | 'designs' | 'settings';

interface PaletteEntry {
  key: string;
  group: GroupId;
  label: string;
  hint: string;
  icon: LucideIcon;
  disabled: boolean;
  run(): void;
}

interface PaletteGroup {
  id: GroupId;
  label: string;
  entries: PaletteEntry[];
}

interface ScoredEntry {
  score: number;
  entry: PaletteEntry;
}

const GROUP_LABELS: Record<GroupId, string> = {
  conversations: 'Conversations',
  actions: 'Actions',
  designs: 'Designs',
  settings: 'Settings',
};

function normalize(value: string): string {
  return value.toLowerCase().trim();
}

/**
 * A small, deterministic fuzzy matcher: a contiguous match ranks above a
 * subsequence, and adjacent characters rank above scattered ones.
 */
export function fuzzyScore(text: string, query: string): number | null {
  const needle = normalize(query);
  if (needle.length === 0) return 0;
  const haystack = text.toLowerCase();
  const direct = haystack.indexOf(needle);
  if (direct >= 0) return 1_000 - direct;
  let cursor = 0;
  let score = 0;
  let streak = 0;
  for (const character of needle) {
    const index = haystack.indexOf(character, cursor);
    if (index < 0) return null;
    streak = index === cursor ? streak + 1 : 0;
    score += 10 - Math.min(index - cursor, 9) + streak * 2;
    cursor = index + 1;
  }
  return score;
}

function safeKey(group: GroupId, id: string): string {
  return `palette-${group}-${id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}

function recentConversations(
  conversations: readonly ConversationRecord[],
  limit: number,
): ConversationRecord[] {
  return [...conversations]
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, limit);
}

export function CommandPalette({
  open,
  onOpenChange,
  actions,
  onRun,
  conversations,
  onOpenConversation,
  designs,
  onOpenDesign,
  onOpenSettings,
  settingsSections = SETTINGS_SECTIONS,
  platform,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = 'palette-results';
  const trimmed = query.trim();
  const searching = trimmed.length > 0;
  const platformProps = platform ? { platform } : {};
  const keyHint = (keys: string) => <KeyHint keys={keys} {...platformProps} />;

  useEffect(() => {
    if (!open) return undefined;
    setQuery('');
    setActive(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [open]);

  const designEntries = useMemo<PaletteDesign[]>(() => {
    const found = new Map<string, PaletteDesign>();
    for (const conversation of conversations) {
      const latest = conversation.latestDesign;
      if (latest) {
        found.set(latest.id, {
          id: latest.id,
          label: latest.label,
          conversationId: conversation.id,
        });
      }
    }
    for (const design of designs ?? []) {
      found.set(design.id, design);
    }
    return [...found.values()];
  }, [conversations, designs]);

  const groups = useMemo<PaletteGroup[]>(() => {
    const conversationSource = searching
      ? conversations
      : recentConversations(conversations, 5);
    const conversationEntries = conversationSource
      .map<ScoredEntry | null>((conversation) => {
        const label = conversation.title.trim() || 'New chat';
        const score = searching ? fuzzyScore(label, trimmed) : 0;
        if (score === null) return null;
        return {
          score,
          entry: {
            key: safeKey('conversations', conversation.id),
            group: 'conversations' as const,
            label,
            hint: relativeTime(conversation.updatedAt, new Date()),
            icon: MessageSquare,
            disabled: false,
            run: () => {
              onOpenConversation(conversation.id);
              onOpenChange(false);
            },
          },
        };
      })
      .filter((value): value is ScoredEntry => value !== null)
      .sort((left, right) => right.score - left.score)
      .slice(0, 5)
      .map((value) => value.entry);

    const actionSource = searching ? actions : actions.slice(0, 6);
    const actionEntries = actionSource
      .map<ScoredEntry | null>((action) => {
        const score = searching
          ? fuzzyScore(`${action.label} ${action.keywords ?? ''}`, trimmed)
          : 0;
        if (score === null) return null;
        return {
          score,
          entry: {
            key: safeKey('actions', action.id),
            group: 'actions' as const,
            label: action.label,
            hint: action.shortcut ?? '',
            icon: action.icon ?? CornerDownLeft,
            disabled: action.disabled ?? false,
            run: () => {
              if (action.disabled) return;
              onRun(action.id);
              onOpenChange(false);
            },
          },
        };
      })
      .filter((value): value is ScoredEntry => value !== null)
      .sort((left, right) => right.score - left.score)
      .map((value) => value.entry);

    const designRows = searching
      ? designEntries
          .map<ScoredEntry | null>((design) => {
            const score = fuzzyScore(`${design.label} ${design.id}`, trimmed);
            if (score === null) return null;
            return {
              score,
              entry: {
                key: safeKey('designs', design.id),
                group: 'designs' as const,
                label: design.label,
                hint: shortId(design.id),
                icon: Box,
                disabled: onOpenDesign === undefined && !design.conversationId,
                run: () => {
                  if (onOpenDesign) onOpenDesign(design.id, design.conversationId ?? null);
                  else if (design.conversationId) onOpenConversation(design.conversationId);
                  onOpenChange(false);
                },
              },
            };
          })
          .filter((value): value is ScoredEntry => value !== null)
          .sort((left, right) => right.score - left.score)
          .slice(0, 5)
          .map((value) => value.entry)
      : [];

    const settingsRows =
      searching && onOpenSettings
        ? settingsSections
            .map<ScoredEntry | null>((section) => {
              const score = fuzzyScore(
                `${settingsSectionSearchText(section)} settings ${settingsSectionLabel(section.id)}`,
                trimmed,
              );
              if (score === null) return null;
              return {
                score,
                entry: {
                  key: safeKey('settings', section.id),
                  group: 'settings' as const,
                  label: section.label,
                  hint: 'Settings',
                  icon: section.icon,
                  disabled: false,
                  run: () => {
                    onOpenSettings(section.id);
                    onOpenChange(false);
                  },
                },
              };
            })
            .filter((value): value is ScoredEntry => value !== null)
            .sort((left, right) => right.score - left.score)
            .slice(0, 5)
            .map((value) => value.entry)
        : [];

    const allGroups: PaletteGroup[] = [
      { id: 'conversations', label: GROUP_LABELS.conversations, entries: conversationEntries },
      { id: 'actions', label: GROUP_LABELS.actions, entries: actionEntries },
      { id: 'designs', label: GROUP_LABELS.designs, entries: designRows },
      { id: 'settings', label: GROUP_LABELS.settings, entries: settingsRows },
    ];
    return allGroups.filter((group) => group.entries.length > 0);
  }, [
    actions,
    conversations,
    designEntries,
    onOpenChange,
    onOpenConversation,
    onOpenDesign,
    onOpenSettings,
    onRun,
    searching,
    settingsSections,
    trimmed,
  ]);

  const flat = useMemo(() => groups.flatMap((group) => group.entries), [groups]);

  useEffect(() => {
    if (active >= flat.length) setActive(0);
  }, [active, flat.length]);

  const moveActive = (direction: 1 | -1): void => {
    if (flat.length === 0) return;
    let index = active;
    for (let step = 0; step < flat.length; step += 1) {
      index = (index + direction + flat.length) % flat.length;
      if (!flat[index]?.disabled) {
        setActive(index);
        return;
      }
    }
  };

  const moveToEdge = (edge: 'first' | 'last'): void => {
    if (flat.length === 0) return;
    if (edge === 'first') {
      const index = flat.findIndex((entry) => !entry.disabled);
      if (index >= 0) setActive(index);
    } else {
      for (let index = flat.length - 1; index >= 0; index -= 1) {
        if (!flat[index]?.disabled) {
          setActive(index);
          return;
        }
      }
    }
  };

  const runActive = (): void => {
    const entry = flat[active];
    if (entry && !entry.disabled) entry.run();
  };

  const activeEntry = flat[active];
  const activeId = activeEntry ? activeEntry.key : undefined;
  let cursor = 0;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Command palette"
      hideTitle
      showClose={false}
      className="palette palette--command"
    >
      <div className="palette__search">
        <Search size={18} strokeWidth={1.5} aria-hidden="true" />
        <input
          ref={inputRef}
          className="palette__input"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={activeId}
          aria-autocomplete="list"
          aria-label="Search commands, conversations and settings"
          placeholder="Search conversations, actions and settings…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              moveActive(1);
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              moveActive(-1);
            } else if (event.key === 'Home') {
              event.preventDefault();
              moveToEdge('first');
            } else if (event.key === 'End') {
              event.preventDefault();
              moveToEdge('last');
            } else if (event.key === 'Enter') {
              event.preventDefault();
              runActive();
            }
          }}
        />
      </div>

      <div className="palette__list" id={listId} role="listbox" aria-label="Commands">
        {groups.length === 0 ? (
          <p className="palette__empty" role="status">
            No matches for “{trimmed}”.
          </p>
        ) : (
          groups.map((group) => (
            <div
              className="palette__group"
              role="group"
              aria-label={group.label}
              key={group.id}
            >
              <div className="palette__group-label">{group.label}</div>
              {group.entries.map((entry) => {
                const index = cursor;
                cursor += 1;
                const Icon = entry.icon;
                return (
                  <div
                    key={entry.key}
                    id={entry.key}
                    role="option"
                    aria-selected={index === active}
                    aria-disabled={entry.disabled || undefined}
                    className="palette__row"
                    data-active={index === active ? 'true' : 'false'}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => {
                      if (!entry.disabled) entry.run();
                    }}
                  >
                    <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
                    <span className="palette__label">{entry.label}</span>
                    {entry.hint ? (
                      entry.hint.startsWith('mod') ||
                      entry.hint.includes('+') ||
                      entry.hint === 'escape' ? (
                        keyHint(entry.hint)
                      ) : (
                        <span className="palette__hint">{entry.hint}</span>
                      )
                    ) : null}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>

      <div className="palette__footer">
        <span>
          {keyHint('up+down')} navigate
        </span>
        <span>
          {keyHint('enter')} run
        </span>
        <span>
          {keyHint('escape')} close
        </span>
      </div>
    </Dialog>
  );
}
