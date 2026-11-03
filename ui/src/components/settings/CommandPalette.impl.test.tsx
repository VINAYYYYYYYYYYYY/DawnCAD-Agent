import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { newConversationRecord } from '../../state/conversations';
import { CommandPalette } from './CommandPalette';
import type { CommandPaletteProps } from './CommandPalette';

function conversation(title: string, updatedAt: string) {
  return {
    ...newConversationRecord(),
    title,
    updatedAt,
  };
}

const CONVERSATIONS = [
  conversation('L-bracket for 200 N', '2026-11-03T14:30:00Z'),
  conversation('Stepped shaft', '2026-11-03T12:00:00Z'),
];

const ACTIONS = [
  { id: 'new-chat', label: 'New chat', shortcut: 'mod+n' },
  { id: 'builds', label: 'Go to Builds' },
  { id: 'logs', label: 'Go to Logs' },
  { id: 'playground', label: 'Go to Playground', keywords: 'sandbox primitive' },
  { id: 'settings', label: 'Open settings', shortcut: 'mod+,' },
  { id: 'theme', label: 'Switch theme' },
  { id: 'export', label: 'Export the active design', disabled: true },
];

function renderPalette(overrides: Partial<CommandPaletteProps> = {}) {
  const onRun = vi.fn();
  const onOpenChange = vi.fn();
  const onOpenConversation = vi.fn();
  const onOpenSettings = vi.fn();
  const onOpenDesign = vi.fn();
  const view = render(
    <CommandPalette
      open
      onOpenChange={onOpenChange}
      actions={ACTIONS}
      onRun={onRun}
      conversations={CONVERSATIONS}
      onOpenConversation={onOpenConversation}
      onOpenSettings={onOpenSettings}
      onOpenDesign={onOpenDesign}
      platform="other"
      {...overrides}
    />,
  );
  return { view, onRun, onOpenChange, onOpenConversation, onOpenSettings, onOpenDesign };
}

describe('CommandPalette', () => {
  it('shows recent conversations and the six most useful actions before typing', () => {
    renderPalette();
    expect(screen.getByText('Conversations')).toBeInTheDocument();
    expect(screen.getByText('Actions')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /L-bracket for 200 N/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Stepped shaft/ })).toBeInTheDocument();
    const options = screen.getAllByRole('option');
    expect(options.length).toBe(8);
    expect(screen.queryByText('Settings')).toBeNull();
    expect(screen.queryByText('Designs')).toBeNull();
  });

  it('runs a fuzzy-matched action with Enter and closes immediately', async () => {
    const { onRun, onOpenChange } = renderPalette();
    const input = screen.getByRole('combobox');
    await userEvent.type(input, 'nwcht');
    expect(screen.getByRole('option', { name: /New chat/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await userEvent.keyboard('{Enter}');
    expect(onRun).toHaveBeenCalledWith('new-chat');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('navigates with arrows, Home, End and Page keys', async () => {
    const { onRun } = renderPalette({
      conversations: [],
      actions: ACTIONS.slice(0, 6),
    });
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('option', { name: /Switch theme/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await userEvent.keyboard('{Home}');
    expect(screen.getByRole('option', { name: /New chat/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    expect(screen.getByRole('option', { name: /Go to Logs/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await userEvent.keyboard('{ArrowUp}');
    expect(screen.getByRole('option', { name: /Go to Builds/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await userEvent.keyboard('{Enter}');
    expect(onRun).toHaveBeenCalledWith('builds');
  });

  it('opens a conversation from its result row', async () => {
    const { onOpenConversation, onOpenChange } = renderPalette();
    await userEvent.type(screen.getByRole('combobox'), 'stepped');
    await userEvent.keyboard('{Enter}');
    expect(onOpenConversation).toHaveBeenCalledWith(CONVERSATIONS[1]?.id);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('deep-links a settings section', async () => {
    const { onOpenSettings } = renderPalette({ conversations: [] });
    await userEvent.type(screen.getByRole('combobox'), 'models');
    expect(screen.getByRole('group', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Models & keys/ })).toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    expect(onOpenSettings).toHaveBeenCalledWith('models');
  });

  it('lists designs from the local conversations and opens one', async () => {
    const conversationRecord = {
      ...newConversationRecord(),
      title: 'Bracket',
      latestDesign: {
        id: 'b'.repeat(64),
        label: 'l-bracket-03',
        verified: true,
        failedChecks: 0,
      },
    };
    const { onOpenDesign } = renderPalette({ conversations: [conversationRecord], actions: [] });
    await userEvent.type(screen.getByRole('combobox'), 'l-bracket');
    expect(screen.getByText('Designs')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /l-bracket-03/ })).toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    expect(onOpenDesign).toHaveBeenCalledWith('b'.repeat(64), conversationRecord.id);
  });

  it('does not run a disabled action', async () => {
    const { onRun } = renderPalette({ conversations: [], actions: [ACTIONS[6]!] });
    await userEvent.type(screen.getByRole('combobox'), 'export');
    await userEvent.keyboard('{Enter}');
    expect(onRun).not.toHaveBeenCalled();
  });

  it('reports no matches for the typed query', async () => {
    renderPalette();
    await userEvent.type(screen.getByRole('combobox'), 'zzzz');
    expect(screen.getByText('No matches for “zzzz”.')).toBeInTheDocument();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });

  it('shows the keyboard footer and platform key caps', () => {
    renderPalette({ conversations: [] });
    expect(screen.getByText(/navigate/)).toBeInTheDocument();
    expect(screen.getByText(/run/)).toBeInTheDocument();
    expect(screen.getByText(/close/)).toBeInTheDocument();
    expect(screen.getAllByText('Ctrl').length).toBeGreaterThan(0);
  });
});
