import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { assertAnalysisRunRequest } from '../../api/analysis';
import type { AnalysisRunResult, AnalysisSolverRecord } from '../../api/analysis';
import { newConversationRecord, useConversations } from '../../state/conversations';
import { usePreferences } from '../../state/preferences';
import { useRouting } from '../../state/routing';
import { useToasts } from '../shared/Toast';
import { AnalysisTab } from './AnalysisTab';
import { DESIGN_ID, makeDesign } from './result-fixtures';

const api = vi.hoisted(() => ({
  listAnalysisSolvers: vi.fn(),
  runAnalysis: vi.fn(),
}));

vi.mock('../../api/analysis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/analysis')>();
  return {
    ...actual,
    listAnalysisSolvers: api.listAnalysisSolvers,
    runAnalysis: api.runAnalysis,
  };
});

const READY_SOLVER: AnalysisSolverRecord = {
  id: 'calculix',
  name: 'CalculiX + Gmsh (local)',
  available: true,
  version: '2.21',
  reason: null,
  capabilities: ['static_structural'],
};

const UNAVAILABLE_REASON =
  'gmsh and ccx executables were not found on PATH; install gmsh and calculix-ccx or set DAWN_CAD_GMSH_BIN / DAWN_CAD_CCX_BIN';

const UNAVAILABLE_SOLVER: AnalysisSolverRecord = {
  id: 'calculix',
  name: 'CalculiX + Gmsh (local)',
  available: false,
  version: null,
  reason: UNAVAILABLE_REASON,
  capabilities: ['static_structural'],
};

function makeResult(overrides: Partial<AnalysisRunResult> = {}): AnalysisRunResult {
  return {
    solver: 'calculix',
    solver_version: '2.21',
    design_id: DESIGN_ID,
    material: '6061-T6',
    status: 'pass',
    passed: true,
    target_safety_factor: 2,
    max_von_mises_mpa: 92.5,
    max_displacement_mm: 0.142,
    safety_factor: 2.7,
    yield_strength_mpa: 276,
    node_count: 4200,
    element_count: 18900,
    elapsed_ms: 1234,
    summary: 'CalculiX static FEA passed.',
    warnings: [],
    revision_prompt: null,
    ...overrides,
  };
}

beforeEach(() => {
  usePreferences.setState({ localHistory: false });
  useConversations.setState({
    items: [],
    activeId: null,
    loaded: true,
    loading: false,
    storageError: null,
  });
  useRouting.getState().reset();
  useToasts.getState().clear();
  api.listAnalysisSolvers.mockReset();
  api.runAnalysis.mockReset();
});

