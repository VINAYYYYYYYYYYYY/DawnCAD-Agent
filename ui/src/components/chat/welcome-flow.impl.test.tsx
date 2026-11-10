import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { HealthResponse } from '../../api/types';
import { WelcomeFlow } from './WelcomeFlow';
import { ONBOARDING_PROPS, makeCad, makeModel, makeProvider } from './chatTestFixtures';

const HEALTH: HealthResponse = {
  status: 'ok',
  service: 'dawn-cad-studio',
  version: '0.1.0',
  offline: false,
  step_available: true,
  design_available: true,
  integrations: [],
  providers: ['anthropic'],
};

async function goToStep(user: ReturnType<typeof userEvent.setup>, step: number): Promise<void> {
  for (let index = 0; index < step; index += 1) {
    await user.click(screen.getByRole('button', { name: 'Continue' }));
  }
}

describe('WelcomeFlow', () => {
  it('opens at Connect, disables Continue without a health response and explains why', () => {
    render(<WelcomeFlow {...ONBOARDING_PROPS} health={null} settings={null} />);

    const dialog = screen.getByRole('dialog', { name: 'Dawn CAD' });
    expect(within(dialog).getByText('Connect')).toBeInTheDocument();
    expect(within(dialog).getByText('Model')).toBeInTheDocument();
    expect(within(dialog).getByText('CAD tool')).toBeInTheDocument();
    expect(within(dialog).getByText('Test')).toBeInTheDocument();
    expect(within(dialog).getByText('Done')).toBeInTheDocument();
    expect(
      within(dialog).getByRole('heading', { name: 'Connect to the local backend' }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Continue' })).toBeDisabled();
    expect(
      within(dialog).getByText('Connect to the local backend before continuing.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/The token stays in memory for this session/)).toBeInTheDocument();
  });

  it('shows the connection facts and moves to the provider step', async () => {
    const user = userEvent.setup();
    render(
      <WelcomeFlow
        {...ONBOARDING_PROPS}
        health={HEALTH}
        connection={{ baseUrl: 'http://127.0.0.1:8765', mode: 'bridge' }}
        onTestConnection={() => undefined}
      />,
    );

    expect(screen.getByText('http://127.0.0.1:8765')).toBeInTheDocument();
    expect(screen.getByText('Desktop app')).toBeInTheDocument();
    expect(screen.getByText('Held by the app (not displayed)')).toBeInTheDocument();
    expect(screen.getByText('Health ok · backend v0.1.0')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      screen.getByRole('heading', { name: 'Choose a model provider' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Anthropic/ })).toBeChecked();
  });

  it('requires consent for a remote provider and calls the supplied callbacks', async () => {
    const user = userEvent.setup();
    const onChooseProvider = vi.fn();
    const onConsentChange = vi.fn();
    render(
      <WelcomeFlow
        {...ONBOARDING_PROPS}
        health={HEALTH}
        providers={[
          makeProvider(),
          makeProvider({ id: 'local', name: 'Local Deterministic Helper', kind: 'builtin', configured: true, source: null, key_env: null, key_url: null, options: [], default_model: null }),
        ]}
        models={[makeModel(), makeModel({ id: 'haiku', name: 'Haiku', free: true })]}
        modelId="sonnet"
        onModelChange={() => undefined}
        consentProviderId={null}
        onChooseProvider={onChooseProvider}
        onConsentChange={onConsentChange}
      />,
    );

    await goToStep(user, 1);
    const consent = screen.getByRole('checkbox', {
      name: /Allow Anthropic to receive this message and recent conversation context/,
    });
    expect(consent).not.toBeChecked();
    expect(screen.getByText('Grant consent for Anthropic before continuing.')).toBeInTheDocument();
    await user.click(consent);
    expect(onConsentChange).toHaveBeenCalledWith(true);

    await user.click(screen.getByRole('radio', { name: /Local Deterministic Helper/ }));
    expect(onChooseProvider).toHaveBeenCalledWith('local');

    expect(screen.getByRole('option', { name: /Haiku/ })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Free only' })).toBeInTheDocument();
  });

  it('saves and clears an API key one way, without ever rendering the value again', async () => {
    const user = userEvent.setup();
    const onSaveKey = vi.fn(async () => undefined);
    const onClearKey = vi.fn(async () => undefined);
    const { rerender } = render(
      <WelcomeFlow
        {...ONBOARDING_PROPS}
        health={HEALTH}
        providers={[
          makeProvider({
            id: 'openai',
            name: 'OpenAI',
            configured: false,
            available: null,
            source: null,
            notes: 'Remote API key.',
          }),
        ]}
        selectedProviderId="openai"
        modelId="gpt-4o-mini"
        models={[]}
        settings={{
          credentials: [{ provider: 'openai', env_var: 'OPENAI_API_KEY', configured: false, source: 'none' }],
          providers: [],
          offline: false,
        }}
        onSaveKey={onSaveKey}
        onClearKey={onClearKey}
      />,
    );

    await goToStep(user, 1);
    const key = screen.getByLabelText('openai API key');
    expect(key).toHaveAttribute('type', 'password');
    await user.type(key, 'sk-test-value');
    await user.click(screen.getByRole('button', { name: 'Save key' }));
    expect(onSaveKey).toHaveBeenCalledWith('openai', 'sk-test-value');
    expect(key).toHaveValue('');
    expect(screen.getByText('Key saved')).toBeInTheDocument();
    expect(screen.queryByText('sk-test-value')).toBeNull();

    rerender(
      <WelcomeFlow
        {...ONBOARDING_PROPS}
        health={HEALTH}
        providers={[
          makeProvider({
            id: 'openai',
            name: 'OpenAI',
            configured: true,
            available: true,
            source: 'stored',
            notes: 'Remote API key.',
          }),
        ]}
        selectedProviderId="openai"
        modelId="gpt-4o-mini"
        models={[]}
        settings={{
          credentials: [{ provider: 'openai', env_var: 'OPENAI_API_KEY', configured: true, source: 'stored' }],
          providers: [],
          offline: false,
        }}
        onSaveKey={onSaveKey}
        onClearKey={onClearKey}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Clear key' }));
    expect(onClearKey).toHaveBeenCalledWith('openai');
  });

  it('sets no CAD default, offers Skip for now, passes the real tests and finishes', async () => {
    const user = userEvent.setup();
    const onCadProviderChange = vi.fn();
    const onFinish = vi.fn();
    const onNewChat = vi.fn();
    render(
      <WelcomeFlow
        {...ONBOARDING_PROPS}
        health={HEALTH}
        providers={[makeProvider()]}
        consentProviderId="anthropic"
        onConsentChange={() => undefined}
        models={[makeModel()]}
        modelId="sonnet"
        onModelChange={() => undefined}
        cadProviders={[
          makeCad(),
          makeCad({
            id: 'opencascade',
            name: 'OpenCascade',
            available: false,
            version: null,
            reason: 'The opt-in shared library is missing.',
            measured_by: 'OpenCascade',
            mode: 'opt-in',
          }),
        ]}
        cadProviderId={null}
        onCadProviderChange={onCadProviderChange}
        onFinish={onFinish}
        onNewChat={onNewChat}
      />,
    );

    await goToStep(user, 1);
    await goToStep(user, 1);
    expect(screen.getByRole('heading', { name: 'Choose a CAD tool' })).toBeInTheDocument();
    expect(screen.getByText(/No CAD tool is selected by default/)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /FreeCAD/ })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: /OpenCascade/ })).toBeDisabled();
    expect(screen.getByText('The opt-in shared library is missing.')).toBeInTheDocument();
    expect(screen.getByText('Select a CAD tool, or choose Skip for now.')).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: /FreeCAD/ }));
    expect(onCadProviderChange).toHaveBeenCalledWith('freecad');

    await user.click(screen.getByRole('button', { name: 'Skip for now' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('heading', { name: 'Test the setup' })).toBeInTheDocument();
    expect(screen.getByText('dawn-cad-studio v0.1.0 · design available · STEP available')).toBeInTheDocument();
    expect(screen.getByText('Skipped')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('heading', { name: 'Ready to start' })).toBeInTheDocument();
    expect(screen.getByText('No CAD tool (skipped)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Finish' }));
    expect(onFinish).toHaveBeenCalledWith('chat');
    expect(onNewChat).not.toHaveBeenCalled();
  });

  it('can finish on the primitive playground at the requested step', async () => {
    const user = userEvent.setup();
    const onFinish = vi.fn();
    render(
      <WelcomeFlow
        {...ONBOARDING_PROPS}
        health={HEALTH}
        initialStep={4}
        onFinish={onFinish}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Ready to start' })).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Open the primitive playground' }));
    await user.click(screen.getByRole('button', { name: 'Finish' }));
    expect(onFinish).toHaveBeenCalledWith('playground');
  });

  it('closes with Set up later and keeps Escape disabled', async () => {
    const user = userEvent.setup();
    const onSkip = vi.fn();
    render(<WelcomeFlow {...ONBOARDING_PROPS} onSkip={onSkip} />);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Dawn CAD' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Set up later' }));
    expect(onSkip).toHaveBeenCalledTimes(1);
  });
});
