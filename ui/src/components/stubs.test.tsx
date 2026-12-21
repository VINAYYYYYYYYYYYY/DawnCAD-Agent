import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { DesignResult, JournalEvent } from '../api/types';
import { BuildsScreen } from './builds/BuildsScreen';
import { LogsScreen } from './logs/LogsScreen';
import { SettingsDialog } from './settings/SettingsDialog';
import { CommandPalette } from './settings/CommandPalette';
import { Playground } from './playground/Playground';
import type { SettingsSection } from './settings/SettingsDialog';

const DESIGN_ID = 'a'.repeat(64);

const DESIGN: DesignResult = {
  design_id: DESIGN_ID,
  label: 'L-bracket 03',
  provider: 'freecad',
  provider_version: '1.1.4',
  measured_by: 'FreeCAD',
  script: {},
  measured: {
    volume_mm3: 84120,
    surface_area_mm2: 18450,
    centroid_mm: [20, 20, 10],
    bounds: { min: [0, 0, 0], max: [60, 45, 40] },
    size_mm: [60, 45, 40],
    valid: true,
    solid_count: 1,
    mass_g: null,
  },
  checks: [
    {
      id: 'volume',
      label: 'Volume',
      expected: [83000, 85000],
      measured: 84120,
      tolerance: 10,
      unit: 'mm3',
      passed: true,
      status: 'passed',
    },
  ],
  verified: true,
  view: {
    positions: [],
    normals: [],
    indices: [],
    vertex_count: 0,
    triangle_count: 1842,
    deflection_mm: 0.1,
    engine: 'ocp',
    bounds: { min: [0, 0, 0], max: [60, 45, 40] },
    solids: 1,
    warnings: [],
  },
  artifacts: {
    script_sha256: 'b'.repeat(64),
    step_sha256: 'c'.repeat(64),
    native_sha256: null,
    native_kind: null,
  },
  journal_head: 'd'.repeat(64),
  material: null,
  tolerances: [],
  declared_envelope: null,
  cached: false,
  warnings: [],
  component_count: 1,
  fused: false,
};

function journalEvent(
  sequence: number,
  type: string,
  payload: Record<string, unknown> = {},
): JournalEvent {
  return {
    sequence,
    event_type: type,
    aggregate_id: DESIGN_ID,
    payload: { design_id: DESIGN_ID, ...payload },
    digest: 'd'.repeat(64),
    occurred_at: '2026-11-03T14:32:00Z',
    previous_event_digest: 'e'.repeat(64),
    event_digest: 'f'.repeat(64),
  };
}

