import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { Confirm } from './Confirm';
import { Dialog } from './Dialog';

describe('Dialog', () => {
  it('renders a labelled modal with its description and closes', async () => {
    const onOpenChange = vi.fn();
    render(
      <Dialog
        open
        onOpenChange={onOpenChange}
        title="Settings"
        description="Every durable preference in one dialog."
      >
        <p>Body</p>
      </Dialog>,
    );
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByText('Every durable preference in one dialog.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('renders nothing while closed', () => {
    render(
      <Dialog open={false} onOpenChange={() => undefined} title="Settings">
        <p>Body</p>
      </Dialog>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Confirm', () => {
  it('names the object, focuses Cancel and puts the destructive action second', async () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <Confirm
        open
        onOpenChange={onOpenChange}
        title="Delete “L-bracket for 200 N”?"
        paragraph="The conversation and its 14 messages are removed from this machine."
        consequence="Builds and the journal are kept."
        confirmLabel="Delete"
        onConfirm={onConfirm}
      />,
    );
    expect(screen.getByRole('alertdialog')).toHaveAccessibleName(
      'Delete “L-bracket for 200 N”?',
    );
    expect(screen.getByText('Builds and the journal are kept.')).toBeInTheDocument();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const remove = screen.getByRole('button', { name: 'Delete' });
    expect(cancel).toHaveFocus();
    expect(cancel.compareDocumentPosition(remove)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await userEvent.click(remove);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('closes on Escape and returns focus to the control that opened it', async () => {
    const onOpenChange = vi.fn();
    const trigger = document.createElement('button');
    trigger.textContent = 'Open confirm';
    document.body.appendChild(trigger);
    trigger.focus();
    const { rerender } = render(
      <Confirm
        open
        onOpenChange={onOpenChange}
        title="Clear local history?"
        paragraph="Every conversation is removed from this machine."
        confirmLabel="Delete"
        onConfirm={() => undefined}
      />,
    );
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    rerender(
      <Confirm
        open={false}
        onOpenChange={onOpenChange}
        title="Clear local history?"
        paragraph="Every conversation is removed from this machine."
        confirmLabel="Delete"
        onConfirm={() => undefined}
      />,
    );
    await vi.waitFor(() => expect(trigger).toHaveFocus());
    trigger.remove();
  });
});
