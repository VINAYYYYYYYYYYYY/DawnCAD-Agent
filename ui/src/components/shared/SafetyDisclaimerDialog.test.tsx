import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { SafetyDisclaimerDialog } from './SafetyDisclaimerDialog';

describe('SafetyDisclaimerDialog', () => {
  it('requires an explicit, unchecked-by-default acknowledgement before continuing', async () => {
    const onAccept = vi.fn();
    const onCancel = vi.fn();
    const user = userEvent.setup();

    render(<SafetyDisclaimerDialog open onAccept={onAccept} onCancel={onCancel} />);

    expect(
      screen.getByRole('dialog', { name: 'Engineering safety notice' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/AI-assisted mechanical design aid/i)).toBeInTheDocument();
    expect(screen.getByText(/certified for safety-critical/i)).toBeInTheDocument();
    expect(screen.getByText(/independently verify all dimensions/i)).toBeInTheDocument();

    const checkbox = screen.getByRole('checkbox', {
      name: /I understand that Dawn CAD outputs require independent engineering verification before fabrication or use\./,
    });
    expect(checkbox).not.toBeChecked();

    const proceed = screen.getByRole('button', { name: 'Continue to build' });
    expect(proceed).toBeDisabled();
    await user.click(proceed);
    expect(onAccept).not.toHaveBeenCalled();

    await user.click(checkbox);
    expect(checkbox).toBeChecked();
    expect(proceed).toBeEnabled();
    await user.click(proceed);
    expect(onAccept).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('resets the acknowledgement when reopened', async () => {
    const { rerender } = render(<SafetyDisclaimerDialog open onAccept={vi.fn()} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('checkbox')).toBeChecked();

    rerender(<SafetyDisclaimerDialog open={false} onAccept={vi.fn()} />);
    rerender(<SafetyDisclaimerDialog open onAccept={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('checkbox')).not.toBeChecked());
    expect(screen.getByRole('button', { name: 'Continue to build' })).toBeDisabled();
  });
});
