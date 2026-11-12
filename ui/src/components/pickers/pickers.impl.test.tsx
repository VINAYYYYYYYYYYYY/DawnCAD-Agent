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
        kind: 'api_key',
        configured: false,
        available: null,
        source: null,
        key_env: 'OPENROUTER_API_KEY',
        notes: 'Remote API key.',
      }),
      makeProvider({
        id: 'ollama',
        name: 'Ollama (local)',
        kind: 'local',
        configured: true,
        source: null,
        key_env: null,
        key_url: null,
        notes: 'Runs on this machine.',
        default_model: null,
      }),
      makeProvider({
        id: 'openai',
        name: 'OpenAI',
        kind: 'api_key',
        configured: false,
        source: null,
        key_env: 'OPENAI_API_KEY',
        notes: 'Remote API key.',
      }),
    ],
    providerId: 'anthropic',
    onProviderChange: () => undefined,
    models: [makeModel()],
    modelId: 'claude-sonnet-4-5',
    onModelChange: () => undefined,
    modelsLoading: false,
    modelsError: null,
    consentRequired: true,
    consentGranted: true,
    onConsentChange: () => undefined,
    offline: false,
  };

  it('lists configured providers first, then local ones, and opens Settings from Set up…', async () => {
    const user = userEvent.setup();
    const onOpenProviderSettings = vi.fn();
    render(
      <ProviderPicker
        {...base}
        providers={[
          base.providers[2]!,
          base.providers[1]!,
          base.providers[0]!,
          base.providers[3]!,
        ]}
        onOpenProviderSettings={onOpenProviderSettings}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'Model: Anthropic · claude-sonnet-4-5' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Provider and model' });
    const radios = within(dialog).getAllByRole('radio');
    expect(radios.map((radio) => (radio as HTMLInputElement).value)).toEqual([
      'anthropic',
      'ollama',
    ]);
    const setup = within(dialog).getByText('Set up…').closest('div');
    if (!setup) throw new Error('the Set up section is missing');
    expect(within(setup).getByRole('button', { name: /OpenRouter/ })).toBeInTheDocument();
    expect(within(setup).getByRole('button', { name: /OpenAI/ })).toBeInTheDocument();

    await user.click(within(setup).getByRole('button', { name: /OpenRouter/ }));
    expect(onOpenProviderSettings).toHaveBeenCalledWith('openrouter');
    expect(screen.queryByRole('dialog', { name: 'Provider and model' })).toBeNull();
  });

  it('shows the reported provider and model, and blocks an unusable selected row', async () => {
    const user = userEvent.setup();
    render(<ProviderPicker {...base} />);

    expect(
      screen.getByRole('button', { name: 'Model: Anthropic · claude-sonnet-4-5' }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Model: Anthropic · claude-sonnet-4-5' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Provider and model' });
    expect(within(dialog).getByRole('radio', { name: /Anthropic/ })).toBeChecked();
    expect(within(dialog).getAllByText('configured').length).toBeGreaterThan(0);
    expect(within(dialog).getByRole('radio', { name: /Ollama/ })).toBeInTheDocument();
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
    expect(screen.getByRole('button', { name: 'Model: Local Deterministic Helper' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Model: Local Deterministic Helper' }));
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
        modelId="claude-sonnet-4-5"
        onModelChange={onModelChange}
        loading={false}
        error={null}
        variant="inline"
      />,
    );

    const search = screen.getByRole('combobox', { name: 'Search models' });
    fireEvent.change(search, { target: { value: 'haik' } });
    expect(screen.getByRole('option', { name: /Haiku/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /^Claude Sonnet/ })).toBeNull();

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
    expect(screen.queryByRole('option', { name: /^Claude Sonnet/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Reload models' }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('does not duplicate the provider default row', () => {
    render(
      <ModelPicker
        models={[
          makeModel({ id: 'default', name: 'Provider default' }),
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
    expect(screen.queryByText('Provider default')).toBeNull();
  });

  it('shows the record default model when the catalogue is empty', () => {
    render(
      <ModelPicker
        models={[]}
        modelId={null}
        defaultModel="deepseek-v4.1-flash"
        onModelChange={() => undefined}
        loading={false}
        error={null}
        variant="inline"
      />,
    );
    expect(screen.getByRole('option', { name: /deepseek-v4.1-flash/ })).toBeInTheDocument();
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

it('offers and persists the FreeCAD after-build choice only for FreeCAD', async () => {
  const user = userEvent.setup();
  const props = { cadProviders: [makeCad()], onCadProviderChange: () => undefined, loading: false, error: null };
  const view = render(<CadPicker {...props} cadProviderId={null} />);
  await user.click(screen.getByRole('button', { name: 'CAD tool: none' }));
  expect(screen.queryByText('After a build')).toBeNull();
  view.unmount();
  render(<CadPicker {...props} cadProviderId="freecad" />);
  await user.click(screen.getByRole('button', { name: /CAD tool: FreeCAD/ }));
  expect(screen.getByText('After a build')).toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: 'Files only' }));
  expect(localStorage.getItem('dawn-cad-studio.preferences.v1')).toContain('"freecadAfterBuild":"files"');
});
