import { Search } from 'lucide-react';
import { useId, useState } from 'react';
import { usePreferences } from '../../state/preferences';

import { Input } from '../shared/Input';
import { KeyHint } from '../shared/KeyHint';
import { SettingsSectionShell } from './settings-ui';

export interface ShortcutsSectionProps {
  /** `mac` renders ⌘; every other platform renders Ctrl. */
  platform?: 'mac' | 'other' | undefined;
}

interface ShortcutRow {
  action: string;
  keys: string;
}

interface ShortcutGroup {
  title: string;
  rows: readonly ShortcutRow[];
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: 'Global',
    rows: [
      { action: 'Open the command palette', keys: 'mod+k' },
      { action: 'New chat', keys: 'mod+n' },
      { action: 'Toggle the sidebar', keys: 'mod+b' },
      { action: 'Toggle the result panel', keys: 'mod+j' },
      { action: 'Open settings', keys: 'mod+,' },
      { action: 'Focus conversation search', keys: 'mod+f' },
      { action: 'Search within the open conversation', keys: 'mod+shift+f' },
      { action: 'Focus the composer', keys: 'mod+l' },
      { action: 'Focus the agent composer', keys: 'mod+shift+a' },
      { action: 'Export the active design', keys: 'mod+shift+e' },
      { action: 'Paste as plain text in the composer', keys: 'mod+shift+v' },
      { action: 'Close the topmost layer', keys: 'escape' },
      { action: 'Open keyboard shortcuts', keys: '?' },
      { action: 'Undo committed model change', keys: 'mod+z' },
      { action: 'Redo committed model change', keys: 'mod+shift+z' },
    ],
  },
  {
    title: 'Composer',
    rows: [
      { action: 'Send message', keys: 'enter' },
      { action: 'New line', keys: 'shift+enter' },
      { action: 'Stop the in-flight turn', keys: 'mod+.' },
    ],
  },
  {
    title: 'Lists and tabs',
    rows: [
      { action: 'Move in lists, menus, tabs and the palette', keys: 'up+down' },
      { action: 'First / last item in a list or tab strip', keys: 'home+end' },
      { action: 'Move between tabs; adjust segmented controls', keys: 'left+right' },
      { action: 'Activate the focused item; commit an inline rename', keys: 'enter' },
      { action: 'Rename the selected conversation', keys: 'f2' },
      { action: 'Open the row context menu', keys: 'shift+f10' },
      { action: 'Delete the selected conversation (after confirm)', keys: 'delete' },
      { action: 'Move focus', keys: 'tab+shift+tab' },
    ],
  },
  {
    title: 'Right result panel',
    rows: [
      { action: 'Jump to 3D', keys: 'mod+1' },
      { action: 'Jump to 2D', keys: 'mod+2' },
      { action: 'Jump to Section', keys: 'mod+3' },
      { action: 'Jump to Data', keys: 'mod+4' },
      { action: 'Jump to Files', keys: 'mod+5' },
      { action: 'Jump to Revisions', keys: 'mod+6' },
      { action: 'Scroll the thread by one viewport', keys: 'Page Up+Page Down' },
      { action: 'Jump to the first / last message', keys: 'mod+Home+mod+End' },
    ],
  },
  {
    title: '3D canvas',
    rows: [
      { action: 'Orbit by 15 degrees', keys: 'left+right+up+down' },
      { action: 'Zoom in', keys: 'Plus' },
      { action: 'Zoom out', keys: 'Minus' },
      { action: 'Reset the view', keys: '0' },
      { action: 'Fit the visible model', keys: 'f' },
      { action: 'Orbit or pan with the pointer', keys: 'Drag' },
      { action: 'Zoom with the wheel', keys: 'Wheel' },
    ],
  },
  {
    title: '2D canvas',
    rows: [
      { action: 'Zoom around the pointer', keys: 'Wheel' },
      { action: 'Pan', keys: 'Drag' },
    ],
  },
  {
    title: 'Sliders',
    rows: [
      { action: 'Change the value by one step', keys: 'left+right' },
      { action: 'Change the value by ten steps', keys: 'Page Up+Page Down' },
      { action: 'Jump to the bounds', keys: 'home+end' },
    ],
  },
];

function matches(row: ShortcutRow, needle: string): boolean {
  return `${row.action} ${row.keys}`.toLowerCase().includes(needle);
}

export function ShortcutsSection({ platform }: ShortcutsSectionProps) {
  const sendShortcut = usePreferences((state) => state.sendShortcut);
  const [query, setQuery] = useState('');
  const searchId = useId();
  const needle = query.trim().toLowerCase();
  const platformProps = platform ? { platform } : {};
  const groups = SHORTCUT_GROUPS.map((group) => ({
    ...group,
    rows: group.rows.map((row) => {
      if (group.title !== 'Composer') return row;
      if (row.action === 'Send message') return { ...row, keys: sendShortcut === 'enter' ? 'enter' : 'mod+enter' };
      if (row.action === 'New line') return { ...row, keys: sendShortcut === 'enter' ? 'shift+enter' : 'enter' };
      return row;
    }).filter((row) => matches(row, needle)),
  })).filter((group) => group.rows.length > 0);

  return (
    <SettingsSectionShell
      title="Keyboard shortcuts"
      description="Find a command or keyboard shortcut. Send behavior follows your General preferences."
    >
      <div className="settings-shortcut-search">
        <label className="visually-hidden" htmlFor={searchId}>
          Search shortcuts
        </label>
        <Search size={15} strokeWidth={1.5} aria-hidden="true" />
        <Input
          id={searchId}
          value={query}
          placeholder="Search shortcuts"
          aria-label="Search shortcuts"
          onChange={(event) => setQuery(event.target.value)}
        />
        {query.length > 0 ? (
          <button
            type="button"
            className="settings-shortcut-search__clear"
            onClick={() => setQuery('')}
          >
            Clear
          </button>
        ) : null}
      </div>

      {groups.length === 0 ? (
        <p className="settings-section__hint" role="status">
          No shortcuts match “{query.trim()}”.
        </p>
      ) : (
        groups.map((group) => (
          <section className="settings-shortcut-group" key={group.title}>
            <h3 className="settings-group__title">{group.title}</h3>
            <div className="settings-table-scroll">
              <table className="data-table settings-shortcuts" aria-label={`${group.title} shortcuts`}>
                <thead>
                  <tr>
                    <th scope="col">Action</th>
                    <th scope="col">Keys</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map((row) => (
                    <tr key={row.action}>
                      <td>{row.action}</td>
                      <td>
                        <KeyHint keys={row.keys} {...platformProps} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}

      <p className="settings-section__hint">
        Modifiers render as ⌘ on macOS and Ctrl elsewhere. Every action in the palette also shows its
        shortcut.
      </p>
    </SettingsSectionShell>
  );
}
