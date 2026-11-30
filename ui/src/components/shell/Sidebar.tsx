import { Separator } from '@base-ui/react/separator';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Boxes,
  Check,
  Download,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  FlaskConical,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings2,
  SunMoon,
  Terminal,
  TriangleAlert,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';

import type { ConversationRecord } from '../../state/conversations';
import { groupConversations, searchConversations } from '../../state/conversations';
import { providerDisplayName } from '../../lib/providerNames';
import { relativeTime } from '../../lib/time';
import type { SettingsSection } from '../settings/SettingsDialog';
import { Button } from '../shared/Button';
import { IconButton } from '../shared/IconButton';
import { Input } from '../shared/Input';
import { KeyHint } from '../shared/KeyHint';
import type { ThemePreference } from '../../state/preferences';
import { nextTheme } from '../../state/preferences';
import { AppMark } from '../shared/BrandMarks';

export type ShellRoute = 'chat' | 'builds' | 'logs' | 'playground';

const THEME_LABELS: Record<ThemePreference, string> = {
  system: 'System',
  light: 'First Light',
  dark: 'Last Light',
};

export interface SidebarProps {
  items: readonly ConversationRecord[];
  activeId: string | null;
  collapsed: boolean;
  route: ShellRoute;
  theme: ThemePreference;
  /** Design ids with a running build, from the shared journal. */
  runningDesignIds: readonly string[];
  /** The conversation of the in-flight chat turn. */
  runningConversationId: string | null;
  /** Increment to move focus into the conversation search. */
  searchFocusToken: number;
  storageError: string | null;
  onToggleCollapse(): void;
  onNewChat(): void;
  onSelectConversation(conversationId: string): void;
  onRename(conversationId: string, title: string): boolean;
  onTogglePin(conversationId: string): void;
  onDelete(conversationId: string): void;
  onExportTranscript(conversationId: string): void;
  onNavigate(route: ShellRoute): void;
  onOpenSettings(section?: SettingsSection): void;
  onOpenPalette(): void;
  onCycleTheme(): void;
  onOpenDataSettings(): void;
}

interface RowMenuState {
  conversationId: string;
  x: number;
  y: number;
}

function buildDotFor(
  conversation: ConversationRecord,
  runningDesignIds: readonly string[],
  runningConversationId: string | null,
): boolean {
  if (conversation.id === runningConversationId) return true;
  return conversation.designIds.some((designId) => runningDesignIds.includes(designId));
}

function ConversationRow({
  item,
  active,
  running,
  collapsed,
  now,
  editing,
  editValue,
  onChangeEdit,
  onCommitEdit,
  onCancelEdit,
  onSelect,
  onOpenMenu,
  searchActive,
}: {
  item: ConversationRecord;
  active: boolean;
  running: boolean;
  collapsed: boolean;
  searchActive: boolean;
  now: Date;
  editing: boolean;
  editValue: string;
  onChangeEdit(value: string): void;
  onCommitEdit(): void;
  onCancelEdit(): void;
  onSelect(): void;
  onOpenMenu(point: { x: number; y: number }): void;
}) {
  const title = item.title.trim() || 'New chat';
  // The provider and time only; the model is in the conversation header.
  const meta = [
    item.provider ? providerDisplayName(item.provider) : null,
    relativeTime(item.updatedAt, now),
  ]
    .filter((value): value is string => Boolean(value))
    .join(' · ');
  const openAtButton = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    onOpenMenu({ x: rect.right - 8, y: rect.bottom });
  };
  return (
    <li>
      {editing ? (
        <div className="conversation-row conversation-row--editing">
          <Input
            autoFocus
            aria-label="Conversation title"
            value={editValue}
            maxLength={120}
            onChange={(event) => onChangeEdit(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') onCommitEdit();
              if (event.key === 'Escape') onCancelEdit();
            }}
            onBlur={onCommitEdit}
          />
        </div>
      ) : (
        <div
          className="conversation-row"
          data-active={active ? 'true' : 'false'}
          data-search-active={searchActive ? 'true' : 'false'}
        >
          <button
            type="button"
            className="conversation-row__select"
            aria-current={active ? 'true' : undefined}
            title={collapsed ? title : undefined}
            onClick={onSelect}
            onContextMenu={(event) => {
              event.preventDefault();
              onOpenMenu({ x: event.clientX, y: event.clientY });
            }}
            onKeyDown={(event) => {
              if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                onOpenMenu({ x: rect.right - 8, y: rect.bottom });
              }
            }}
          >
            <span className="conversation-row__initial" aria-hidden="true">
              {(title[0] ?? '?').toUpperCase()}
            </span>
            <span className="conversation-row__main">
              <span className="conversation-row__title">{title}</span>
              <span className="conversation-row__meta">{meta}</span>
            </span>
            <span className="conversation-row__badges">
              {running ? <span className="build-dot" aria-label="Build running" /> : null}
              {item.latestDesign?.verified ? (
                <span className="conversation-row__mark" title="Latest design verified">
                  <Check size={12} strokeWidth={2} aria-hidden="true" />
                </span>
              ) : item.latestDesign && item.latestDesign.failedChecks > 0 ? (
                <span className="conversation-row__mark" title="Latest design has failed checks">
                  <TriangleAlert size={12} strokeWidth={2} aria-hidden="true" />
                </span>
              ) : null}
            </span>
          </button>
          <span className="conversation-row__menu">
            <IconButton
              label={`Actions for ${title}`}
              icon={MoreHorizontal}
              size="sm"
              onClick={openAtButton}
            />
          </span>
        </div>
      )}
    </li>
  );
}

