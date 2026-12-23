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
      provider: 'anthropic',
      env_var: 'ANTHROPIC_API_KEY',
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
      provider: 'opencode_go',
      env_var: 'OPENCODE_API_KEY',
      configured: false,
      source: 'none',
    },
  ],
  providers: [
    {
      id: 'opencode_go',
      name: 'OpenCode Go',
      kind: 'api_key',
      configured: false,
      notes: 'OpenCode Go subscription.',
      available: null,
      reason: null,
      source: null,
      key_env: 'OPENCODE_API_KEY',
      key_url: 'https://opencode.ai/console',
      options: [],
      default_model: 'deepseek-v4.1-flash',
    },
    {
      id: 'anthropic',
      name: 'Anthropic',
      kind: 'api_key',
      configured: true,
      notes: 'Remote provider notes, verbatim.',
      available: null,
      reason: null,
      source: 'stored',
      key_env: 'ANTHROPIC_API_KEY',
      key_url: 'https://console.anthropic.com/settings/keys',
      options: [],
      default_model: 'claude-sonnet-4-5',
    },
    {
      id: 'openai',
      name: 'OpenAI',
      kind: 'api_key',
      configured: true,
      notes: '',
      available: null,
      reason: null,
      source: 'environment',
      key_env: 'OPENAI_API_KEY',
      key_url: 'https://platform.openai.com/api-keys',
      options: [],
      default_model: 'gpt-5-mini',
    },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      kind: 'api_key',
      configured: true,
      notes: '',
      available: null,
      reason: null,
      source: 'environment',
      key_env: 'OPENROUTER_API_KEY',
      key_url: 'https://openrouter.ai/keys',
      options: [],
      default_model: null,
    },
    {
      id: 'bedrock',
      name: 'Amazon Bedrock',
      kind: 'api_key',
      configured: false,
      notes: 'Bedrock API key plus a region.',
      available: null,
      reason: null,
      source: null,
      key_env: 'AWS_BEARER_TOKEN_BEDROCK',
      key_url: 'https://console.aws.amazon.com/bedrock/',
      options: [
        {
          name: 'region',
          label: 'Region',
          value: 'us-east-1',
          required: false,
          placeholder: 'us-east-1',
        },
      ],
      default_model: 'anthropic.claude-sonnet-4-5-20250929-v1:0',
    },
    {
      id: 'ollama',
      name: 'Ollama (local)',
      kind: 'local',
      configured: true,
      notes: 'Runs on this machine.',
      available: null,
      reason: null,
      source: null,
      key_env: null,
      key_url: null,
      options: [
        {
          name: 'base_url',
          label: 'Base URL',
          value: 'http://127.0.0.1:11434',
          required: false,
          placeholder: 'http://127.0.0.1:11434',
        },
      ],
      default_model: null,
    },
    {
      id: 'local',
      name: 'Local Deterministic Helper',
      kind: 'builtin',
      configured: true,
      notes: 'The local helper is template-only.',
      available: null,
      reason: null,
      source: null,
      key_env: null,
      key_url: null,
      options: [],
      default_model: null,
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
  onSaveOptions: async () => undefined,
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
  it('changes theme, density and reduce motion', async () => {
    const onThemeChange = vi.fn();
    const onDensityChange = vi.fn();
    const onMotionChange = vi.fn();
    renderSettings({ onThemeChange, onDensityChange, onMotionChange });

    await userEvent.click(screen.getByRole('radio', { name: /Dark/ }));
    expect(onThemeChange).toHaveBeenCalledWith('dark');

    await userEvent.click(screen.getByRole('radio', { name: /Compact/ }));
    expect(onDensityChange).toHaveBeenCalledWith('compact');

    const motion = screen.getByRole('switch', { name: 'Reduce motion' });
    expect(motion).not.toBeChecked();
    await userEvent.click(motion);
    expect(onMotionChange).toHaveBeenCalledWith('reduced');
  });

  it('shows simply Light and Dark while keeping System and the saved ids', async () => {
    renderSettings();
    const theme = screen.getByRole('radiogroup', { name: 'Theme' });
    expect(within(theme).getByRole('radio', { name: 'Light' })).toBeInTheDocument();
    expect(within(theme).getByRole('radio', { name: 'Dark' })).toBeInTheDocument();
    expect(within(theme).getByRole('radio', { name: 'System' })).toBeInTheDocument();
    expect(screen.queryByText('Vellum')).toBeNull();
    expect(screen.queryByText('Slate')).toBeNull();
  });

  it('moves through the six-section nav with the arrow keys', async () => {
    render(<SettingsHarness />);
    const general = screen.getByRole('button', { name: 'General' });
    general.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: 'AI & Models' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('button', { name: 'About' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('renders a flat six-tab rail without group dividers, rail search or footer chrome', () => {
    render(<SettingsHarness />);
    const rail = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(within(rail).getAllByRole('button')).toHaveLength(6);
    expect(within(rail).queryByRole('searchbox')).toBeNull();
    for (const label of ['Preferences', 'Workspace', 'System']) {
      expect(within(rail).queryByText(label)).toBeNull();
    }
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    expect(screen.queryByText(/Preferences save on this device/)).toBeNull();
  });

  it('absorbs chat preferences into General and removes animation previews', async () => {
    usePreferences.getState().reset();
    renderSettings();
    await userEvent.click(screen.getByRole('radio', { name: 'Ctrl / ⌘ + Enter' }));
    expect(usePreferences.getState().sendShortcut).toBe('mod-enter');
    await userEvent.click(screen.getByRole('radio', { name: 'Large' }));
    expect(usePreferences.getState().chatTextSize).toBe('large');
    const times = screen.getByRole('switch', { name: 'Show message times' });
    expect(times).not.toBeChecked();
    await userEvent.click(times);
    expect(usePreferences.getState().showTimestamps).toBe(true);
    expect(screen.queryByRole('button', { name: 'Replay' })).toBeNull();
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

describe('SettingsDialog provider list', () => {
  it('switches between configured and all providers from the top filter', async () => {
    const user = userEvent.setup();
    renderSettings({ section: 'models' });
    expect(screen.getByRole('heading', { name: 'Model labs' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Gateways & clouds' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'On this machine' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'OpenCode' })).toBeNull();
    expect(providerCard('anthropic')).toBeInTheDocument();
    expect(document.querySelector('[data-provider="opencode_go"]')).toBeNull();
    expect(document.querySelector('[data-provider="bedrock"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Configured' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: 'OpenCode' })).toBeInTheDocument();
    expect(providerCard('opencode_go')).toBeInTheDocument();
    expect(providerCard('bedrock')).toBeInTheDocument();
  });

  it('shows the reasoning effort choice in the same tab', async () => {
    usePreferences.getState().reset();
    renderSettings({ section: 'models' });
    expect(
      screen.getByText('Auto adapts thinking depth per step; Off skips thinking where supported.'),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'High' }));
    expect(usePreferences.getState().reasoningEffort).toBe('high');
    usePreferences.getState().reset();
  });

  it('filters the provider list by name and environment variable', async () => {
    renderSettings({ section: 'models' });
    const search = screen.getByRole('searchbox', { name: 'Search providers' });
    await userEvent.type(search, 'bedrock');
    expect(providerCard('bedrock')).toBeInTheDocument();
    expect(document.querySelector('[data-provider="anthropic"]')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Gateways & clouds' })).toBeInTheDocument();

    await userEvent.clear(search);
    await userEvent.type(search, 'ANTHROPIC_API_KEY');
    expect(providerCard('anthropic')).toBeInTheDocument();
    expect(document.querySelector('[data-provider="openai"]')).toBeNull();

    await userEvent.clear(search);
    await userEvent.type(search, 'no-such-provider');
    expect(screen.getByText(/No provider matches/)).toBeInTheDocument();
  });

  it('shows the key source and the inline Get a key link', () => {
    renderSettings({ section: 'models' });
    const anthropic = providerCard('anthropic');
    expect(within(anthropic).getByText('Stored locally')).toBeInTheDocument();
    const link = within(anthropic).getByRole('link', { name: /Get a key/ });
    expect(link).toHaveAttribute('href', 'https://console.anthropic.com/settings/keys');
    expect(link).toHaveAttribute('target', '_blank');
    expect(within(anthropic).getByText(/Saved locally on this device and never shown again/)).toBeInTheDocument();
  });

  it('clears the key field immediately and never echoes the secret after save', async () => {
    const onSaveKey = vi.fn(async () => undefined);
    renderSettings({ section: 'models', onSaveKey });
    const card = providerCard('anthropic');
    const input = within(card).getByLabelText('API key for Anthropic');
    const secret = 'sk-test-secret-value-123';
    await userEvent.type(input, secret);
    await userEvent.click(within(card).getByRole('button', { name: 'Save' }));

    expect(input).toHaveValue('');
    await waitFor(() => expect(onSaveKey).toHaveBeenCalledWith('anthropic', secret));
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
    const card = providerCard('anthropic');
    const input = within(card).getByLabelText('API key for Anthropic');
    await userEvent.type(input, secret);
    await userEvent.click(within(card).getByRole('button', { name: 'Save' }));

    expect(input).toHaveValue('');
    await waitFor(() =>
      expect(within(card).getByRole('alert').textContent).toMatch(/invalid_request/),
    );
    expect(within(card).getByRole('alert').textContent).not.toContain(secret);
    expectSecretAbsent(secret);
  });

  it('reveals the key only while the field is being edited', async () => {
    renderSettings({ section: 'models' });
    const card = providerCard('anthropic');
    const input = within(card).getByLabelText('API key for Anthropic');
    await userEvent.type(input, 'sk-show-me');
    expect(input).toHaveAttribute('type', 'password');
    await userEvent.click(within(card).getByRole('button', { name: 'Show' }));
    expect(input).toHaveAttribute('type', 'text');
    fireEvent.blur(input);
    expect(input).toHaveAttribute('type', 'password');
  });

  it('shows the real credential source and disables clearing an environment key', () => {
    renderSettings({ section: 'models' });
    const anthropic = providerCard('anthropic');
    const openrouter = providerCard('openrouter');
    expect(within(anthropic).getByText('Stored locally')).toBeInTheDocument();
    expect(
      within(openrouter).getByText('From environment (OPENROUTER_API_KEY)'),
    ).toBeInTheDocument();
    expect(within(openrouter).getByText(/Remove it there to clear it/)).toBeInTheDocument();
    expect(within(openrouter).getByRole('button', { name: 'Clear' })).toBeDisabled();
    expect(within(anthropic).getByRole('button', { name: 'Clear' })).toBeEnabled();
  });

  it('shows No API key saved for a source none credential instead of From environment', async () => {
    renderSettings({ section: 'models' });
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    const opencode = providerCard('opencode_go');
    expect(within(opencode).getByText('No API key saved')).toBeInTheDocument();
    expect(within(opencode).queryByText(/From environment/)).toBeNull();
    expect(within(opencode).queryByText(/Save a key in Settings/)).toBeNull();
  });

  it('confirms before clearing a stored key', async () => {
    const onClearKey = vi.fn(async () => undefined);
    renderSettings({ section: 'models', onClearKey });
    const card = providerCard('anthropic');
    await userEvent.click(within(card).getByRole('button', { name: 'Clear' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Clear the Anthropic API key?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Clear key' }));
    await waitFor(() => expect(onClearKey).toHaveBeenCalledWith('anthropic'));
  });

  it('saves a provider option through the same settings callback', async () => {
    const onSaveOptions = vi.fn(async () => undefined);
    renderSettings({ section: 'models', onSaveOptions });
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    const card = providerCard('bedrock');
    const region = within(card).getByLabelText('Region for Amazon Bedrock');
    expect(region).toHaveValue('us-east-1');
    await userEvent.clear(region);
    await userEvent.type(region, 'eu-west-1');
    await userEvent.click(within(card).getByRole('button', { name: 'Save options' }));
    await waitFor(() =>
      expect(onSaveOptions).toHaveBeenCalledWith('bedrock', { region: 'eu-west-1' }),
    );
    expect(within(card).getByText('Options saved.')).toBeInTheDocument();
  });

  it('saves a local provider base URL without asking for a key', async () => {
    const onSaveOptions = vi.fn(async () => undefined);
    renderSettings({ section: 'models', onSaveOptions });
    const card = providerCard('ollama');
    expect(within(card).queryByLabelText('API key for Ollama (local)')).toBeNull();
    const base = within(card).getByLabelText('Base URL for Ollama (local)');
    await userEvent.clear(base);
    await userEvent.type(base, 'http://127.0.0.1:11500');
    await userEvent.click(within(card).getByRole('button', { name: 'Save options' }));
    await waitFor(() =>
      expect(onSaveOptions).toHaveBeenCalledWith('ollama', {
        base_url: 'http://127.0.0.1:11500',
      }),
    );
  });

  it('fetches the remote model catalog directly with one click and shows a concise count', async () => {
    vi.mocked(listModels).mockResolvedValue({
      provider: 'anthropic',
      source: 'network',
      models: [
        { id: 'claude-test', name: 'Claude Test', free: false, supports_tools: true },
        { id: 'claude-free', name: 'Claude Free', free: true, supports_tools: false },
      ],
    });
    renderSettings({ section: 'models' });
    const card = providerCard('anthropic');
    const details = card.querySelector<HTMLDetailsElement>('details.settings-provider__disclosure');
    if (!details) throw new Error('the provider disclosure is missing');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(within(card).queryByRole('checkbox')).toBeNull();
    const fetch = within(card).getByRole('button', { name: 'Fetch models' });
    expect(fetch).toBeEnabled();
    expect(listModels).not.toHaveBeenCalled();

    await userEvent.click(fetch);
    await waitFor(() => expect(listModels).toHaveBeenCalledWith('anthropic', true));
    expect(await within(card).findByText('2 models loaded')).toBeInTheDocument();
    expect(within(card).queryByText('Claude Test')).toBeNull();
    expect(within(card).queryByText('claude-test')).toBeNull();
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
    const card = providerCard('anthropic');
    await userEvent.type(within(card).getByLabelText('API key for Anthropic'), 'sk-close-me');
    await userEvent.keyboard('{Escape}');
    await screen.findByRole('button', { name: 'Reopen' });
    await userEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    const reopened = providerCard('anthropic');
    expect(within(reopened).getByLabelText('API key for Anthropic')).toHaveValue('');
  });
});

describe('SettingsDialog CAD tools', () => {
  it('refreshes, keeps a stale list and shows human-friendly export destinations', async () => {
    const onReprobeCad = vi.fn();
    renderSettings({
      section: 'cad',
      onReprobeCad,
      cadError: '503: geometry_worker_unavailable',
      cadProbedAt: '2026-11-03T14:32:00Z',
    });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onReprobeCad).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Stale')).toBeInTheDocument();
    expect(screen.getAllByText('FreeCAD').length).toBeGreaterThan(0);
    expect(screen.getByText('Solid Edge is not installed on this machine.')).toBeInTheDocument();
    expect(screen.getByText('Build engine')).toBeInTheDocument();
    expect(screen.getByText('After a FreeCAD build')).toBeInTheDocument();
    expect(screen.getByText(/Updated /)).toBeInTheDocument();
    expect(screen.getByText('Choose the tool that builds and measures your parts.')).toBeInTheDocument();
    expect(screen.getByText('Applies to your next design request.')).toBeInTheDocument();
    expect(screen.getByText('Export destinations')).toBeInTheDocument();
    const destinations = screen.getByRole('table', { name: 'Export destinations' });
    const freecadRow = within(destinations).getByRole('row', { name: /FreeCAD/ });
    expect(within(freecadRow).getByText('STEP · STL')).toBeInTheDocument();
    const solidworksRow = within(destinations).getByRole('row', { name: /SOLIDWORKS/ });
    expect(within(solidworksRow).getByText('STEP')).toBeInTheDocument();
    expect(screen.queryByText('available_via_neutral_file')).toBeNull();
    expect(screen.queryByText('native_api_unavailable')).toBeNull();
    expect(screen.queryByText('File hand-off destinations')).toBeNull();
  });

  it('never shows a placeholder probe time when none was reported', () => {
    renderSettings({ section: 'cad', cadProbedAt: null });
    expect(screen.queryByText(/Probe time not reported/)).toBeNull();
    expect(screen.queryByText(/Updated /)).toBeNull();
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

  it('displays local FEA solvers, closed-loop feedback toggle, and connector categories', async () => {
    const onReprobeAnalysis = vi.fn();
    renderSettings({
      section: 'cad',
      analysisSolvers: [
        {
          id: 'calculix',
          name: 'CalculiX',
          available: true,
          version: '2.22',
          capabilities: ['static_structural', 'von_mises'],
        },
      ],
      onReprobeAnalysis,
    });
    expect(screen.getByText('Analysis & closed-loop FEA')).toBeInTheDocument();
    expect(screen.getByText('CalculiX')).toBeInTheDocument();
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Closed-loop chat feedback' })).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Check solvers' }));
    expect(onReprobeAnalysis).toHaveBeenCalledTimes(1);
  });
});

describe('SettingsDialog local backend and data', () => {
  it('shows Unreachable and diagnostics em dashes when health is absent', () => {
    renderSettings({
      section: 'about',
      health: null,
      connection: null,
      bridgeAvailable: false,
    });
    expect(screen.getByText('Unreachable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run setup' })).toBeInTheDocument();
    const diagnostics = screen.getByLabelText('Diagnostics block').textContent ?? '';
    expect(diagnostics).toContain('health=—');
    expect(diagnostics).toContain('worker_version=—');
    expect(screen.queryByText('In memory only (not displayed)')).toBeNull();
  });

  it('hides Disconnect when the desktop bridge owns the connection', () => {
    renderSettings({ section: 'about', bridgeAvailable: true });
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    expect(screen.getByText('Connected')).toBeInTheDocument();
  });

  it('invokes reconnect, disconnect and setup actions', async () => {
    const onReconnect = vi.fn();
    const onDisconnect = vi.fn();
    const onRunSetup = vi.fn();
    renderSettings({ section: 'about', onReconnect, onDisconnect, onRunSetup });
    await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    await userEvent.click(screen.getByRole('button', { name: 'Run setup' }));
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
    await userEvent.click(screen.getByRole('switch', { name: /Save conversation history/ }));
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
  it('renders only the three compact shortcut groups with platform key caps', () => {
    renderSettings({ section: 'shortcuts', platform: 'other' });
    expect(screen.getAllByText('Ctrl').length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: 'Workspace' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Composer' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '3D & Inspector' })).toBeInTheDocument();
    expect(screen.getByText('Open the command palette')).toBeInTheDocument();
    expect(screen.getByText('New chat')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Search shortcuts' })).toBeNull();
    expect(screen.queryByText('Move focus')).toBeNull();
    expect(screen.queryByText('Zoom with wheel')).toBeNull();
    expect(screen.queryByText('2D canvas')).toBeNull();
  });

  it('reflects the send shortcut preference in the Composer group', () => {
    usePreferences.getState().reset();
    usePreferences.getState().setSendShortcut('mod-enter');
    renderSettings({ section: 'shortcuts', platform: 'other' });
    const composer = screen.getByRole('table', { name: 'Composer shortcuts' });
    const sendRow = within(composer).getByRole('row', { name: /Send message/ });
    expect(within(sendRow).getByText('Ctrl')).toBeInTheDocument();
    usePreferences.getState().reset();
  });

  it('shows honest version facts, notices and a secret-free diagnostics block', () => {
    renderSettings({
      section: 'about',
      buildDate: null,
      lastErrorCode: 'geometry_worker_unavailable',
    });
    expect(screen.getByText('MIT OR Apache-2.0')).toBeInTheDocument();
    expect(screen.getByText('Three.js')).toBeInTheDocument();
    expect(screen.getByText('OpenCascade 7.9.3')).toBeInTheDocument();
    expect(screen.getByText('Local backend')).toBeInTheDocument();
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
