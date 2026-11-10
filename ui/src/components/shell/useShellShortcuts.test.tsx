import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useShellShortcuts } from './useShellShortcuts';
import type { ShellShortcutOptions } from './useShellShortcuts';

function Harness({ options, dialog }: { options: ShellShortcutOptions; dialog: boolean }) {
  useShellShortcuts(options);
  return <><input aria-label="Field" />{dialog && <div role="dialog"><input aria-label="Dialog field" /></div>}</>;
}

describe('agent focus shortcut', () => {
  it('focuses the agent from an editable field but does not cross an open dialog', () => {
    const callback = vi.fn();
    const options: ShellShortcutOptions = {
      onPalette: vi.fn(), onNewChat: vi.fn(), onToggleSidebar: vi.fn(),
      onTogglePanel: vi.fn(), onSettings: vi.fn(), onSearch: vi.fn(),
      onComposer: callback, onShortcutHelp: vi.fn(), onEscape: vi.fn(),
      onExport: vi.fn(), onStop: vi.fn(),
    };
    const view = render(<Harness options={options} dialog />);
    fireEvent.keyDown(screen.getByLabelText('Dialog field'), { key: 'A', ctrlKey: true, shiftKey: true });
    expect(callback).not.toHaveBeenCalled();
    view.rerender(<Harness options={options} dialog={false} />);
    fireEvent.keyDown(screen.getByLabelText('Field'), { key: 'A', ctrlKey: true, shiftKey: true });
    expect(callback).toHaveBeenCalledOnce();
    fireEvent.keyDown(screen.getByLabelText('Field'), { key: 'a', ctrlKey: true });
    expect(callback).toHaveBeenCalledOnce();
  });
});