describe('BuildsScreen', () => {
  it('derives its header counts and rows from journal events', () => {
    const events = [
      journalEvent(1, 'provider.build.requested', { provider: 'freecad' }),
      journalEvent(2, 'design.checked', {
        verified: true,
        checks: [{ status: 'passed' }],
      }),
    ];
    render(
      <BuildsScreen
        events={events}
        designs={{ [DESIGN_ID]: DESIGN }}
        linkedDesignIds={[DESIGN_ID]}
        loading={false}
        error={null}
        pollError={null}
        designAvailable
        onOpenPanel={() => undefined}
        onOpenConversation={() => undefined}
        onOpenLogs={() => undefined}
        onRefresh={() => undefined}
        onExportCsv={() => undefined}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Builds' })).toBeInTheDocument();
    expect(screen.getByText('L-bracket 03')).toBeInTheDocument();
    expect(screen.getAllByText('Verified').length).toBeGreaterThan(0);
    expect(screen.getByText(/source: journal events \+ local design store/)).toBeInTheDocument();
  });

  it('renders the empty state instead of a fake row', () => {
    render(
      <BuildsScreen
        events={[]}
        designs={{}}
        linkedDesignIds={[]}
        loading={false}
        error={null}
        pollError={null}
        designAvailable
        onOpenPanel={() => undefined}
        onOpenConversation={() => undefined}
        onOpenLogs={() => undefined}
        onRefresh={() => undefined}
        onExportCsv={() => undefined}
      />,
    );
    expect(screen.getByText('No builds yet')).toBeInTheDocument();
  });
});

describe('LogsScreen', () => {
  it('only shows Chain OK for a verified chain', () => {
    const events = [journalEvent(1, 'chat.turn', { provider: 'local' })];
    const { rerender } = render(
      <LogsScreen initialView="journal"
        events={events}
        verification={{ ok: true, event_count: 1, head_digest: 'a'.repeat(64), first_bad_sequence: null }}
        verifying={false}
        verifyError={null}
        pollError={null}
        polling={false}
        designAvailable
        backendLogAvailable={false}
        backendLogTail={null}
        onVerify={() => undefined}
        onRefresh={() => undefined}
        onExportJsonl={() => undefined}
        onClearLoaded={() => undefined}
      />,
    );
    expect(screen.getByText('Chain OK')).toBeInTheDocument();
    rerender(
      <LogsScreen initialView="journal"
        events={events}
        verification={{ ok: false, event_count: 1, head_digest: null, first_bad_sequence: 1 }}
        verifying={false}
        verifyError={null}
        pollError={null}
        polling={false}
        designAvailable
        backendLogAvailable={false}
        backendLogTail={null}
        onVerify={() => undefined}
        onRefresh={() => undefined}
        onExportJsonl={() => undefined}
        onClearLoaded={() => undefined}
      />,
    );
    expect(screen.queryByText('Chain OK')).toBeNull();
    expect(screen.getByText('Chain not verified')).toBeInTheDocument();
  });

  it('says the backend log is not provided instead of inventing one', () => {
    render(
      <LogsScreen initialView="journal"
        events={[]}
        verification={null}
        verifying={false}
        verifyError={null}
        pollError={null}
        polling={false}
        designAvailable={null}
        backendLogAvailable={false}
        backendLogTail={null}
        onVerify={() => undefined}
        onRefresh={() => undefined}
        onExportJsonl={() => undefined}
        onClearLoaded={() => undefined}
      />,
    );
    expect(screen.getByText(/This build does not provide the backend log/)).toBeInTheDocument();
  });
});

describe('SettingsDialog', () => {
  const props = {
    open: true,
    onOpenChange: () => undefined,
    section: 'general' as SettingsSection,
    onSectionChange: () => undefined,
    health: null,
    connection: null,
    bridgeAvailable: false,
    settings: null,
    settingsLoading: false,
    settingsError: null,
    onRefreshSettings: () => undefined,
    onSaveKey: async () => undefined,
    onClearKey: async () => undefined,
    cadProviders: [],
    cadLoading: false,
    cadError: null,
    onReprobeCad: () => undefined,
    integrations: [],
    onDisconnect: () => undefined,
    onReconnect: () => undefined,
    onRunSetup: () => undefined,
    onResetPreferences: () => undefined,
    onClearHistory: () => undefined,
    conversationCount: 0,
    localHistory: true,
    onLocalHistoryChange: () => undefined,
    theme: 'system' as const,
    density: 'comfortable' as const,
    motion: 'system' as const,
    onThemeChange: () => undefined,
    onDensityChange: () => undefined,
    onMotionChange: () => undefined,
    appVersion: '0.1.0',
  };

  it('renders every settings section', () => {
    render(<SettingsDialog {...props} />);
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    for (const label of [
      'General',
      'Chat',
      'Generation',
      'AI providers',
      'CAD tools',
      'Connection',
      'Data & privacy',
      'Shortcuts',
      'About',
    ]) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
  });

  it('explains that keys are one-way', () => {
    render(
      <SettingsDialog
        {...props}
        section="models"
        settings={{
          offline: false,
          credentials: [],
          providers: [
            {
              id: 'openai',
              name: 'OpenAI',
              kind: 'api_key',
              configured: true,
              notes: '',
              available: null,
              reason: null,
              source: 'stored',
              key_env: 'OPENAI_API_KEY',
              key_url: null,
              options: [],
              default_model: 'gpt-5-mini',
            },
          ],
        }}
      />,
    );
    expect(
      screen.getByText(/Keys are saved locally and cannot be read back/),
    ).toBeInTheDocument();
  });
});

describe('CommandPalette', () => {
  it('filters actions, navigates with the keyboard and runs the active one', async () => {
    const onRun = vi.fn();
    render(
      <CommandPalette
        open
        onOpenChange={() => undefined}
        actions={[
          { id: 'new-chat', label: 'New chat', shortcut: 'mod+n' },
          { id: 'settings', label: 'Open settings' },
        ]}
        onRun={onRun}
        conversations={[]}
        onOpenConversation={() => undefined}
      />,
    );
    const input = screen.getByRole('combobox');
    await userEvent.type(input, 'settings');
    await userEvent.keyboard('{Enter}');
    expect(onRun).toHaveBeenCalledWith('settings');
  });
});

describe('Playground', () => {
  it('offers the real primitive actions and says what is not available', () => {
    render(
      <Playground
        health={null}
        cadProviders={[]}
        cadLoading={false}
        cadError={null}
        preview={null}
        previewing={false}
        previewError={null}
        onPreview={() => undefined}
        imported={null}
        importing={false}
        importError={null}
        onImportStep={() => undefined}
        stepAvailable={false}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Playground' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Box' })).toBeInTheDocument();
    expect(screen.getByText(/STEP export is not reported as available/)).toBeInTheDocument();
  });
});