describe('the Analysis tab', () => {
  it('shows the backend reason when the solver is unavailable and renders honest em dashes', async () => {
    api.listAnalysisSolvers.mockResolvedValue([UNAVAILABLE_SOLVER]);
    api.runAnalysis.mockResolvedValue(
      makeResult({
        status: 'solver_unavailable',
        passed: false,
        max_von_mises_mpa: null,
        max_displacement_mm: null,
        safety_factor: null,
        yield_strength_mpa: null,
        node_count: null,
        element_count: null,
        summary: `Solver unavailable: ${UNAVAILABLE_REASON}`,
        warnings: [UNAVAILABLE_REASON],
        revision_prompt: null,
      }),
    );

    render(<AnalysisTab design={makeDesign()} />);

    await screen.findByText('Solver unavailable');
    const readiness = screen.getByRole('status', { name: 'Analysis solver readiness' });
    expect(within(readiness).getByText('Solver unavailable')).toBeInTheDocument();
    expect(within(readiness).getByText(UNAVAILABLE_REASON)).toBeInTheDocument();
    expect(screen.queryByText('CalculiX + Gmsh ready')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Run FEA' }));

    expect(api.runAnalysis).toHaveBeenCalledTimes(1);
    expect(api.runAnalysis.mock.calls[0]?.[0]).toMatchObject({
      design_id: DESIGN_ID,
      material: '6061-T6',
      fixed_face: 'min_z',
      load_face: 'max_z',
      load_n: 200,
      load_direction: [0, 0, -1],
      target_safety_factor: 2,
    });

    const region = await screen.findByRole('region', { name: 'Analysis result' });
    expect(within(region).getByText('SOLVER UNAVAILABLE')).toBeInTheDocument();
    expect(within(region).getByText(`Solver unavailable: ${UNAVAILABLE_REASON}`)).toBeInTheDocument();
    expect(within(region).getByText(UNAVAILABLE_REASON)).toBeInTheDocument();
    expect(within(region).getAllByText('—').length).toBeGreaterThanOrEqual(4);
  });

  it('renders passing FEA KPIs from the validated result', async () => {
    api.listAnalysisSolvers.mockResolvedValue([READY_SOLVER]);
    api.runAnalysis.mockResolvedValue(makeResult());

    render(<AnalysisTab design={makeDesign({ material: 'Al 6061-T6' })} />);

    await screen.findByText('CalculiX + Gmsh ready');
    const readiness = screen.getByRole('status', { name: 'Analysis solver readiness' });
    expect(within(readiness).getByText('version 2.21')).toBeInTheDocument();
    expect((screen.getByLabelText('Material') as HTMLSelectElement).value).toBe('6061-T6');

    await userEvent.click(screen.getByRole('button', { name: 'Run FEA' }));

    const region = await screen.findByRole('region', { name: 'Analysis result' });
    expect(within(region).getByText('PASS')).toBeInTheDocument();
    expect(within(region).getByText('92.50 MPa')).toBeInTheDocument();
    expect(within(region).getByText('0.14 mm')).toBeInTheDocument();
    expect(within(region).getByText('2.70')).toBeInTheDocument();
    expect(within(region).getByText('vs target 2.00')).toBeInTheDocument();
    expect(within(region).getByText('4,200 / 18,900')).toBeInTheDocument();
    expect(within(region).getByText('CalculiX static FEA passed.')).toBeInTheDocument();
    expect(within(region).getByText('No warnings reported.')).toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Propose CAD Fix in Chat' })).toBeNull();
    expect(within(region).getByRole('button', { name: 'Use FEA Data in Chat' })).toBeInTheDocument();
  });

  it('auto-attaches passing FEA context and seeds the optimize draft from Use FEA Data in Chat', async () => {
    const conversation = { ...newConversationRecord(), id: 'conv-pass', title: 'Bracket' };
    useConversations.setState({
      items: [conversation],
      activeId: 'conv-pass',
      loaded: true,
      loading: false,
      storageError: null,
    });
    api.listAnalysisSolvers.mockResolvedValue([READY_SOLVER]);
    api.runAnalysis.mockResolvedValue(makeResult());
    const onSendRevisionPrompt = vi.fn();

    render(
      <AnalysisTab design={makeDesign()} onSendRevisionPrompt={onSendRevisionPrompt} />,
    );

    await screen.findByText('CalculiX + Gmsh ready');
    await userEvent.click(screen.getByRole('button', { name: 'Run FEA' }));

    const region = await screen.findByRole('region', { name: 'Analysis result' });
    expect(within(region).getByText('PASS')).toBeInTheDocument();
    expect(useRouting.getState().analysisContexts['conv-pass']).toMatchObject({
      design_id: DESIGN_ID,
      solver: 'calculix',
      material: '6061-T6',
      fixed_face: 'min_z',
      load_face: 'max_z',
      load_n: 200,
      load_direction: [0, 0, -1],
      target_safety_factor: 2,
      status: 'pass',
      max_von_mises_mpa: 92.5,
      max_displacement_mm: 0.142,
      safety_factor: 2.7,
      yield_strength_mpa: 276,
      node_count: 4200,
      element_count: 18900,
    });

    await userEvent.click(
      within(region).getByRole('button', { name: 'Use FEA Data in Chat' }),
    );

    expect(useRouting.getState().baseDesignId).toBe(DESIGN_ID);
    const updated = useConversations.getState().items.find((item) => item.id === 'conv-pass');
    expect(updated?.draft).toContain('CalculiX FEA passed');
    expect(updated?.draft).toContain('92.5');
    expect(updated?.draft).toContain('0.142');
    expect(updated?.draft).toContain('2.70');
    expect(updated?.draft).toContain('200 N');
    expect(updated?.draft).toContain('max_z');
    expect(onSendRevisionPrompt).toHaveBeenCalledTimes(1);
    expect(useToasts.getState().toasts.length).toBeGreaterThan(0);
  });

  it('offers Propose CAD Fix in Chat and seeds routing plus the active draft for review', async () => {
    const conversation = { ...newConversationRecord(), id: 'conv-1', title: 'L-bracket' };
    useConversations.setState({
      items: [conversation],
      activeId: 'conv-1',
      loaded: true,
      loading: false,
      storageError: null,
    });
    const revision =
      'CalculiX static FEA reported peak Von Mises stress 310.0 MPa (SF = 0.89, below target 2.00) under 200 N on min_z. Thicken the primary load-bearing wall or add a gusset rib to reach SF >= 2.00.';
    api.listAnalysisSolvers.mockResolvedValue([READY_SOLVER]);
    api.runAnalysis.mockResolvedValue(
      makeResult({
        status: 'fail',
        passed: false,
        max_von_mises_mpa: 310,
        max_displacement_mm: 0.42,
        safety_factor: 0.89,
        summary: 'CalculiX static FEA failed the target safety factor.',
        warnings: ['Peak stress exceeds the target safety factor.'],
        revision_prompt: revision,
      }),
    );
    const onSendRevisionPrompt = vi.fn();

    render(
      <AnalysisTab design={makeDesign()} onSendRevisionPrompt={onSendRevisionPrompt} />,
    );

    await screen.findByText('CalculiX + Gmsh ready');
    await userEvent.click(screen.getByRole('button', { name: 'Run FEA' }));

    const region = await screen.findByRole('region', { name: 'Analysis result' });
    expect(within(region).getByText('FAIL')).toBeInTheDocument();
    expect(
      within(region).getByText('Peak stress exceeds the target safety factor.'),
    ).toBeInTheDocument();
    expect(useRouting.getState().analysisContexts['conv-1']).toMatchObject({
      design_id: DESIGN_ID,
      solver: 'calculix',
      material: '6061-T6',
      fixed_face: 'min_z',
      load_face: 'max_z',
      load_n: 200,
      load_direction: [0, 0, -1],
      target_safety_factor: 2,
      status: 'fail',
      max_von_mises_mpa: 310,
      max_displacement_mm: 0.42,
      safety_factor: 0.89,
      yield_strength_mpa: 276,
      node_count: 4200,
      element_count: 18900,
      warnings: ['Peak stress exceeds the target safety factor.'],
    });

    await userEvent.click(
      within(region).getByRole('button', { name: 'Propose CAD Fix in Chat' }),
    );

    expect(useRouting.getState().baseDesignId).toBe(DESIGN_ID);
    const updated = useConversations.getState().items.find((item) => item.id === 'conv-1');
    expect(updated?.draft).toBe(revision);
    expect(onSendRevisionPrompt).toHaveBeenCalledWith(revision);
    expect(useToasts.getState().toasts.some((toast) => toast.title === 'CAD fix draft ready')).toBe(
      true,
    );
  });

  it('disables Run with an inline hint and rejects fixed_face === load_face', async () => {
    api.listAnalysisSolvers.mockResolvedValue([READY_SOLVER]);

    render(<AnalysisTab design={makeDesign()} />);

    await screen.findByText('CalculiX + Gmsh ready');
    expect(screen.queryByText('Fixed face and load face must differ.')).toBeNull();

    await userEvent.selectOptions(screen.getByLabelText('Load face'), 'min_z');

    expect(screen.getByText('Fixed face and load face must differ.')).toBeInTheDocument();
    const run = screen.getByRole('button', { name: 'Run FEA' });
    expect(run).toBeDisabled();
    await userEvent.click(run);
    expect(api.runAnalysis).not.toHaveBeenCalled();

    expect(() =>
      assertAnalysisRunRequest({
        design_id: DESIGN_ID,
        material: '6061-T6',
        fixed_face: 'min_z',
        load_face: 'min_z',
        load_n: 200,
        load_direction: [0, 0, -1],
        target_safety_factor: 2,
      }),
    ).toThrow(/must differ/);
  });
});
