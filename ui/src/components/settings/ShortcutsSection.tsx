import { usePreferences } from '../../state/preferences';

import { KeyHint } from '../shared/KeyHint';
import { SettingsSectionShell } from './settings-ui';

export interface ShortcutsSectionProps {
  /** `mac` renders ⌘; every other platform renders Ctrl. */
  platform?: 'mac' | 'other' | undefined;
}

interface ShortcutRow {
  action: string;
  keys: string | readonly string[];
}

interface ShortcutGroup {
  title: string;
  rows: readonly ShortcutRow[];
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: 'Workspace',
    rows: [
      { action: 'Open the command palette', keys: 'mod+k' },
      { action: 'New chat', keys: 'mod+n' },
      { action: 'Toggle the sidebar', keys: 'mod+b' },
      { action: 'Toggle the result panel', keys: 'mod+j' },
      { action: 'Open settings', keys: 'mod+,' },
      { action: 'Search chats', keys: 'mod+f' },
      { action: 'Focus the composer', keys: 'mod+l' },
      { action: 'Export the active design', keys: 'mod+shift+e' },
      { action: 'Undo', keys: 'mod+z' },
      { action: 'Redo', keys: 'mod+shift+z' },
    ],
  },
  {
    title: 'Composer',
    rows: [
      { action: 'Send message', keys: 'enter' },
      { action: 'New line', keys: 'shift+enter' },
      { action: 'Stop turn', keys: 'mod+.' },
    ],
  },
  {
    title: '3D & Inspector',
    rows: [
      { action: 'Switch tabs 3D–Revisions', keys: ['mod+1', 'mod+6'] },
      { action: 'Reset view', keys: '0' },
      { action: 'Fit model', keys: 'f' },
    ],
  },
];

export function ShortcutsSection({ platform }: ShortcutsSectionProps) {
  const sendShortcut = usePreferences((state) => state.sendShortcut);
  const platformProps = platform ? { platform } : {};
  const groups = SHORTCUT_GROUPS.map((group) => ({
    ...group,
    rows: group.rows.map((row) => {
      if (group.title !== 'Composer') return row;
      if (row.action === 'Send message') {
        return { ...row, keys: sendShortcut === 'enter' ? 'enter' : 'mod+enter' };
      }
      if (row.action === 'New line') {
        return { ...row, keys: sendShortcut === 'enter' ? 'shift+enter' : 'enter' };
      }
      return row;
    }),
  }));

  return (
    <SettingsSectionShell title="Shortcuts" description="Keyboard shortcuts in Dawn CAD.">
      {groups.map((group) => (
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
                      {typeof row.keys === 'string' ? (
                        <KeyHint keys={row.keys} {...platformProps} />
                      ) : (
                        <span className="settings-shortcuts__keys">
                          {row.keys.map((keys, index) => (
                            <span key={keys} className="settings-shortcuts__key">
                              {index > 0 ? (
                                <span className="settings-shortcuts__or" aria-hidden="true">
                                  /
                                </span>
                              ) : null}
                              <KeyHint keys={keys} {...platformProps} />
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </SettingsSectionShell>
  );
}