/** The left navigation: conversations, utility screens, settings and theme. */
export function Sidebar(props: SidebarProps) {
  const {
    items,
    activeId,
    collapsed,
    route,
    theme,
    runningDesignIds,
    runningConversationId,
    searchFocusToken,
    storageError,
    onToggleCollapse,
    onNewChat,
    onSelectConversation,
    onRename,
    onTogglePin,
    onDelete,
    onExportTranscript,
    onNavigate,
    onOpenSettings,
    onOpenPalette,
    onCycleTheme,
    onOpenDataSettings,
  } = props;

  const [query, setQuery] = useState('');
  const [activeResult, setActiveResult] = useState(0);
  const [menu, setMenu] = useState<RowMenuState | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const now = new Date();

  useEffect(() => {
    if (searchFocusToken > 0) searchRef.current?.focus();
  }, [searchFocusToken]);

  const filtered = searchConversations(items, query);
  const groups = groupConversations(filtered, now);
  const flat = groups.flatMap((group) => group.items);
  const menuConversation = items.find((item) => item.id === menu?.conversationId) ?? null;

  useEffect(() => {
    setActiveResult(0);
  }, [query]);

  const commitRename = (): void => {
    if (!editingId) return;
    if (onRename(editingId, editValue)) {
      setEditingId(null);
    }
  };

  const moveResult = (direction: 1 | -1): void => {
    if (flat.length === 0) return;
    setActiveResult((index) => (index + direction + flat.length) % flat.length);
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveResult(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveResult(-1);
    } else if (event.key === 'Enter') {
      const target = flat[activeResult];
      if (target) {
        event.preventDefault();
        onSelectConversation(target.id);
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setQuery('');
      searchRef.current?.blur();
    }
  };

  return (
    <nav
      className="sidebar"
      aria-label="Conversations"
      data-scroll="narrow"
    >
      <div className="sidebar__header">
        <span className="app-mark" aria-hidden="true">
          <AppMark size={24} />
        </span>
        <span className="sidebar__wordmark">Dawn CAD</span>
        <button
          type="button"
          className="sidebar__palette-hint"
          aria-label="Open the command palette"
          onClick={onOpenPalette}
        >
          <KeyHint keys="mod+k" />
        </button>
        <IconButton
          className="sidebar__collapse"
          label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          icon={collapsed ? PanelLeftOpen : PanelLeftClose}
          size="md"
          shortcut="mod+b"
          onClick={onToggleCollapse}
        />
      </div>

      <div className="sidebar__controls">
        <button type="button" className="sidebar__new-chat" onClick={onNewChat}>
          <span className="sidebar__nav-icon" aria-hidden="true">
            <Plus size={16} strokeWidth={1.5} />
          </span>
          <span>New chat</span>
          <KeyHint keys="mod+n" />
        </button>
        <div className="sidebar__search">
          <Search className="sidebar__search-icon" size={14} strokeWidth={1.5} aria-hidden="true" />
          <input
            ref={searchRef}
            id="conversation-search"
            data-sidebar-search="true"
            className="sidebar__search-input"
            type="search"
            placeholder="Search conversations…"
            aria-label="Search conversations"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKeyDown}
          />
          <span className="sidebar__search-hint">
            <KeyHint keys="mod+f" />
          </span>
        </div>
        {query.trim().length > 0 ? (
          <div className="sidebar__result-count" role="status">
            {filtered.length} {filtered.length === 1 ? 'result' : 'results'}
          </div>
        ) : null}
        {storageError ? (
          <div className="sidebar__notice" role="alert">
            {storageError}
            <div className="sidebar__notice-action">
              <Button size="sm" onClick={onOpenDataSettings}>
                Open data settings
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="sidebar__list">
        {groups.length === 0 ? (
          query.trim().length > 0 ? (
            <div className="sidebar__notice sidebar__notice--empty">
              No conversations match “{query.trim()}”.
              <div className="sidebar__notice-action">
                <Button
                  size="sm"
                  onClick={() => {
                    setQuery('');
                    searchRef.current?.focus();
                  }}
                >
                  Clear search
                </Button>
              </div>
            </div>
          ) : (
            <div className="sidebar__notice sidebar__notice--empty">
              No conversations yet. Your chats appear here.
            </div>
          )
        ) : (
          groups.map((group) => (
            <div key={group.key}>
              <div className="sidebar__group-title">{group.label}</div>
              <ul>
                {group.items.map((item) => (
                  <ConversationRow
                    key={item.id}
                    item={item}
                    active={item.id === activeId && route === 'chat'}
                    running={buildDotFor(item, runningDesignIds, runningConversationId)}
                    collapsed={collapsed}
                    searchActive={query.trim().length > 0 && flat[activeResult]?.id === item.id}
                    now={now}
                    editing={editingId === item.id}
                    editValue={editValue}
                    onChangeEdit={setEditValue}
                    onCommitEdit={commitRename}
                    onCancelEdit={() => setEditingId(null)}
                    onSelect={() => onSelectConversation(item.id)}
                    onOpenMenu={(point) => setMenu({ conversationId: item.id, ...point })}
                  />
                ))}
              </ul>
            </div>
          ))
        )}
      </div>

      <div className="sidebar__footer">
        <div className="sidebar__nav">
          <button
            type="button"
            className="sidebar__nav-row"
            aria-current={route === 'builds' ? 'page' : undefined}
            onClick={() => onNavigate('builds')}
            title={collapsed ? 'Builds' : undefined}
          >
            <Boxes className="sidebar__nav-icon" size={20} strokeWidth={1.5} aria-hidden="true" />
            <span className="sidebar__nav-label">Builds</span>
          </button>
          <button
            type="button"
            className="sidebar__nav-row"
            aria-current={route === 'logs' ? 'page' : undefined}
            onClick={() => onNavigate('logs')}
            title={collapsed ? 'Logs' : undefined}
          >
            <Terminal className="sidebar__nav-icon" size={20} strokeWidth={1.5} aria-hidden="true" />
            <span className="sidebar__nav-label">Logs</span>
          </button>
          <button
            type="button"
            className="sidebar__nav-row"
            aria-current={route === 'playground' ? 'page' : undefined}
            onClick={() => onNavigate('playground')}
            title={collapsed ? 'Playground' : undefined}
          >
            <FlaskConical
              className="sidebar__nav-icon"
              size={20}
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className="sidebar__nav-label">Playground</span>
          </button>
        </div>
        <Separator className="sidebar__divider" />
        <div className="sidebar__nav">
          <button
            type="button"
            className="sidebar__nav-row"
            onClick={() => onOpenSettings()}
            title={collapsed ? 'Settings' : undefined}
          >
            <Settings2
              className="sidebar__nav-icon"
              size={20}
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className="sidebar__nav-label">Settings</span>
          </button>
          <button
            type="button"
            className="sidebar__nav-row"
            onClick={onCycleTheme}
            title={collapsed ? `Theme: ${THEME_LABELS[theme]}` : undefined}
            aria-label={`Theme: ${THEME_LABELS[theme]}. Switch to ${THEME_LABELS[nextTheme(theme)]}`}
          >
            <SunMoon
              className="sidebar__nav-icon"
              size={20}
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className="sidebar__nav-label sidebar__theme-label">
              Theme: {THEME_LABELS[theme]}
            </span>
          </button>
        </div>
      </div>

      <DropdownMenu.Root
        open={menu !== null}
        onOpenChange={(open) => {
          if (!open) setMenu(null);
        }}
      >
        <DropdownMenu.Trigger asChild>
          <span
            aria-hidden="true"
            className="sidebar-menu-anchor"
            style={{ left: menu?.x ?? -10, top: menu?.y ?? -10 }}
          />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu-content" align="end" sideOffset={4}>
            {menuConversation ? (
              <>
                <DropdownMenu.Label className="menu-label">
                  {menuConversation.title.trim() || 'New chat'}
                </DropdownMenu.Label>
                <DropdownMenu.Item
                  className="menu-item"
                  onSelect={() => onTogglePin(menuConversation.id)}
                >
                  {menuConversation.pinned ? (
                    <PinOff size={14} strokeWidth={1.5} aria-hidden="true" />
                  ) : (
                    <Pin size={14} strokeWidth={1.5} aria-hidden="true" />
                  )}
                  {menuConversation.pinned ? 'Unpin' : 'Pin'}
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="menu-item"
                  onSelect={() => {
                    setEditingId(menuConversation.id);
                    setEditValue(menuConversation.title);
                  }}
                >
                  <Pencil size={14} strokeWidth={1.5} aria-hidden="true" /> Rename
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="menu-item"
                  onSelect={() => onExportTranscript(menuConversation.id)}
                >
                  <Download size={14} strokeWidth={1.5} aria-hidden="true" /> Export transcript
                </DropdownMenu.Item>
                <DropdownMenu.Separator className="menu-separator" />
                <DropdownMenu.Item
                  className="menu-item menu-item--danger"
                  onSelect={() => onDelete(menuConversation.id)}
                >
                  <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" /> Delete
                </DropdownMenu.Item>
              </>
            ) : null}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </nav>
  );
}
