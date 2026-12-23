import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { assertAnalysisRunRequest } from '../../api/analysis';
import type { AnalysisRunResult, AnalysisSolverRecord } from '../../api/analysis';
import { useAnalysisOverlay } from '../../state/analysisOverlay';
import { newConversationRecord, useConversations } from '../../state/conversations';
import { usePreferences } from '../../state/preferences';
import { useRouting } from '../../state/routing';
import { useToasts } from '../shared/Toast';
import { AnalysisTab } from './AnalysisTab';
import { DESIGN_ID, makeDesign } from './result-fixtures';

const api = vi.hoisted(() => ({
  listAnalysisSolvers: vi.fn(),
  runAnalysis: vi.fn(),
  getManufacturingScreen: vi.fn(),
  sendChat: vi.fn(),
}));

vi.mock('../../api/analysis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/analysis')>();
  return {
    ...actual,
    listAnalysisSolvers: api.listAnalysisSolvers,
    runAnalysis: api.runAnalysis,
  };
});

vi.mock('../../api/design', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/design')>();
  return {
    ...actual,
    getManufacturingScreen: api.getManufacturingScreen,
  };
});

vi.mock('../../api/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/chat')>();
  return {
    ...actual,
    sendChat: api.sendChat,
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
  useAnalysisOverlay.setState({ activeRun: null, overlayByDesign: {}, history: [] });
  api.listAnalysisSolvers.mockReset();
  api.runAnalysis.mockReset();
  api.getManufacturingScreen.mockReset();
  api.sendChat.mockReset();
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

  it('supports Modal, Buckling, Thermal, and Fatigue modes and isolates results per mode', async () => {
    api.listAnalysisSolvers.mockResolvedValue([
      {
        ...READY_SOLVER,
        capabilities: ['static_structural', 'modal', 'buckling', 'thermal', 'fatigue'],
      },
    ]);
    api.runAnalysis
      .mockResolvedValueOnce(
        makeResult({
          analysis_type: 'modal',
          max_von_mises_mpa: null,
          max_displacement_mm: null,
          safety_factor: null,
          natural_frequency_hz: 412.6,
          modes: [
            { mode: 1, frequency_hz: 412.6 },
            { mode: 2, frequency_hz: 918.2 },
          ],
          summary: 'CalculiX modal analysis extracted 2 natural modes; Mode 1 = 412.6 Hz.',
        }),
      )
      .mockResolvedValueOnce(
        makeResult({
          analysis_type: 'thermal',
          max_von_mises_mpa: null,
          max_displacement_mm: null,
          safety_factor: null,
          min_temp_c: 25.0,
          max_temp_c: 68.4,
          delta_t_c: 43.4,
          max_temp_limit_c: 150.0,
          summary: 'CalculiX steady-state thermal solve reached 68.4 °C peak (ΔT 43.4 °C).',
        }),
      )
      .mockResolvedValueOnce(
        makeResult({
          analysis_type: 'fatigue',
          estimated_cycles: 10_000_000,
          infinite_life: true,
          fatigue_safety_factor: 2.35,
          endurance_limit_mpa: 96.5,
          summary: 'Goodman fatigue screening indicates infinite life.',
        }),
      );

    render(<AnalysisTab design={makeDesign()} />);
    await screen.findByText('CalculiX + Gmsh ready');

    // Switch to Modal
    await userEvent.click(screen.getByRole('tab', { name: 'Modal' }));
    await userEvent.click(screen.getByRole('button', { name: 'Run Modal' }));
    expect(api.runAnalysis).toHaveBeenLastCalledWith(
      expect.objectContaining({
        analysis_type: 'modal',
        num_modes: 6,
      }),
      expect.any(AbortSignal),
    );
    const modalRegion = await screen.findByRole('region', { name: 'Analysis result' });
    expect(within(modalRegion).getByText('412.60 Hz')).toBeInTheDocument();
    expect(within(modalRegion).getByText('918.2 Hz')).toBeInTheDocument();

    // Switch to Thermal — Modal result should not leak into Thermal view
    await userEvent.click(screen.getByRole('tab', { name: 'Thermal' }));
    expect(screen.queryByRole('region', { name: 'Analysis result' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Run Thermal' }));
    expect(api.runAnalysis).toHaveBeenLastCalledWith(
      expect.objectContaining({
        analysis_type: 'thermal',
        ambient_temp_c: 25,
        heat_load_w: 15,
      }),
      expect.any(AbortSignal),
    );
    const thermalRegion = await screen.findByRole('region', { name: 'Analysis result' });
    expect(within(thermalRegion).getByText('68.4 °C')).toBeInTheDocument();
    expect(within(thermalRegion).getByText('43.4 °C')).toBeInTheDocument();

    // Switch to Fatigue
    await userEvent.click(screen.getByRole('tab', { name: 'Fatigue' }));
    await userEvent.click(screen.getByRole('button', { name: 'Run Fatigue' }));
    expect(api.runAnalysis).toHaveBeenLastCalledWith(
      expect.objectContaining({
        analysis_type: 'fatigue',
        stress_ratio_r: 0,
        target_cycles: 1_000_000,
      }),
      expect.any(AbortSignal),
    );
    const fatigueRegion = await screen.findByRole('region', { name: 'Analysis result' });
    expect(within(fatigueRegion).getByText('Infinite (> 10⁷)')).toBeInTheDocument();
    expect(within(fatigueRegion).getByText('2.35')).toBeInTheDocument();

    // Switching back to Modal restores its saved result
    await userEvent.click(screen.getByRole('tab', { name: 'Modal' }));
    expect(screen.getByText('412.60 Hz')).toBeInTheDocument();
  });

  it('renders backend stage traces, solver log, 3D heatmap trigger, and session before/after delta', async () => {
    api.listAnalysisSolvers.mockResolvedValue([READY_SOLVER]);
    const field = {
      field_name: 'Von Mises Stress',
      unit: 'MPa',
      min_value: 2.5,
      max_value: 140.0,
      peak_location_mm: [12.0, 4.0, 20.0] as [number, number, number],
      positions: [0, 0, 0, 10, 0, 0, 0, 10, 0],
      indices: [0, 1, 2],
      values: [2.5, 65.0, 140.0],
      displacements: [0, 0, 0, 0.01, 0, -0.05, 0, 0, -0.1],
    };
    api.runAnalysis
      .mockResolvedValueOnce(
        makeResult({
          max_von_mises_mpa: 140.0,
          safety_factor: 1.97,
          status: 'fail',
          passed: false,
          peak_location_mm: [12.0, 4.0, 20.0],
          stages: [
            { id: 'gmsh_mesh', label: 'Gmsh C3D10 mesh', status: 'done', elapsed_ms: 210, detail: '4,200 nodes' },
            { id: 'calculix_solve', label: 'CalculiX ccx solve', status: 'done', elapsed_ms: 680, detail: '*STATIC converged' },
          ],
          solver_log_excerpt: 'CalculiX Version 2.24\nJob finished',
          field,
        }),
      )
      .mockResolvedValueOnce(
        makeResult({
          max_von_mises_mpa: 70.0,
          safety_factor: 3.94,
          status: 'pass',
          passed: true,
          field: { ...field, max_value: 70.0 },
        }),
      );

    const onInspect3DHeatmap = vi.fn();
    render(<AnalysisTab design={makeDesign()} onInspect3DHeatmap={onInspect3DHeatmap} />);
    await screen.findByText('CalculiX + Gmsh ready');

    // Run 1
    await userEvent.click(screen.getByRole('button', { name: 'Run FEA' }));
    const region = await screen.findByRole('region', { name: 'Analysis result' });
    expect(within(region).getByText('What ran in the background')).toBeInTheDocument();
    expect(within(region).getByText('Gmsh C3D10 mesh')).toBeInTheDocument();
    expect(within(region).getByText('210 ms')).toBeInTheDocument();
    expect(within(region).getByText('Solver log (Gmsh + CalculiX)')).toBeInTheDocument();

    await userEvent.click(within(region).getByRole('button', { name: 'View 3D Heatmap' }));
    expect(onInspect3DHeatmap).toHaveBeenCalledTimes(1);
    expect(useAnalysisOverlay.getState().overlayByDesign[DESIGN_ID]?.visible).toBe(true);

    // Run 2 — verify Before vs After comparison delta appears (-50.0% stress)
    await userEvent.click(screen.getByRole('button', { name: 'Run FEA' }));
    const region2 = await screen.findByRole('region', { name: 'Analysis result' });
    expect(within(region2).getByText('-50.0% stress')).toBeInTheDocument();
  });

  it('runs the full 6-check Multi-Physics Suite and renders the scorecard', async () => {
    api.listAnalysisSolvers.mockResolvedValue([READY_SOLVER]);
    api.runAnalysis
      .mockResolvedValueOnce(makeResult({ analysis_type: 'static_structural', max_von_mises_mpa: 14.0, safety_factor: 19.7 }))
      .mockResolvedValueOnce(makeResult({ analysis_type: 'modal', natural_frequency_hz: 3802.4 }))
      .mockResolvedValueOnce(makeResult({ analysis_type: 'buckling', buckling_load_factor: 295.7, critical_load_n: 147850 }))
      .mockResolvedValueOnce(makeResult({ analysis_type: 'thermal', max_temp_c: 49.6, delta_t_c: 24.6 }))
      .mockResolvedValueOnce(makeResult({ analysis_type: 'fatigue', infinite_life: true, fatigue_safety_factor: 28.4 }));
    api.getManufacturingScreen.mockResolvedValue({
      design_id: DESIGN_ID,
      measured_by: 'OpenCascade',
      size_mm: [60, 45, 40],
      solid_count: 1,
      diameter_threshold_mm: 3,
      cylindrical_faces: 4,
      faces_below_threshold: 0,
      smallest_cylinder_diameter_mm: 8,
      elapsed_ms: 14,
      stages: [
        { id: 'brep_load', label: 'Load OCCT B-Rep solid', status: 'done', elapsed_ms: 5, detail: '1 solid' },
      ],
    });

    render(<AnalysisTab design={makeDesign()} />);
    await screen.findByText('CalculiX + Gmsh ready');

    await userEvent.click(screen.getByRole('button', { name: 'Run All 6' }));

    const suite = await screen.findByRole('region', { name: 'Multi-physics verification suite' });
    expect(await within(suite).findByText('6/6 passed')).toBeInTheDocument();
    expect(within(suite).getByText(/Mode 1 = 3802\.4 Hz/)).toBeInTheDocument();
    expect(within(suite).getByText(/BLF 295\.70×/)).toBeInTheDocument();
    expect(within(suite).getByText(/49\.6 °C/)).toBeInTheDocument();
    expect(within(suite).getByText(/Infinite/)).toBeInTheDocument();
    expect(within(suite).getByText(/DFM OK/)).toBeInTheDocument();
  });

  it('runs closed-loop Auto-Repair & Re-Verify on a failing analysis and selects the passing design', async () => {
    const repairedId = 'b'.repeat(64);
    const repairedDesign = makeDesign({ design_id: repairedId, label: 'Thickened L-bracket' });
    useRouting.setState({
      providerId: 'opencode_go',
      modelId: 'deepseek-v4.1-flash',
      consentProviderId: 'opencode_go',
      cadProviderId: 'opencascade',
    });
    api.listAnalysisSolvers.mockResolvedValue([READY_SOLVER]);
    api.runAnalysis
      .mockResolvedValueOnce(
        makeResult({
          status: 'fail',
          passed: false,
          max_von_mises_mpa: 310.0,
          safety_factor: 0.89,
          revision_prompt: 'Thicken bracket wall from 6 mm to 10 mm to reach SF >= 2.0.',
        }),
      )
      .mockResolvedValueOnce(
        makeResult({
          design_id: repairedId,
          status: 'pass',
          passed: true,
          max_von_mises_mpa: 94.2,
          safety_factor: 2.93,
        }),
      );
    api.sendChat.mockResolvedValue({
      text: 'Thickened the bracket wall to 10 mm.',
      design: repairedDesign,
      design_id: repairedId,
      design_requested: true,
    });

    const onSelectDesign = vi.fn();
    render(<AnalysisTab design={makeDesign()} onSelectDesign={onSelectDesign} />);
    await screen.findByText('CalculiX + Gmsh ready');

    await userEvent.click(screen.getByRole('button', { name: 'Run FEA' }));
    const region = await screen.findByRole('region', { name: 'Analysis result' });
    expect(within(region).getByText('FAIL')).toBeInTheDocument();

    await userEvent.click(within(region).getByRole('button', { name: 'Auto-Repair & Re-Verify' }));

    const summary = await screen.findByRole('region', { name: 'Auto-repair summary' });
    expect(within(summary).getByText('REPAIRED · 1R')).toBeInTheDocument();
    expect(within(summary).getByText(/310\.0 MPa.*94\.2 MPa/)).toBeInTheDocument();
    expect(onSelectDesign).toHaveBeenCalledWith(repairedId);
    expect(api.sendChat).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'opencode_go',
        base_design_id: DESIGN_ID,
      }),
      expect.any(Object),
    );
  });
});
