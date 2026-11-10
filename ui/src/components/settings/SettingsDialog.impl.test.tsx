import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../api/errors';
import { listModels } from '../../api/providers';
import { useRouting } from '../../state/routing';
import { usePreferences } from '../../state/preferences';
import type { SettingsResponse } from '../../api/types';
import { SettingsDialog } from './SettingsDialog';
import type { SettingsDialogProps, SettingsSection } from './SettingsDialog';

vi.mock('../../api/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/providers')>();
  return { ...actual, listModels: vi.fn() };
});

const SETTINGS: SettingsResponse = {
  offline: false,
  credentials: [
    {
      provider: 'openai',
      env_var: 'OPENAI_API_KEY',
      configured: true,
      source: 'stored',
    },
    {
      provider: 'openrouter',
      env_var: 'OPENROUTER_API_KEY',
      configured: true,
      source: 'environment',
    },
    {
      provider: 'codex',
      env_var: '',
      configured: true,
      source: 'subscription',
    },
  ],
  providers: [
    {
      id: 'local',
      name: 'Local helper',
      configured: true,
      notes: 'The local helper is template-only.',
      available: true,
      reason: null,
      source: null,
    },
    {
      id: 'openai',
      name: 'OpenAI',
      configured: true,
      notes: 'Remote provider notes, verbatim.',
      available: true,
      reason: null,
      source: 'stored',
    },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      configured: true,
      notes: '',
      available: null,
      reason: null,
      source: 'environment',
    },
    {
      id: 'codex',
      name: 'Codex CLI',
      configured: true,
      notes: '',
      available: true,
      reason: null,
      source: 'subscription (CLI)',
    },
  ],
};

const BASE_PROPS: SettingsDialogProps = {
  open: true,
  onOpenChange: () => undefined,
  section: 'general',
  onSectionChange: () => undefined,
  health: {
    status: 'ok',
    service: 'dawn-cad-studio',
    version: '0.1.0',
    offline: false,
    step_available: true,
    design_available: true,
    integrations: [],
    providers: ['local'],
    geometry_worker: { state: 'ready', version: '7.9.3', design_available: true },
  },
  connection: { baseUrl: 'http://127.0.0.1:8791', token: 'a'.repeat(24) },
  bridgeAvailable: false,
  settings: SETTINGS,
  settingsLoading: false,
  settingsError: null,
  onRefreshSettings: () => undefined,
  onSaveKey: async () => undefined,
  onClearKey: async () => undefined,
  cadProviders: [
    {
      id: 'freecad',
      name: 'FreeCAD',
      available: true,
      version: '1.1.4',
      reason: null,
      measured_by: 'FreeCAD',
      mode: 'opt-in',
    },
    {
      id: 'solidedge',
      name: 'Solid Edge',
      available: false,
      version: null,
      reason: 'Solid Edge is not installed on this machine.',
      measured_by: 'Solid Edge',
      mode: 'external',
    },
  ],
  cadLoading: false,
  cadError: null,
  onReprobeCad: () => undefined,
  integrations: [
    {
      id: 'freecad',
      name: 'FreeCAD',
      category: 'cad',
      platforms: ['linux'],
      status: 'available_via_neutral_file',
      capabilities: ['step', 'stl'],
      notes: 'FreeCAD imports STEP and STL natively.',
    },
    {
      id: 'solidworks',
      name: 'SOLIDWORKS',
      category: 'cad',
      platforms: ['windows'],
      status: 'native_api_unavailable',
      capabilities: ['step'],
      notes: 'Neutral-file imports only.',
    },
  ],
  onDisconnect: () => undefined,
  onReconnect: () => undefined,
  onRunSetup: () => undefined,
  onResetPreferences: () => undefined,
  onClearHistory: () => undefined,
  conversationCount: 3,
  localHistory: true,
  onLocalHistoryChange: () => undefined,
  theme: 'system',
  density: 'comfortable',
  motion: 'system',
  onThemeChange: () => undefined,
  onDensityChange: () => undefined,
  onMotionChange: () => undefined,
  appVersion: '0.1.0',
};

beforeEach(() => {
  vi.clearAllMocks();
});

function renderSettings(overrides: Partial<SettingsDialogProps> = {}) {
  return render(<SettingsDialog {...BASE_PROPS} {...overrides} />);
}

function providerCard(providerId: string): HTMLElement {
  const card = document.querySelector<HTMLElement>(`[data-provider="${providerId}"]`);
  if (!card) throw new Error(`provider card ${providerId} is missing`);
  return card;
}

