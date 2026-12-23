import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getArtifact } from '../../api/design';
import type { DesignResult, JournalEvent } from '../../api/types';
import { downloadBytes, downloadText } from '../../lib/download';
import { sha256Hex } from '../../lib/sha256';
import { BuildsScreen } from './BuildsScreen';

vi.mock('../../api/design', () => ({ getArtifact: vi.fn() }));
vi.mock('../../lib/download', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/download')>();
  return { ...actual, downloadBytes: vi.fn(), downloadText: vi.fn() };
});

const DESIGN_A = 'a'.repeat(64);
const DESIGN_B = 'b'.repeat(64);
const DESIGN_C = 'c'.repeat(64);
const NOW = Date.now();

function journalEvent(
  sequence: number,
  eventType: string,
  designId: string,
  payload: Record<string, unknown> = {},
  offsetMs = 0,
): JournalEvent {
  return {
    sequence,
    event_type: eventType,
    aggregate_id: designId,
    payload: { design_id: designId, ...payload },
    digest: 'd'.repeat(64),
    occurred_at: new Date(NOW - offsetMs).toISOString(),
    previous_event_digest: 'e'.repeat(64),
    event_digest: 'f'.repeat(64),
  };
}

function makeDesign(
  designId: string,
  label: string,
  overrides: Partial<DesignResult> = {},
): DesignResult {
  return {
    design_id: designId,
    label,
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
      {
        id: 'solids',
        label: 'Solids',
        expected: 1,
        measured: 1,
        tolerance: 0,
        unit: '',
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
      script_sha256: '1'.repeat(64),
      step_sha256: '2'.repeat(64),
      native_sha256: null,
      native_kind: null,
    },
    journal_head: '3'.repeat(64),
    material: null,
    tolerances: [],
    declared_envelope: null,
    cached: false,
    warnings: [],
    component_count: 1,
    fused: false,
    ...overrides,
  };
}

const defaultProps = {
  events: [] as readonly JournalEvent[],
  designs: {} as Record<string, DesignResult>,
  linkedDesignIds: [] as readonly string[],
  loading: false,
  error: null,
  pollError: null,
  designAvailable: true,
  onOpenPanel: () => undefined,
  onOpenConversation: () => undefined,
  onOpenLogs: () => undefined,
  onRefresh: () => undefined,
  onExportCsv: () => undefined,
};

beforeEach(() => {
  vi.mocked(getArtifact).mockReset();
  vi.mocked(getArtifact).mockImplementation(async (_designId, kind) => {
    const bytes = new Uint8Array(kind === 'script' ? 12 : kind === 'step' ? 345 : 1);
    return {
    bytes,
    filename: `artifact.${kind}`,
    digest: sha256Hex(bytes),
    designId: DESIGN_A,
    artifactKind: kind,
    handoff: null,
    contentType: 'application/octet-stream',
    };
  });
  vi.mocked(downloadText).mockClear();
  vi.mocked(downloadBytes).mockClear();
});

