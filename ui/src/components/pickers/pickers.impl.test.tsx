import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { CadPicker } from './CadPicker';
import { ConsentControl } from './ConsentControl';
import { ModelPicker } from './ModelPicker';
import { ProviderPicker } from './ProviderPicker';
import { makeCad, makeModel, makeProvider } from '../chat/chatTestFixtures';

describe('ConsentControl', () => {
  it('is absent for local or already granted consent, and sets only the ticked value', async () => {
    const user = userEvent.setup();
    const onConsentChange = vi.fn();
    const { rerender } = render(
      <ConsentControl
        required={false}
        granted={false}
        providerId="local"
        onConsentChange={onConsentChange}
      />,
    );
    expect(screen.queryByRole('checkbox')).toBeNull();

    rerender(
      <ConsentControl
        required
        granted={false}
        providerId="openrouter"
        onConsentChange={onConsentChange}
      />,
    );
    expect(
      screen.getByLabelText(
        /Allow OpenRouter to receive this message and recent conversation context from this chat/,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox'));
    expect(onConsentChange).toHaveBeenCalledWith(true);

    rerender(
      <ConsentControl
        required
        granted
        providerId="openrouter"
        onConsentChange={onConsentChange}
      />,
    );
    expect(screen.queryByRole('checkbox')).toBeNull();

    rerender(
      <ConsentControl
        required
        granted
        providerId="openrouter"
        onConsentChange={onConsentChange}
        alwaysVisible
      />,
    );
    expect(screen.getByRole('checkbox')).toBeChecked();
  });
});

describe('ProviderPicker', () => {
  const base = {
    providers: [
      makeProvider(),
      makeProvider({
        id: 'openrouter',
        name: 'OpenRouter',
        configured: false,
        available: null,
        source: 'none',
        notes: 'Remote API key.',
      }),
      makeProvider({
        id: 'codex_cli',
        name: 'Codex CLI',
        configured: true,
        available: false,
        reason: 'The CLI is not signed in.',
      }),
    ],
    providerId: 'claude_code',
    onProviderChange: () => undefined,
    models: [makeModel()],
    modelId: 'sonnet',
    onModelChange: () => undefined,
    modelsLoading: false,
    modelsError: null,
    consentRequired: true,
    consentGranted: true,
    onConsentChange: () => undefined,
    offline: false,
  };

  it('shows the reported provider and model, disables terminal failures and keeps unconfigured rows selectable', async () => {
    const user = userEvent.setup();
    render(<ProviderPicker {...base} />);

    expect(screen.getByRole('button', { name: 'Model: Claude · sonnet' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Model: Claude · sonnet' }));
    const dialog = screen.getByRole('dialog', { name: 'Provider and model' });
    expect(within(dialog).getByRole('radio', { name: /Claude Code/ })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /OpenRouter/ })).not.toBeDisabled();
    expect(within(dialog).getByText('not configured')).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: /Codex CLI/ })).toBeDisabled();
    // The raw reason is kept on hover; the visible line is the recovery step.
    expect(within(dialog).getByTitle('The CLI is not signed in.')).toBeInTheDocument();
    expect(within(dialog).getByText(/Sign in with the Codex CLI/)).toBeInTheDocument();
  });

  it('keeps a checking subscription row selectable and names the live probe', async () => {
    const user = userEvent.setup();
    render(
      <ProviderPicker
        {...base}
        providers={[
          makeProvider({
            id: 'codex_cli',
            name: 'Codex CLI',
            configured: false,
            available: null,
            reason: 'checking...',
          }),
        ]}
        providerId="codex_cli"
      />,
    );
    await user.click(screen.getByRole('button', { name: /Model: Codex/ }));
    const dialog = screen.getByRole('dialog', { name: 'Provider and model' });
    expect(within(dialog).getByRole('radio', { name: /Codex CLI/ })).not.toBeDisabled();
    expect(within(dialog).getByText('checking…')).toBeInTheDocument();
    expect(within(dialog).getByText(/You can send while it checks/)).toBeInTheDocument();
  });

  it('names the local helper and never asks for consent for it', async () => {
    const user = userEvent.setup();
    render(
      <ProviderPicker
        {...base}
        providerId="local"
        modelId={null}
        consentRequired={false}
        consentGranted={false}
      />,
    );
    expect(screen.getByRole('button', { name: 'Model: Local helper' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Model: Local helper' }));
    const dialog = screen.getByRole('dialog', { name: 'Provider and model' });
    expect(within(dialog).queryByRole('checkbox', { name: /Allow/ })).toBeNull();
  });
});

describe('ModelPicker', () => {
  it('searches the catalogue and selects with the keyboard', () => {
    const onModelChange = vi.fn();
    render(
      <ModelPicker
        models={[makeModel(), makeModel({ id: 'haiku', name: 'Haiku', free: true })]}
        modelId="sonnet"
        onModelChange={onModelChange}
        loading={false}
        error={null}
        variant="inline"
      />,
    );

    const search = screen.getByRole('combobox', { name: 'Search models' });
    fireEvent.change(search, { target: { value: 'haik' } });
    expect(screen.getByRole('option', { name: /Haiku/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /^Sonnet/ })).toBeNull();

    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onModelChange).toHaveBeenCalledWith('haiku');
  });

  it('filters to free models and reloads the real catalogue', async () => {
    const user = userEvent.setup();
    const onReload = vi.fn();
    render(
      <ModelPicker
        models={[makeModel(), makeModel({ id: 'haiku', name: 'Haiku', free: true })]}
        modelId={null}
        onModelChange={() => undefined}
        loading={false}
        error={null}
        onReload={onReload}
        variant="inline"
      />,
    );

    await user.click(screen.getByRole('checkbox', { name: 'Free only' }));
    expect(screen.getByRole('option', { name: /Haiku/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /^Sonnet/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Reload models' }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('does not duplicate the provider default row', () => {
    render(
      <ModelPicker
        models={[
          makeModel({ id: 'default', name: 'Claude Code default' }),
          makeModel({ id: 'sonnet', name: 'Claude Sonnet' }),
        ]}
        modelId={null}
        onModelChange={() => undefined}
        loading={false}
        error={null}
        variant="inline"
      />,
    );
    expect(screen.getAllByRole('option', { name: /Default model/ })).toHaveLength(1);
    expect(screen.queryByText('Claude Code default')).toBeNull();
  });

  it('renders the real catalogue error and the consent requirement', () => {
    render(
      <ModelPicker
        models={[]}
        modelId={null}
        onModelChange={() => undefined}
        loading={false}
        error="403 consent_required"
        consentRequired
        consentGranted={false}
        variant="inline"
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('403 consent_required');
    expect(screen.getByText(/Allow this provider to receive prompts/)).toBeInTheDocument();
  });
});

describe('CadPicker', () => {
  it('keeps the last successful probe visible as stale and never preselects a tool', async () => {
    const user = userEvent.setup();
    render(
      <CadPicker
        cadProviders={[makeCad()]}
        cadProviderId={null}
        onCadProviderChange={() => undefined}
        loading={false}
        error="503 geometry_worker_unavailable"
      />,
    );

    expect(screen.getByText('CAD: none')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'CAD tool: none' }));
    const dialog = screen.getByRole('dialog', { name: 'CAD tool' });
    expect(within(dialog).getByText(/Stale list/)).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: /FreeCAD/ })).not.toBeChecked();
  });
});
