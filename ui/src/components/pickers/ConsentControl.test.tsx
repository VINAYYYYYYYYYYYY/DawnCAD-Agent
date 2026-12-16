import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ConsentControl } from './ConsentControl';

const WARNING =
  'Do not send confidential, proprietary, export-controlled (ITAR/EAR), or regulated CAD data unless permitted by your organization and provider terms.';

describe('ConsentControl', () => {
  it('keeps the consent text and adds the confidential and export-control warning', async () => {
    const user = userEvent.setup();
    const onConsentChange = vi.fn();
    render(
      <ConsentControl
        required
        granted={false}
        providerId="openrouter"
        onConsentChange={onConsentChange}
      />,
    );

    const label = screen.getByLabelText(
      /Allow OpenRouter to receive this message and recent conversation context from this chat/,
    );
    expect(label).toBeInTheDocument();
    expect(screen.getByText(WARNING)).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox'));
    expect(onConsentChange).toHaveBeenCalledWith(true);
  });

  it('keeps the warning visible for an already-granted visible control', () => {
    render(
      <ConsentControl
        required
        granted
        alwaysVisible
        providerId="anthropic"
        onConsentChange={vi.fn()}
      />,
    );
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeChecked();
  });

  it('renders nothing for the local helper', () => {
    const { container } = render(
      <ConsentControl
        required={false}
        granted={false}
        providerId="local"
        onConsentChange={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText(WARNING)).toBeNull();
  });
});