describe('BuildsScreen', () => {
  it('renders header counts, KPIs, source labels and journal rows', () => {
    const events = [
      journalEvent(1, 'provider.build.requested', DESIGN_A, { provider: 'freecad', provider_version: '1.1.4' }, 10_000),
      journalEvent(2, 'design.checked', DESIGN_A, { verified: true, checks: [{ status: 'passed' }, { status: 'passed' }] }, 8_000),
      journalEvent(3, 'provider.build.requested', DESIGN_B, { provider: 'freecad', provider_version: '1.1.4' }, 6_000),
      journalEvent(4, 'design.checked', DESIGN_B, { verified: false, checks: [{ status: 'failed' }, { status: 'not_reported' }] }, 2_000),
      journalEvent(5, 'provider.build.requested', DESIGN_C, { provider: 'opencascade' }, 1_000),
    ];
    render(
      <BuildsScreen
        {...defaultProps}
        events={events}
        designs={{
          [DESIGN_A]: makeDesign(DESIGN_A, 'L-bracket 03'),
          [DESIGN_B]: makeDesign(DESIGN_B, 'Stepped shaft', {
            verified: false,
            checks: [
              {
                id: 'volume',
                label: 'Volume',
                expected: [83000, 85000],
                measured: 84120,
                tolerance: 10,
                unit: 'mm3',
                passed: false,
                status: 'failed',
              },
              {
                id: 'solids',
                label: 'Solids',
                expected: 1,
                measured: null,
                tolerance: 0,
                unit: '',
                passed: false,
                status: 'not_reported',
              },
            ],
          }),
        }}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Builds' })).toBeInTheDocument();
    expect(screen.getByText(/3 builds/)).toBeInTheDocument();
    expect(screen.getByText('Parts built')).toBeInTheDocument();
    expect(screen.getByText('Analysis engine')).toBeInTheDocument();
    expect(screen.getByText('Connectors & Fab')).toBeInTheDocument();
    expect(screen.getByText('L-bracket 03')).toBeInTheDocument();
    expect(screen.getByText('Stepped shaft')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Analyze L-bracket 03' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect or export L-bracket 03' })).toBeInTheDocument();
    expect(screen.getAllByText('2/2').length).toBeGreaterThan(0);
    expect(screen.getByText('1 failed of 2')).toBeInTheDocument();
    expect(screen.getAllByText('freecad 1.1.4').length).toBe(2);
  });

  it('triggers Analyze, Plug-in/Fab, and 3D actions directly on a built part and in the workbench drawer', async () => {
    const events = [
      journalEvent(1, 'provider.build.requested', DESIGN_A, { provider: 'freecad', provider_version: '1.1.4' }, 2_000),
      journalEvent(2, 'design.checked', DESIGN_A, { verified: true, checks: [{ status: 'passed' }] }, 0),
    ];
    const onAnalyzeDesign = vi.fn();
    const onOpenDrawing = vi.fn();
    const onExportDesign = vi.fn();
    const onOpenPanel = vi.fn();
    render(
      <BuildsScreen
        {...defaultProps}
        events={events}
        designs={{ [DESIGN_A]: makeDesign(DESIGN_A, 'Bearing bracket') }}
        analysisSolvers={[
          {
            id: 'calculix',
            name: 'CalculiX',
            available: true,
            version: '2.22',
            capabilities: ['static_structural', 'von_mises'],
          },
        ]}
        integrations={[
          {
            id: 'ansys_mechanical',
            name: 'ANSYS Mechanical',
            category: 'analysis',
            platforms: ['windows', 'linux'],
            status: 'native_api_unavailable',
            capabilities: ['step'],
            notes: 'Import STEP through SpaceClaim or ANSYS Workbench.',
          },
          {
            id: 'solidworks',
            name: 'SOLIDWORKS',
            category: 'cad',
            platforms: ['windows'],
            status: 'native_api_unavailable',
            capabilities: ['step'],
            notes: 'Hand off STEP into SOLIDWORKS.',
          },
        ]}
        onAnalyzeDesign={onAnalyzeDesign}
        onOpenDrawing={onOpenDrawing}
        onExportDesign={onExportDesign}
        onOpenPanel={onOpenPanel}
      />,
    );
    const user = userEvent.setup();
    expect(screen.getByText('FEA ready')).toBeInTheDocument();
    expect(screen.getByText('2 tools')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Analyze Bearing bracket' }));
    expect(onAnalyzeDesign).toHaveBeenCalledWith(DESIGN_A);

    await user.click(screen.getByRole('button', { name: 'Connect or export Bearing bracket' }));
    const drawer = screen.getByRole('region', { name: 'Build details for Bearing bracket' });
    expect(within(drawer).getByText('Engineering plug-ins')).toBeInTheDocument();
    expect(within(drawer).getByText('CalculiX ready')).toBeInTheDocument();
    expect(
      within(drawer).getByRole('button', { name: /Export STEP for ANSYS Mechanical/ }),
    ).toBeInTheDocument();

    await user.click(within(drawer).getByRole('button', { name: /CNC \(\.STEP\)/ }));
    expect(onExportDesign).toHaveBeenCalledWith(DESIGN_A, 'step');

    await user.click(within(drawer).getByRole('button', { name: '2D Drawing' }));
    expect(onOpenDrawing).toHaveBeenCalledWith(DESIGN_A);
  });

  it('shows all eight derived statuses, with an em dash and evidence for unknown', () => {
    const DESIGN_D = 'd'.repeat(64);
    const DESIGN_E = 'e'.repeat(64);
    const DESIGN_F = 'f'.repeat(64);
    const DESIGN_G = '1'.repeat(64);
    const DESIGN_H = '2'.repeat(64);
    const events = [
      journalEvent(1, 'provider.build.requested', DESIGN_A),
      journalEvent(2, 'provider.build.requested', DESIGN_B),
      journalEvent(3, 'design.checked', DESIGN_B, { verified: true, checks: [{ status: 'passed' }] }),
      journalEvent(4, 'provider.build.requested', DESIGN_C),
      journalEvent(5, 'design.checked', DESIGN_C, { verified: false, checks: [{ status: 'failed' }] }),
      journalEvent(6, 'provider.build.requested', DESIGN_D),
      journalEvent(7, 'design.checked', DESIGN_D, { verified: false, checks: [{ status: 'not_reported' }] }),
      journalEvent(8, 'provider.build.requested', DESIGN_E),
      journalEvent(9, 'design.rejected', DESIGN_E, { reason: 'bad profile' }),
      journalEvent(10, 'provider.build.requested', DESIGN_F),
      journalEvent(11, 'provider.build.failed', DESIGN_F, { code: 'provider_unavailable', reason: 'down' }),
      journalEvent(12, 'provider.build.requested', DESIGN_G),
      journalEvent(13, 'design.cancelled', DESIGN_G, { reason: 'client disconnected' }),
      journalEvent(14, 'artifact.stored', DESIGN_H, { kind: 'step', size_bytes: 10 }),
    ];
    render(<BuildsScreen {...defaultProps} events={events} />);
    for (const word of ['Building', 'Verified', 'Checks failed', 'Unverified', 'Rejected', 'Build failed', 'Cancelled']) {
      expect(screen.getAllByText(word).length).toBeGreaterThan(0);
    }
    expect(screen.getByTitle(/do not settle a status/)).toBeInTheDocument();
  });

  it('filters by search and status, and resets', async () => {
    const events = [
      journalEvent(1, 'provider.build.requested', DESIGN_A, { provider: 'freecad' }),
      journalEvent(2, 'design.checked', DESIGN_A, { verified: true, checks: [{ status: 'passed' }] }),
      journalEvent(3, 'provider.build.requested', DESIGN_B, { provider: 'opencascade' }),
      journalEvent(4, 'design.checked', DESIGN_B, { verified: false, checks: [{ status: 'failed' }] }),
    ];
    render(
      <BuildsScreen
        {...defaultProps}
        events={events}
        designs={{
          [DESIGN_A]: makeDesign(DESIGN_A, 'L-bracket 03'),
          [DESIGN_B]: makeDesign(DESIGN_B, 'Stepped shaft', {
            provider: 'opencascade',
            provider_version: '7.9.3',
          }),
        }}
      />,
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Search builds'), 'shaft');
    expect(screen.queryByText('L-bracket 03')).toBeNull();
    expect(screen.getByText('Stepped shaft')).toBeInTheDocument();
    expect(screen.getByText('1 of 2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reset filters' }));

    await user.click(screen.getByRole('button', { name: 'Status filter' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Verified' }));
    await user.keyboard('{Escape}');
    expect(screen.getByText('L-bracket 03')).toBeInTheDocument();
    expect(screen.queryByText('Stepped shaft')).toBeNull();
    expect(screen.getByText('Status: Verified')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reset filters' }));
    await user.click(screen.getByRole('button', { name: 'Provider filter' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'opencascade' }));
    await user.keyboard('{Escape}');
    expect(screen.getByText('Stepped shaft')).toBeInTheDocument();
    expect(screen.queryByText('L-bracket 03')).toBeNull();
    expect(screen.getByText('Provider: opencascade')).toBeInTheDocument();
  });

  it('opens the detail drawer by click and by keyboard, loads real artifact sizes and downloads', async () => {
    const events = [
      journalEvent(1, 'provider.build.requested', DESIGN_A, { provider: 'freecad', provider_version: '1.1.4' }, 2_000),
      journalEvent(2, 'artifact.stored', DESIGN_A, { kind: 'script', size_bytes: 12, sha256: '1'.repeat(64) }, 1_500),
      journalEvent(3, 'artifact.stored', DESIGN_A, { kind: 'step', size_bytes: 345, sha256: '2'.repeat(64) }, 1_000),
      journalEvent(4, 'design.checked', DESIGN_A, { verified: true, checks: [{ status: 'passed' }, { status: 'passed' }] }, 0),
    ];
    const onOpenPanel = vi.fn();
    const onOpenConversation = vi.fn();
    const { rerender } = render(
      <BuildsScreen
        {...defaultProps}
        events={events}
        designs={{
          [DESIGN_A]: makeDesign(DESIGN_A, 'L-bracket 03', {
            artifacts: {
              script_sha256: sha256Hex(new Uint8Array(12)),
              step_sha256: sha256Hex(new Uint8Array(345)),
              native_sha256: null,
              native_kind: null,
            },
          }),
        }}
        onOpenPanel={onOpenPanel}
        onOpenConversation={onOpenConversation}
      />,
    );
    const user = userEvent.setup();
    const row = screen.getByLabelText('Open details for L-bracket 03');
    await user.click(row);
    const drawer = screen.getByRole('region', { name: 'Build details for L-bracket 03' });
    expect(within(drawer).getByText('L-bracket 03')).toBeInTheDocument();
    expect(within(drawer).getByText('2/2')).toBeInTheDocument();
    expect(within(drawer).getByText('freecad')).toBeInTheDocument();
    expect(within(drawer).getByText('1.1.4')).toBeInTheDocument();
    expect(within(drawer).getByText('2.0 s total')).toBeInTheDocument();
    expect(await within(drawer).findByText('12 bytes')).toBeInTheDocument();
    expect(await within(drawer).findByText('345 bytes')).toBeInTheDocument();
    const downloads = within(drawer).getAllByRole('button', { name: 'Download' });
    await user.click(downloads[0]!);
    expect(getArtifact).toHaveBeenCalledWith(DESIGN_A, 'script');
    expect(downloadBytes).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      'artifact.script',
      'application/octet-stream',
    );

    const conversation = within(drawer).getByRole('button', { name: 'Open in conversation' });
    expect(conversation).toBeDisabled();
    expect(conversation).toHaveAttribute(
      'title',
      'This build is not linked to a local conversation',
    );
    await user.click(within(drawer).getByRole('button', { name: 'Open panel' }));
    expect(onOpenPanel).toHaveBeenCalledWith(DESIGN_A);

    rerender(
      <BuildsScreen
        {...defaultProps}
        events={events}
        designs={{ [DESIGN_A]: makeDesign(DESIGN_A, 'L-bracket 03') }}
        linkedDesignIds={[DESIGN_A]}
        onOpenPanel={onOpenPanel}
        onOpenConversation={onOpenConversation}
      />,
    );
    const linkedDrawer = screen.getByRole('region', { name: 'Build details for L-bracket 03' });
    await user.click(within(linkedDrawer).getByRole('button', { name: 'Open in conversation' }));
    expect(onOpenConversation).toHaveBeenCalledWith(DESIGN_A);

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: /Build details/ })).toBeNull();

    row.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('region', { name: 'Build details for L-bracket 03' })).toBeInTheDocument();
  });

  it('freezes the view without stopping the shared poller and refreshes the snapshot on Sync', async () => {
    const onRefresh = vi.fn();
    const { rerender } = render(
      <BuildsScreen
        {...defaultProps}
        events={[
          journalEvent(1, 'provider.build.requested', DESIGN_A, { provider: 'freecad' }),
          journalEvent(2, 'design.checked', DESIGN_A, { verified: true, checks: [{ status: 'passed' }] }),
        ]}
        designs={{ [DESIGN_A]: makeDesign(DESIGN_A, 'L-bracket 03') }}
        onRefresh={onRefresh}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('switch', { name: 'Live updates' }));
    expect(screen.getByText(/Shared journal polling continues/)).toBeInTheDocument();

    const secondEvents = [
      journalEvent(1, 'provider.build.requested', DESIGN_A, { provider: 'freecad' }),
      journalEvent(2, 'design.checked', DESIGN_A, { verified: true, checks: [{ status: 'passed' }] }),
      journalEvent(3, 'provider.build.requested', DESIGN_B, { provider: 'freecad' }),
    ];
    rerender(
      <BuildsScreen
        {...defaultProps}
        events={secondEvents}
        designs={{
          [DESIGN_A]: makeDesign(DESIGN_A, 'L-bracket 03'),
          [DESIGN_B]: makeDesign(DESIGN_B, 'Stepped shaft'),
        }}
        onRefresh={onRefresh}
      />,
    );
    expect(screen.queryByText('Stepped shaft')).toBeNull();
    expect(screen.getByText('1 of 1')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Sync' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const thirdEvents = [
      ...secondEvents,
      journalEvent(4, 'provider.build.requested', DESIGN_C, { provider: 'freecad' }),
    ];
    rerender(
      <BuildsScreen
        {...defaultProps}
        events={thirdEvents}
        designs={{
          [DESIGN_A]: makeDesign(DESIGN_A, 'L-bracket 03'),
          [DESIGN_B]: makeDesign(DESIGN_B, 'Stepped shaft'),
          [DESIGN_C]: makeDesign(DESIGN_C, 'Housing envelope'),
        }}
        onRefresh={onRefresh}
      />,
    );
    expect(screen.getByText('Stepped shaft')).toBeInTheDocument();
    expect(screen.getByText('Housing envelope')).toBeInTheDocument();
  });

  it('exports every row through the frozen callback or the filtered rows locally', async () => {
    const onExportCsv = vi.fn();
    const events = [
      journalEvent(1, 'provider.build.requested', DESIGN_A, { provider: 'freecad' }),
      journalEvent(2, 'design.checked', DESIGN_A, { verified: true, checks: [{ status: 'passed' }] }),
      journalEvent(3, 'provider.build.requested', DESIGN_B, { provider: 'freecad' }),
    ];
    render(
      <BuildsScreen
        {...defaultProps}
        events={events}
        designs={{
          [DESIGN_A]: makeDesign(DESIGN_A, 'L-bracket 03'),
          [DESIGN_B]: makeDesign(DESIGN_B, 'Stepped shaft'),
        }}
        onExportCsv={onExportCsv}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(onExportCsv).toHaveBeenCalledTimes(1);
    expect(downloadText).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText('Search builds'), 'bracket');
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(downloadText).toHaveBeenCalledTimes(1);
    const [content, filename] = vi.mocked(downloadText).mock.calls[0]!;
    expect(filename).toBe('dawn-cad-studio-builds.csv');
    expect(content).toContain('L-bracket 03');
    expect(content).not.toContain('Stepped shaft');
  });

  it('renders loading, empty, error and poll-failure states honestly', async () => {
    const { rerender } = render(<BuildsScreen {...defaultProps} loading />);
    expect(screen.getByRole('status', { name: 'Loading builds' })).toBeInTheDocument();
    expect(screen.queryByText('No builds yet')).toBeNull();

    rerender(<BuildsScreen {...defaultProps} />);
    expect(screen.getByText('No builds yet')).toBeInTheDocument();

    const onRefresh = vi.fn();
    const onOpenLogs = vi.fn();
    rerender(
      <BuildsScreen
        {...defaultProps}
        error="journal offline"
        designAvailable={null}
        onRefresh={onRefresh}
        onOpenLogs={onOpenLogs}
      />,
    );
    expect(screen.getByText('The journal could not be read: journal offline')).toBeInTheDocument();
    expect(
      screen.getByText('This backend does not report design availability; builds may not appear.'),
    ).toBeInTheDocument();

    rerender(
      <BuildsScreen
        {...defaultProps}
        pollError="poll failed"
        onRefresh={onRefresh}
        onOpenLogs={onOpenLogs}
      />,
    );
    expect(screen.getByText(/Live updates paused: poll failed/)).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Open logs' }));
    expect(onOpenLogs).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(onRefresh).not.toHaveBeenCalled();
  });
});