function expectSecretAbsent(secret: string): void {
  for (const input of document.querySelectorAll('input')) {
    expect(input.value).not.toContain(secret);
  }
  expect(document.body.textContent ?? '').not.toContain(secret);
}

function SettingsHarness(): ReactElement {
  const [section, setSection] = useState<SettingsSection>('general');
  return (
    <SettingsDialog
      {...BASE_PROPS}
      open
      section={section}
      onSectionChange={setSection}
    />
  );
}

describe('SettingsDialog appearance and keyboard', () => {
  it('changes theme, density and motion through their radio groups', async () => {
    const onThemeChange = vi.fn();
    const onDensityChange = vi.fn();
    const onMotionChange = vi.fn();
    renderSettings({ onThemeChange, onDensityChange, onMotionChange });

    await userEvent.click(screen.getByRole('radio', { name: /Last Light/ }));
    expect(onThemeChange).toHaveBeenCalledWith('dark');

    await userEvent.click(screen.getByRole('radio', { name: /Compact/ }));
    expect(onDensityChange).toHaveBeenCalledWith('compact');

    await userEvent.click(screen.getByRole('radio', { name: /Reduced/ }));
    expect(onMotionChange).toHaveBeenCalledWith('reduced');

    expect(
      screen.getByText(/device’s reduced-motion setting is always respected/i),
    ).toBeInTheDocument();
  });

  it('shows simply Light and Dark while keeping System and the saved ids', async () => {
    renderSettings();
    const theme = screen.getByRole('radiogroup', { name: 'Theme' });
    expect(within(theme).getByRole('radio', { name: 'First Light' })).toBeInTheDocument();
    expect(within(theme).getByRole('radio', { name: 'Last Light' })).toBeInTheDocument();
    expect(within(theme).getByRole('radio', { name: /System/ })).toBeInTheDocument();
    expect(screen.queryByText('Vellum')).toBeNull();
    expect(screen.queryByText('Slate')).toBeNull();
  });

  it('moves through the section nav with the arrow keys', async () => {
    render(<SettingsHarness />);
    const general = screen.getByRole('button', { name: 'General' });
    general.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('button', { name: 'About' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('groups the rail and renders the chat and generation sections', async () => {
    const { rerender } = render(<SettingsHarness />);
    const rail = screen.getByRole('navigation', { name: 'Settings sections' });
    for (const label of ['Preferences', 'Workspace', 'System']) {
      expect(within(rail).getByText(label)).toBeInTheDocument();
    }
    rerender(<SettingsDialog {...BASE_PROPS} section="chat" />);
    expect(screen.getByRole('heading', { name: 'Chat' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /Animate new messages/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Replay' })).toBeInTheDocument();
    rerender(<SettingsDialog {...BASE_PROPS} section="generation" />);
    expect(screen.getByRole('heading', { name: 'Generation' })).toBeInTheDocument();
    expect(
      screen.getByRole('switch', { name: /Animate the waiting row/ }),
    ).toBeInTheDocument();
  });

  it('writes the animation switches to the shared preference store', async () => {
    usePreferences.getState().reset();
    renderSettings({ section: 'chat' });
    const chatSwitch = screen.getByRole('switch', { name: /Animate new messages/ });
    expect(chatSwitch).toBeChecked();
    await userEvent.click(chatSwitch);
    expect(usePreferences.getState().chatAnimations).toBe(false);
    expect(document.documentElement.getAttribute('data-chat-animations')).toBe('off');
    await userEvent.click(chatSwitch);
    expect(usePreferences.getState().chatAnimations).toBe(true);
    expect(document.documentElement.getAttribute('data-chat-animations')).toBe('on');
    usePreferences.getState().reset();
  });


  it('confirms before resetting preferences', async () => {
    const onResetPreferences = vi.fn();
    renderSettings({ onResetPreferences });
    await userEvent.click(screen.getByRole('button', { name: 'Reset preferences' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Reset preferences?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reset' }));
    expect(onResetPreferences).toHaveBeenCalledTimes(1);
  });
});

describe('SettingsDialog keys and provider status', () => {
  it('clears the key field immediately and never echoes the secret after save', async () => {
    const onSaveKey = vi.fn(async () => undefined);
    renderSettings({ section: 'models', onSaveKey });
    const card = providerCard('openai');
    const input = within(card).getByLabelText('API key for OpenAI');
    const secret = 'sk-test-secret-value-123';
    await userEvent.type(input, secret);
    await userEvent.click(within(card).getByRole('button', { name: 'Save key' }));

    expect(input).toHaveValue('');
    await waitFor(() => expect(onSaveKey).toHaveBeenCalledWith('openai', secret));
    expectSecretAbsent(secret);
    expect(within(card).getByRole('status').textContent).toMatch(/Key saved/);
  });

  it('clears the field even when the backend refuses the key and redacts detail text', async () => {
    const secret = 'sk-refused-secret-456';
    const onSaveKey = vi.fn(async () => {
      throw new ApiError({
        kind: 'http',
        code: 'invalid_request',
        message: 'The API key was refused',
        status: 422,
        details: [`The value ${secret} must not contain whitespace`],
      });
    });
    renderSettings({ section: 'models', onSaveKey });
    const card = providerCard('openai');
    const input = within(card).getByLabelText('API key for OpenAI');
    await userEvent.type(input, secret);
    await userEvent.click(within(card).getByRole('button', { name: 'Save key' }));

    expect(input).toHaveValue('');
    await waitFor(() =>
      expect(within(card).getByRole('alert').textContent).toMatch(/invalid_request/),
    );
    expect(within(card).getByRole('alert').textContent).not.toContain(secret);
    expectSecretAbsent(secret);
  });

  it('reveals the key only while the field is being edited', async () => {
    renderSettings({ section: 'models' });
    const card = providerCard('openai');
    const input = within(card).getByLabelText('API key for OpenAI');
    await userEvent.type(input, 'sk-show-me');
    expect(input).toHaveAttribute('type', 'password');
    await userEvent.click(within(card).getByRole('button', { name: 'Show key' }));
    expect(input).toHaveAttribute('type', 'text');
    fireEvent.blur(input);
    expect(input).toHaveAttribute('type', 'password');
  });

  it('shows the real credential source and disables clearing an environment key', () => {
    renderSettings({ section: 'models' });
    const openai = providerCard('openai');
    const openrouter = providerCard('openrouter');
    expect(within(openai).getByText('Key stored in Studio settings (OPENAI_API_KEY)')).toBeInTheDocument();
    expect(
      within(openrouter).getByText('Key loaded from the environment (OPENROUTER_API_KEY)'),
    ).toBeInTheDocument();
    expect(
      within(openrouter).getByText(/Remove it there to clear it/),
    ).toBeInTheDocument();
    expect(within(openrouter).getByRole('button', { name: 'Clear key' })).toBeDisabled();
    expect(within(openai).getByRole('button', { name: 'Clear key' })).toBeEnabled();
  });

  it('confirms before clearing a stored key', async () => {
    const onClearKey = vi.fn(async () => undefined);
    renderSettings({ section: 'models', onClearKey });
    const card = providerCard('openai');
    await userEvent.click(within(card).getByRole('button', { name: 'Clear key' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Clear the OpenAI API key?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Clear key' }));
    await waitFor(() => expect(onClearKey).toHaveBeenCalledWith('openai'));
  });

  it('surfaces an actionable sign-in line for a signed-out subscription', () => {
    renderSettings({
      section: 'models',
      providers: [
        {
          id: 'claude_code',
          name: 'Claude Code CLI',
          configured: true,
          notes: '',
          available: false,
          reason:
            'Claude Code CLI 2.1.319 is installed but reports that it is not signed in',
          source: 'subscription (CLI)',
        },
      ],
    });
    expect(
      screen.getByText(/is installed but reports that it is not signed in/),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Sign in with the Claude Code CLI/).length).toBeGreaterThan(0);
  });

  it('shows the live checking verdict instead of a stale settings row', () => {
    renderSettings({
      section: 'models',
      providers: [
        {
          id: 'codex_cli',
          name: 'Codex CLI',
          configured: false,
          notes: 'Uses the CLI sign-in.',
          available: null,
          reason: 'checking...',
          source: 'subscription (CLI)',
        },
      ],
    });
    const card = providerCard('codex_cli');
    expect(within(card).getByText('Checking…')).toBeInTheDocument();
    expect(within(card).getByText(/never marked available before the probe answers/)).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Check again' })).toBeInTheDocument();
  });

  it('folds codex into codex_cli and renders the subscription row once', () => {    renderSettings({ section: 'models' });
    expect(providerCard('codex_cli')).toBeInTheDocument();
    expect(document.querySelector('[data-provider="codex"]')).toBeNull();
    expect(screen.getByText(/Uses the CLI's own sign-in session/)).toBeInTheDocument();
  });

  it('auto-loads a subscription catalogue without egress consent', async () => {
    vi.mocked(listModels).mockResolvedValue({
      provider: 'claude_code',
      source: 'static',
      models: [
        { id: 'default', name: 'Claude Code default', free: false },
        { id: 'sonnet', name: 'Claude Sonnet (alias)', free: false },
      ],
    });
    renderSettings({
      section: 'models',
      providers: [
        {
          id: 'claude_code',
          name: 'Claude Code CLI',
          configured: true,
          notes: '',
          available: true,
          reason: 'Claude Code CLI 2.1.319 is installed and signed in',
          source: 'subscription (CLI)',
        },
      ],
    });
    const card = providerCard('claude_code');
    const details = card.querySelector<HTMLDetailsElement>(
      'details.settings-provider__disclosure',
    );
    if (!details) throw new Error('the provider disclosure is missing');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    await waitFor(() => expect(listModels).toHaveBeenCalledWith('claude_code', false));
    await waitFor(() =>
      expect(within(card).getAllByText(/2 models · source static/).length).toBeGreaterThan(0),
    );
  });

  it('never fetches a remote model catalog until the provider consent box is ticked', async () => {
    vi.mocked(listModels).mockResolvedValue({
      provider: 'openai',
      source: 'network',
      models: [
        { id: 'gpt-test', name: 'GPT Test', free: false, supports_tools: true },
        { id: 'gpt-free', name: 'GPT Free', free: true, supports_tools: false },
      ],
    });
    renderSettings({ section: 'models' });
    const card = providerCard('openai');
    const load = within(card).getByRole('button', { name: 'Load models' });
    expect(load).toBeDisabled();
    expect(listModels).not.toHaveBeenCalled();

    await userEvent.click(within(card).getByRole('checkbox'));
    expect(load).toBeEnabled();
    await userEvent.click(load);
    await waitFor(() => expect(listModels).toHaveBeenCalledWith('openai', true));
    await waitFor(() =>
      expect(within(card).getAllByText(/2 models · source network/).length).toBeGreaterThan(0),
    );
    expect(within(card).getByText('GPT Test')).toBeInTheDocument();
    expect(within(card).getByText('gpt-test')).toBeInTheDocument();
  });

  it('clears typed key text when the section is closed', async () => {
    function Harness(): ReactElement {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Reopen
          </button>
          <SettingsDialog
            {...BASE_PROPS}
            open={open}
            section="models"
            onOpenChange={setOpen}
          />
        </>
      );
    }
    render(<Harness />);
    const card = providerCard('openai');
    await userEvent.type(within(card).getByLabelText('API key for OpenAI'), 'sk-close-me');
    await userEvent.keyboard('{Escape}');
    await screen.findByRole('button', { name: 'Reopen' });
    await userEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    const reopened = providerCard('openai');
    expect(within(reopened).getByLabelText('API key for OpenAI')).toHaveValue('');
  });
});

describe('SettingsDialog CAD tools', () => {
  it('re-probes, keeps a stale list, and shows real integration statuses', async () => {
    const onReprobeCad = vi.fn();
    renderSettings({
      section: 'cad',
      onReprobeCad,
      cadError: '503: geometry_worker_unavailable',
      cadProbedAt: '2026-11-03T14:32:00Z',
    });
    await userEvent.click(screen.getByRole('button', { name: 'Re-probe' }));
    expect(onReprobeCad).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Stale')).toBeInTheDocument();
    expect(screen.getAllByText('FreeCAD').length).toBeGreaterThan(0);
    expect(screen.getByText('Solid Edge is not installed on this machine.')).toBeInTheDocument();
    expect(screen.getByText('available via neutral file')).toBeInTheDocument();
    expect(screen.getByText('native api unavailable')).toBeInTheDocument();
    expect(screen.getByText('FreeCAD imports STEP and STL natively.')).toBeInTheDocument();
    expect(screen.getByText(/Probed /)).toBeInTheDocument();
    expect(screen.getByText('Choose the tool that builds and measures your parts.')).toBeInTheDocument();
    expect(screen.getByText('Applies to your next design request.')).toBeInTheDocument();
    expect(screen.getByText('File hand-off destinations')).toBeInTheDocument();
    expect(screen.getByText(/Neutral-file destinations\./)).toBeInTheDocument();
  });

  it('selects a build target only when the app shell supplies the callback', async () => {
    const onCadProviderChange = vi.fn();
    renderSettings({
      section: 'cad',
      cadProviderId: null,
      onCadProviderChange,
    });
    const freecadRow = screen.getByRole('radio', { name: /FreeCAD/ });
    await userEvent.click(freecadRow);
    expect(onCadProviderChange).toHaveBeenCalledWith('freecad');
    const solidEdgeRow = screen.getByRole('radio', { name: /Solid Edge/ });
    expect(solidEdgeRow).toBeDisabled();
  });

  it('writes the session CAD target through the shared store when no prop callback exists', async () => {
    act(() => useRouting.setState({ cadProviderId: null }));
    renderSettings({ section: 'cad' });
    fireEvent.click(screen.getByRole('radio', { name: /FreeCAD/ }));
    expect(useRouting.getState().cadProviderId).toBe('freecad');
    act(() => useRouting.setState({ cadProviderId: null }));
  });
});

describe('SettingsDialog connection and data', () => {
  it('shows an em dash for every unreported connection fact', () => {
    renderSettings({
      section: 'connection',
      health: null,
      connection: null,
      bridgeAvailable: false,
    });
    expect(screen.getByText('Unreachable')).toBeInTheDocument();
    expect(screen.getByText('In memory only (not displayed)')).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThan(2);
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeDisabled();
  });

  it('invokes reconnect, disconnect and setup actions', async () => {
    const onReconnect = vi.fn();
    const onDisconnect = vi.fn();
    const onRunSetup = vi.fn();
    renderSettings({ section: 'connection', onReconnect, onDisconnect, onRunSetup });
    await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    await userEvent.click(screen.getByRole('button', { name: 'Run setup again' }));
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(onRunSetup).toHaveBeenCalledTimes(1);
    expect(screen.getByText('http://127.0.0.1:8791')).toBeInTheDocument();
  });

  it('turns local history off and confirms before clearing it', async () => {
    const onLocalHistoryChange = vi.fn();
    const onClearHistory = vi.fn();
    renderSettings({
      section: 'data',
      onLocalHistoryChange,
      onClearHistory,
      conversationCount: 3,
      confirmClearHistory: true,
    });
    await userEvent.click(screen.getByRole('switch', { name: /Keep conversation history/ }));
    expect(onLocalHistoryChange).toHaveBeenCalledWith(false);

    await userEvent.click(screen.getByRole('button', { name: 'Clear history (3)' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Clear local history?' });
    expect(within(dialog).getByText(/3 conversations and their messages/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Clear history' }));
    expect(onClearHistory).toHaveBeenCalledTimes(1);
  });

  it('calls the clear action directly when the shell owns the confirm', async () => {
    const onClearHistory = vi.fn();
    renderSettings({
      section: 'data',
      onClearHistory,
      conversationCount: 1,
      confirmClearHistory: false,
    });
    await userEvent.click(screen.getByRole('button', { name: 'Clear history (1)' }));
    expect(onClearHistory).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Clear local history?' })).toBeNull();
  });
});

describe('SettingsDialog shortcuts and about', () => {
  it('filters the shortcut table and renders platform key caps', async () => {
    renderSettings({ section: 'shortcuts', platform: 'other' });
    expect(screen.getAllByText('Ctrl').length).toBeGreaterThan(0);
    await userEvent.type(screen.getByRole('textbox', { name: 'Search shortcuts' }), 'palette');
    expect(screen.getByText('Open the command palette')).toBeInTheDocument();
    expect(screen.queryByText('New chat')).toBeNull();
    await userEvent.clear(screen.getByRole('textbox', { name: 'Search shortcuts' }));
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Search shortcuts' }),
      'no-such-shortcut',
    );
    expect(screen.getByText(/No shortcuts match/)).toBeInTheDocument();
  });

  it('shows honest version facts, notices and a secret-free diagnostics block', () => {
    renderSettings({
      section: 'about',
      buildDate: null,
      lastErrorCode: 'geometry_worker_unavailable',
    });
    expect(screen.getByText('MIT OR Apache-2.0')).toBeInTheDocument();
    expect(screen.getByText('Three.js')).toBeInTheDocument();
    expect(screen.queryByText('Build date')).toBeNull();
    const diagnostics = screen.getByLabelText('Diagnostics block').textContent ?? '';
    expect(diagnostics).toContain('provider.openai=configured');
    expect(diagnostics).toContain('cad.freecad=available,1.1.4');
    expect(diagnostics).toContain('last_error=geometry_worker_unavailable');
    expect(diagnostics.toLowerCase()).not.toContain('token=');
    expect(diagnostics).not.toContain('a'.repeat(24));
    expect(diagnostics.toLowerCase()).not.toContain('sk-');
  });

  it('shows the one-way key note verbatim', () => {
    renderSettings({ section: 'models' });
    expect(
      screen.getByText(/Keys are saved locally and cannot be read back/),
    ).toBeInTheDocument();
  });
});
