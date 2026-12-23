import {
  Activity,
  AlertTriangle,
  Box,
  CheckCircle2,
  Circle,
  Flame,
  Gauge,
  Layers,
  LoaderCircle,
  Play,
  Radio,
  Repeat,
  ShieldAlert,
  Sparkles,
  Square,
  Wrench,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';

import type { AnalysisFeedbackContext, DesignResult } from '../../api/types';
import { listAnalysisSolvers, runAnalysis } from '../../api/analysis';
import type {
  AnalysisRunRequest,
  AnalysisRunResult,
  AnalysisRunStatus,
  AnalysisSolverRecord,
  AnalysisType,
  BoundaryFace,
} from '../../api/analysis';
import { sendChat } from '../../api/chat';
import { getManufacturingScreen } from '../../api/design';
import type { ManufacturingScreen } from '../../api/design';
import { formatApiError } from '../../api/errors';
import { EM_DASH, formatCount, formatDuration, formatNumber } from '../../lib/format';
import { isLocalProviderId } from '../../lib/providerNames';
import { useAnalysisOverlay } from '../../state/analysisOverlay';
import { useConversations } from '../../state/conversations';
import { useDesigns } from '../../state/designs';
import { usePreferences } from '../../state/preferences';
import { useRouting } from '../../state/routing';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { Input } from '../shared/Input';
import { toastSuccess } from '../shared/Toast';
import { BoundaryDiagram } from './BoundaryDiagram';
import {
  LIVE_PIPELINE_BY_MODE,
  MAX_AUTO_REPAIR_ROUNDS,
  buildFailureRepairPrompt,
  headlineMetricForAnalysis,
  headlineMetricForDfm,
  isAnalysisBetter,
} from './analysisPipelines';
import type {
  AutoRepairStep,
  AutoRepairSummary,
  SuiteCheckRow,
} from './analysisPipelines';

type TabMode = AnalysisType | 'dfm_mass';

const ANALYSIS_MODES: readonly {
  id: TabMode;
  label: string;
  runLabel: string;
  description: string;
  icon: typeof Activity;
}[] = [
  {
    id: 'static_structural',
    label: 'Structural',
    runLabel: 'Run FEA',
    description: 'Static Von Mises stress, deflection, and safety factor (*STATIC).',
    icon: Activity,
  },
  {
    id: 'modal',
    label: 'Modal',
    runLabel: 'Run Modal',
    description: 'Natural vibration frequencies and resonance avoidance (*FREQUENCY).',
    icon: Radio,
  },
  {
    id: 'buckling',
    label: 'Buckling',
    runLabel: 'Run Buckling',
    description: 'Linear eigenvalue buckling load factor and collapse force (*BUCKLE).',
    icon: Layers,
  },
  {
    id: 'thermal',
    label: 'Thermal',
    runLabel: 'Run Thermal',
    description: 'Steady-state 3D heat conduction, peak °C, and ΔT (*HEAT TRANSFER).',
    icon: Flame,
  },
  {
    id: 'fatigue',
    label: 'Fatigue',
    runLabel: 'Run Fatigue',
    description: 'Goodman / Basquin S-N cyclic endurance life from real CalculiX stress.',
    icon: Repeat,
  },
  {
    id: 'dfm_mass',
    label: 'DFM & Mass',
    runLabel: 'Run DFM Screen',
    description: 'Exact material mass, bounding envelope, and cylindrical feature screening.',
    icon: Gauge,
  },
];

const MATERIALS = [
  '6061-T6',
  '7075-T6',
  '4140',
  '1018',
  '304',
  '316L',
  'C93200',
  'Ti-6Al-4V',
  'PLA',
  'PETG',
  'ABS',
  'PA12',
  'POM',
] as const;

/** Nominal densities (g/cm³) matching backend/crates/dawn-cad-studio/src/calc.rs. */
const MATERIAL_DENSITY_G_CM3: Record<string, number> = {
  '6061-T6': 2.7,
  '7075-T6': 2.81,
  '1018': 7.87,
  '4140': 7.85,
  '304': 8.0,
  '316L': 8.0,
  C93200: 8.83,
  'Ti-6Al-4V': 4.43,
  PLA: 1.24,
  PETG: 1.27,
  ABS: 1.04,
  PA12: 1.01,
  POM: 1.41,
};

const FACE_OPTIONS: readonly { value: BoundaryFace; label: string }[] = [
  { value: 'min_z', label: 'Bottom (-Z)' },
  { value: 'max_z', label: 'Top (+Z)' },
  { value: 'min_x', label: 'Left (-X)' },
  { value: 'max_x', label: 'Right (+X)' },
  { value: 'min_y', label: 'Front (-Y)' },
  { value: 'max_y', label: 'Back (+Y)' },
];

type DirectionValue = '-Z' | '+Z' | '-Y' | '+Y' | '-X' | '+X';

const DIRECTIONS: readonly {
  value: DirectionValue;
  label: string;
  vector: [number, number, number];
}[] = [
  { value: '-Z', label: '-Z Down', vector: [0, 0, -1] },
  { value: '+Z', label: '+Z Up', vector: [0, 0, 1] },
  { value: '-Y', label: '-Y', vector: [0, -1, 0] },
  { value: '+Y', label: '+Y', vector: [0, 1, 0] },
  { value: '-X', label: '-X', vector: [-1, 0, 0] },
  { value: '+X', label: '+X', vector: [1, 0, 0] },
];

const STRESS_RATIOS: readonly { value: string; label: string }[] = [
  { value: '-1', label: 'R = -1.0 (Fully reversed)' },
  { value: '0', label: 'R = 0.0 (Pulsating 0 → Peak)' },
  { value: '0.5', label: 'R = 0.5 (Fluctuating tension)' },
];

const PHYSICS_SUITE_ORDER: readonly AnalysisType[] = [
  'static_structural',
  'modal',
  'buckling',
  'thermal',
  'fatigue',
];

const STATUS_LABEL: Record<AnalysisRunStatus, string> = {
  pass: 'PASS',
  fail: 'FAIL',
  solver_unavailable: 'SOLVER UNAVAILABLE',
  error: 'ERROR',
};

function statusTone(status: AnalysisRunStatus): 'success' | 'danger' | 'warning' {
  if (status === 'pass') return 'success';
  if (status === 'solver_unavailable') return 'warning';
  return 'danger';
}

function defaultMaterial(
  material: string | null | undefined,
  preferredDefault = '6061-T6',
): string {
  const fallback =
    MATERIALS.find((option) => option.toLowerCase() === preferredDefault.trim().toLowerCase()) ??
    '6061-T6';
  if (!material) return fallback;
  const normalized = material.trim().toLowerCase();
  const exact = MATERIALS.find((option) => option.toLowerCase() === normalized);
  if (exact) return exact;
  const ordered = [...MATERIALS].sort((left, right) => right.length - left.length);
  return ordered.find((option) => normalized.includes(option.toLowerCase())) ?? fallback;
}

function parsePositive(text: string, max: number): number | null {
  if (text.trim().length === 0) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0 || value > max) return null;
  return value;
}

function parseRange(text: string, min: number, max: number): number | null {
  if (text.trim().length === 0) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < min || value > max) return null;
  return value;
}

type SolvedAnalysisResult = AnalysisRunResult & {
  status: 'pass' | 'fail';
  max_von_mises_mpa: number;
  max_displacement_mm: number;
  safety_factor: number;
  yield_strength_mpa: number;
};

function isSolvedResult(result: AnalysisRunResult): result is SolvedAnalysisResult {
  return (
    (result.status === 'pass' || result.status === 'fail') &&
    result.max_von_mises_mpa !== null &&
    result.max_displacement_mm !== null &&
    result.safety_factor !== null &&
    result.yield_strength_mpa !== null
  );
}

interface AnalysisBoundaryInputs {
  fixedFace: BoundaryFace;
  loadFace: BoundaryFace;
  loadN: number;
  loadDirection: [number, number, number];
}

function toAnalysisFeedbackContext(
  result: AnalysisRunResult,
  inputs: AnalysisBoundaryInputs,
): AnalysisFeedbackContext | null {
  if (!isSolvedResult(result)) return null;
  if (!Number.isFinite(inputs.loadN) || inputs.loadN <= 0) return null;
  const warnings = result.warnings
    .map((entry) =>
      entry
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .trim()
        .slice(0, 256),
    )
    .filter((entry) => entry.length > 0)
    .slice(0, 8);
  return {
    design_id: result.design_id,
    solver: result.solver,
    material: result.material,
    fixed_face: inputs.fixedFace,
    load_face: inputs.loadFace,
    load_n: inputs.loadN,
    load_direction: [
      inputs.loadDirection[0],
      inputs.loadDirection[1],
      inputs.loadDirection[2],
    ],
    target_safety_factor: result.target_safety_factor,
    status: result.status,
    max_von_mises_mpa: result.max_von_mises_mpa,
    max_displacement_mm: result.max_displacement_mm,
    safety_factor: result.safety_factor,
    yield_strength_mpa: result.yield_strength_mpa,
    ...(result.node_count !== null ? { node_count: result.node_count } : {}),
    ...(result.element_count !== null ? { element_count: result.element_count } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

function passRevisionPrompt(
  result: AnalysisRunResult,
  loadN: number,
  loadFace: BoundaryFace,
): string | null {
  if (result.status !== 'pass') return null;
  const kind = result.analysis_type ?? 'static_structural';
  if (kind === 'modal' && result.natural_frequency_hz !== null && result.natural_frequency_hz !== undefined) {
    return `CalculiX modal analysis passed (Mode 1 = ${result.natural_frequency_hz.toFixed(1)} Hz on ${result.material}). Optimize mass while preserving stiffness and natural frequency.`;
  }
  if (kind === 'buckling' && result.buckling_load_factor !== null && result.buckling_load_factor !== undefined) {
    return `CalculiX buckling analysis passed (BLF = ${result.buckling_load_factor.toFixed(2)} under ${loadN} N on ${loadFace}). Optimize this design while maintaining BLF >= ${result.target_safety_factor.toFixed(1)}.`;
  }
  if (kind === 'thermal' && result.max_temp_c !== null && result.max_temp_c !== undefined) {
    return `CalculiX steady-state thermal analysis passed (peak ${result.max_temp_c.toFixed(1)} °C, ΔT ${(result.delta_t_c ?? 0).toFixed(1)} °C on ${result.material}). Optimize cooling geometry or mass while keeping temperature within limits.`;
  }
  if (!isSolvedResult(result)) return null;
  const target = result.target_safety_factor.toFixed(1);
  return `CalculiX FEA passed (peak Von Mises ${result.max_von_mises_mpa.toFixed(1)} MPa, max displacement ${result.max_displacement_mm.toFixed(3)} mm, SF ${result.safety_factor.toFixed(2)} vs target ${target} under ${loadN} N on ${loadFace}). Optimize this design (for example reduce mass or refine features) while keeping SF >= ${target}.`;
}

function formatDisplacementMm(value: number | null): string {
  if (value === null) return EM_DASH;
  if (value > 0 && value < 0.01) {
    return `${value < 0.0001 ? value.toExponential(2) : value.toFixed(4)} mm`;
  }
  return `${formatNumber(value)} mm`;
}

function formatCycles(cycles: number | null | undefined, infinite: boolean | null | undefined): string {
  if (infinite) return 'Infinite (> 10⁷)';
  if (cycles === null || cycles === undefined) return EM_DASH;
  if (cycles >= 1_000_000) return `${(cycles / 1_000_000).toFixed(2)}M cycles`;
  if (cycles >= 1_000) return `${(cycles / 1_000).toFixed(1)}k cycles`;
  return `${formatCount(cycles)} cycles`;
}

type SolverProbe =
  | { status: 'loading' }
  | { status: 'ready'; solvers: AnalysisSolverRecord[] }
  | { status: 'error'; message: string };

export interface AnalysisTabProps {
  design: DesignResult;
  /** Switches the inspector to the 3D tab with the live CalculiX heatmap visible. */
  onInspect3DHeatmap?: (() => void) | undefined;
  /** Selects a newly auto-repaired design in the workspace so 3D + heatmaps update live. */
  onSelectDesign?: ((designId: string) => void) | undefined;
  /**
   * Optional hook for the surrounding workspace. The tab itself seeds the
   * routing edit base and the active conversation draft; this only lets the
   * workspace open or focus the composer, so the engineer reviews before a
   * turn is ever spent.
   */
  onSendRevisionPrompt?: ((prompt: string) => void) | undefined;
}

/** Multi-physics local engineering analysis: Structural, Modal, Buckling, Thermal, Fatigue & DFM. */
export function AnalysisTab({
  design,
  onInspect3DHeatmap,
  onSelectDesign,
  onSendRevisionPrompt,
}: AnalysisTabProps) {
  const baseId = useId();
  const preferredMaterial = usePreferences((state) => state.defaultAnalysisMaterial);
  const preferredSf = usePreferences((state) => state.defaultSafetyFactor);
  const history = useAnalysisOverlay((state) => state.history);
  const setActiveRun = useAnalysisOverlay((state) => state.setActiveRun);
  const recordResult = useAnalysisOverlay((state) => state.recordResult);
  const setOverlayVisible = useAnalysisOverlay((state) => state.setOverlayVisible);

  const [mode, setMode] = useState<TabMode>('static_structural');
  const [probe, setProbe] = useState<SolverProbe>({ status: 'loading' });
  const [material, setMaterial] = useState<string>(() =>
    defaultMaterial(design.material, preferredMaterial),
  );
  const [fixedFace, setFixedFace] = useState<BoundaryFace>('min_z');
  const [loadFace, setLoadFace] = useState<BoundaryFace>('max_z');
  const [loadText, setLoadText] = useState('200');
  const [direction, setDirection] = useState<DirectionValue>('-Z');
  const [targetSfText, setTargetSfText] = useState(() => preferredSf.toFixed(1));
  /* Modal inputs */
  const [numModesText, setNumModesText] = useState('6');
  const [operatingFreqText, setOperatingFreqText] = useState('');
  /* Thermal inputs */
  const [ambientTempText, setAmbientTempText] = useState('25');
  const [heatLoadText, setHeatLoadText] = useState('15');
  const [maxTempText, setMaxTempText] = useState('');
  /* Fatigue inputs */
  const [stressRatioText, setStressRatioText] = useState('0');
  const [targetCyclesText, setTargetCyclesText] = useState('1000000');
  /* DFM & Mass inputs */
  const [minHoleText, setMinHoleText] = useState('3');
  const [dfmResult, setDfmResult] = useState<ManufacturingScreen | null>(null);
  const [dfmBusy, setDfmBusy] = useState(false);
  const [dfmError, setDfmError] = useState<string | null>(null);

  /* Live execution progress */
  const [running, setRunning] = useState(false);
  const [suiteRunning, setSuiteRunning] = useState(false);
  const [suiteRows, setSuiteRows] = useState<SuiteCheckRow[] | null>(null);
  const [repairRunning, setRepairRunning] = useState(false);
  const [repairSteps, setRepairSteps] = useState<AutoRepairStep[]>([]);
  const [repairSummary, setRepairSummary] = useState<AutoRepairSummary | null>(null);
  const [repairError, setRepairError] = useState<string | null>(null);
  const [liveStageIdx, setLiveStageIdx] = useState(0);
  const [elapsedLiveMs, setElapsedLiveMs] = useState(0);
  const [resultsByMode, setResultsByMode] = useState<
    Partial<Record<AnalysisType, { result: AnalysisRunResult; inputs: AnalysisBoundaryInputs }>>
  >({});
  const [runError, setRunError] = useState<string | null>(null);
  const runAbortRef = useRef<AbortController | null>(null);
  const preservedDesignIdRef = useRef<string | null>(null);

  const activeModeRecord = mode === 'dfm_mass' ? undefined : resultsByMode[mode];
  const result = activeModeRecord?.result ?? null;
  const lastRunInputs = activeModeRecord?.inputs ?? null;
  const anyPipelineBusy = running || dfmBusy || suiteRunning || repairRunning;

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setProbe({ status: 'loading' });
    listAnalysisSolvers(controller.signal)
      .then((solvers) => {
        if (alive) setProbe({ status: 'ready', solvers });
      })
      .catch((error: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setProbe({ status: 'error', message: formatApiError(error) });
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (preservedDesignIdRef.current === design.design_id) {
      preservedDesignIdRef.current = null;
      return;
    }
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    setRunning(false);
    setSuiteRunning(false);
    setRepairRunning(false);
    setActiveRun(null);
    setMaterial(defaultMaterial(design.material, usePreferences.getState().defaultAnalysisMaterial));
    setTargetSfText(usePreferences.getState().defaultSafetyFactor.toFixed(1));
    setResultsByMode({});
    setRunError(null);
    setDfmResult(null);
    setDfmError(null);
    setSuiteRows(null);
    setRepairSteps([]);
    setRepairSummary(null);
    setRepairError(null);
  }, [design.design_id, design.material, setActiveRun]);

  // Update default inputs when preferences change only if no results or runs are active
  useEffect(() => {
    if (anyPipelineBusy || Object.keys(resultsByMode).length > 0 || dfmResult !== null) return;
    setMaterial(defaultMaterial(design.material, preferredMaterial));
    setTargetSfText(preferredSf.toFixed(1));
  }, [preferredMaterial, preferredSf]);

  useEffect(
    () => () => {
      runAbortRef.current?.abort();
      setActiveRun(null);
    },
    [setActiveRun],
  );

  // Live background pipeline ticker while any analysis or repair runs
  useEffect(() => {
    if (!running && !dfmBusy) {
      setLiveStageIdx(0);
      setElapsedLiveMs(0);
      return;
    }
    const steps = LIVE_PIPELINE_BY_MODE[mode];
    const started = Date.now();
    const timer = window.setInterval(() => {
      const elapsed = Date.now() - started;
      setElapsedLiveMs(elapsed);
      const maxIdx = Math.max(0, steps.length - 1);
      if (steps.length <= 3) {
        if (elapsed < 200) setLiveStageIdx(0);
        else if (elapsed < 600) setLiveStageIdx(1);
        else setLiveStageIdx(maxIdx);
      } else if (elapsed < 350) setLiveStageIdx(0);
      else if (elapsed < 1200) setLiveStageIdx(1);
      else if (elapsed < 1700) setLiveStageIdx(2);
      else if (elapsed < 3600) setLiveStageIdx(3);
      else setLiveStageIdx(maxIdx);
    }, 150);
    return () => window.clearInterval(timer);
  }, [running, dfmBusy, mode]);

  const solver =
    probe.status === 'ready'
      ? (probe.solvers.find((entry) => entry.id === 'calculix') ?? probe.solvers[0] ?? null)
      : null;

  const activeModeEntry = ANALYSIS_MODES.find((entry) => entry.id === mode) ?? ANALYSIS_MODES[0]!;
  const loadN = parsePositive(loadText, 10_000_000);
  const targetSf = parseRange(targetSfText, 0.5, 20);
  const ambientTemp = parseRange(ambientTempText, -200, 1500);
  const heatLoadW = parsePositive(heatLoadText, 1_000_000);
  const maxTempOverride = maxTempText.trim().length === 0 ? undefined : parseRange(maxTempText, -100, 3000);
  const numModes = parseRange(numModesText, 1, 12);
  const operatingFreq =
    operatingFreqText.trim().length === 0 ? undefined : parsePositive(operatingFreqText, 1_000_000);
  const targetCycles = parsePositive(targetCyclesText, 10_000_000_000);

  const needsLoadFace = mode !== 'modal' && mode !== 'dfm_mass';
  const needsForce = mode === 'static_structural' || mode === 'buckling' || mode === 'fatigue';
  const facesCollide = needsLoadFace && fixedFace === loadFace;

  const thermalLimitInvalid =
    mode === 'thermal' &&
    maxTempOverride !== undefined &&
    (maxTempOverride === null || (ambientTemp !== null && maxTempOverride <= ambientTemp));

  const inputsValid = (() => {
    if (mode === 'dfm_mass') return true;
    if (facesCollide) return false;
    if (needsForce && (loadN === null || targetSf === null)) return false;
    if (mode === 'modal' && numModes === null) return false;
    if (mode === 'thermal' && (ambientTemp === null || heatLoadW === null || thermalLimitInvalid)) {
      return false;
    }
    if (mode === 'fatigue' && targetCycles === null) return false;
    return true;
  })();

  const canRun = !anyPipelineBusy && inputsValid;
  const directionVector =
    DIRECTIONS.find((entry) => entry.value === direction)?.vector ?? [0, 0, -1];

  const revisionPrompt = buildFailureRepairPrompt(
    mode,
    result,
    dfmResult,
    lastRunInputs?.loadN ?? loadN ?? 200,
    lastRunInputs?.loadFace ?? loadFace,
  );

  function buildRequestForMode(
    targetDesignId: string,
    physicsMode: AnalysisType,
    inputs: AnalysisBoundaryInputs,
    effectiveSf: number,
  ): AnalysisRunRequest {
    return {
      design_id: targetDesignId,
      ...(physicsMode !== 'static_structural' ? { analysis_type: physicsMode } : {}),
      material,
      fixed_face: inputs.fixedFace,
      load_face: inputs.loadFace,
      load_n: inputs.loadN,
      load_direction: inputs.loadDirection,
      target_safety_factor: effectiveSf,
      ...(physicsMode === 'modal' && numModes !== null ? { num_modes: Math.round(numModes) } : {}),
      ...(physicsMode === 'modal' && operatingFreq ? { operating_freq_hz: operatingFreq } : {}),
      ...(physicsMode === 'thermal' && ambientTemp !== null
        ? { ambient_temp_c: ambientTemp }
        : {}),
      ...(physicsMode === 'thermal' && heatLoadW !== null ? { heat_load_w: heatLoadW } : {}),
      ...(physicsMode === 'thermal' &&
      maxTempOverride !== undefined &&
      maxTempOverride !== null
        ? { max_temp_c: maxTempOverride }
        : {}),
      ...(physicsMode === 'fatigue' ? { stress_ratio_r: Number(stressRatioText) || 0 } : {}),
      ...(physicsMode === 'fatigue' && targetCycles !== null
        ? { target_cycles: Math.round(targetCycles) }
        : {}),
    };
  }

  function stopActivePipeline(): void {
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    setRunning(false);
    setDfmBusy(false);
    setSuiteRunning(false);
    setRepairRunning(false);
    setActiveRun(null);
  }

  // Previous comparable run in this session for Before vs After engineering delta
  const previousComparable = useMemo(() => {
    if (!result || (result.status !== 'pass' && result.status !== 'fail')) return null;
    const currentType = result.analysis_type ?? (mode === 'dfm_mass' ? 'static_structural' : mode);
    const others = history.filter(
      (entry) =>
        entry.analysisType === currentType &&
        (entry.result.status === 'pass' || entry.result.status === 'fail') &&
        entry.result !== result,
    );
    return others[0] ?? null;
  }, [history, result, mode]);

  async function runAnalysisNow(): Promise<void> {
    if (running || mode === 'dfm_mass') return;
    if (facesCollide) {
      setRunError('Fixed face and load face must differ.');
      return;
    }
    if (needsForce && loadN === null) {
      setRunError('Load magnitude must be a positive number up to 10,000,000 N.');
      return;
    }
    if (targetSf === null && needsForce) {
      setRunError('Target safety factor must be between 0.5 and 20.0.');
      return;
    }
    const controller = new AbortController();
    runAbortRef.current?.abort();
    runAbortRef.current = controller;
    const targetConversationId = useConversations.getState().activeId;
    const effectiveLoadN = loadN ?? 200;
    const effectiveSf = targetSf ?? 2.0;
    const runInputs: AnalysisBoundaryInputs = {
      fixedFace,
      loadFace,
      loadN: effectiveLoadN,
      loadDirection: [directionVector[0], directionVector[1], directionVector[2]],
    };
    const activePhysicsMode: AnalysisType = mode;
    setRunning(true);
    setRunError(null);
    setResultsByMode((prev) => {
      const next = { ...prev };
      delete next[activePhysicsMode];
      return next;
    });
    setActiveRun({
      designId: design.design_id,
      analysisType: activePhysicsMode,
      label: `${activeModeEntry.label} FEA`,
      startedAt: Date.now(),
    });
    try {
      const response = await runAnalysis(
        {
          design_id: design.design_id,
          ...(activePhysicsMode !== 'static_structural' ? { analysis_type: activePhysicsMode } : {}),
          material,
          fixed_face: runInputs.fixedFace,
          load_face: runInputs.loadFace,
          load_n: runInputs.loadN,
          load_direction: runInputs.loadDirection,
          target_safety_factor: effectiveSf,
          ...(activePhysicsMode === 'modal' && numModes !== null
            ? { num_modes: Math.round(numModes) }
            : {}),
          ...(activePhysicsMode === 'modal' && operatingFreq
            ? { operating_freq_hz: operatingFreq }
            : {}),
          ...(activePhysicsMode === 'thermal' && ambientTemp !== null
            ? { ambient_temp_c: ambientTemp }
            : {}),
          ...(activePhysicsMode === 'thermal' && heatLoadW !== null
            ? { heat_load_w: heatLoadW }
            : {}),
          ...(activePhysicsMode === 'thermal' &&
          maxTempOverride !== undefined &&
          maxTempOverride !== null
            ? { max_temp_c: maxTempOverride }
            : {}),
          ...(activePhysicsMode === 'fatigue'
            ? { stress_ratio_r: Number(stressRatioText) || 0 }
            : {}),
          ...(activePhysicsMode === 'fatigue' && targetCycles !== null
            ? { target_cycles: Math.round(targetCycles) }
            : {}),
        },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setResultsByMode((prev) => ({
          ...prev,
          [activePhysicsMode]: { result: response, inputs: runInputs },
        }));
        recordResult({
          designId: design.design_id,
          designLabel: design.label ?? design.design_id.slice(0, 8),
          analysisType: activePhysicsMode,
          result: response,
          fixedFace: runInputs.fixedFace,
          loadFace: runInputs.loadFace,
          loadDirection: runInputs.loadDirection,
        });
        const ctx = toAnalysisFeedbackContext(response, runInputs);
        if (ctx && targetConversationId && usePreferences.getState().analysisAutoFeedback) {
          useRouting.getState().setAnalysisContext(targetConversationId, ctx);
        }
      }
    } catch (error: unknown) {
      if (!controller.signal.aborted) setRunError(formatApiError(error));
    } finally {
      if (runAbortRef.current === controller) {
        runAbortRef.current = null;
        if (!controller.signal.aborted) setRunning(false);
        setActiveRun(null);
      }
    }
  }

  async function runDfmScreen(): Promise<void> {
    if (anyPipelineBusy) return;
    const threshold = parsePositive(minHoleText, 10_000) ?? 0;
    const controller = new AbortController();
    runAbortRef.current?.abort();
    runAbortRef.current = controller;
    setDfmBusy(true);
    setDfmError(null);
    setActiveRun({
      designId: design.design_id,
      analysisType: 'static_structural',
      label: 'DFM & Mass screen',
      startedAt: Date.now(),
    });
    try {
      const screened = await getManufacturingScreen(
        design.design_id,
        threshold,
        controller.signal,
      );
      if (!controller.signal.aborted) setDfmResult(screened);
    } catch (error: unknown) {
      if (!controller.signal.aborted) setDfmError(formatApiError(error));
    } finally {
      if (runAbortRef.current === controller) {
        runAbortRef.current = null;
        if (!controller.signal.aborted) setDfmBusy(false);
        setActiveRun(null);
      }
    }
  }

  /** Run all 6 analyses (Structural, Modal, Buckling, Thermal, Fatigue, DFM & Mass) sequentially. */
  async function runAllChecks(): Promise<void> {
    if (anyPipelineBusy) return;
    if (fixedFace === loadFace) {
      setRunError('Fixed face and load face must differ before running the full suite.');
      return;
    }
    const controller = new AbortController();
    runAbortRef.current?.abort();
    runAbortRef.current = controller;
    const effectiveLoadN = loadN ?? 200;
    const effectiveSf = targetSf ?? 2.0;
    const threshold = parsePositive(minHoleText, 10_000) ?? 0;
    const runInputs: AnalysisBoundaryInputs = {
      fixedFace,
      loadFace,
      loadN: effectiveLoadN,
      loadDirection: [directionVector[0], directionVector[1], directionVector[2]],
    };
    const initialRows: SuiteCheckRow[] = ANALYSIS_MODES.map((entry) => ({
      mode: entry.id,
      label: entry.label,
      state: 'pending',
      metric: 'queued',
      elapsedMs: null,
    }));
    setSuiteRunning(true);
    setRunError(null);
    setDfmError(null);
    setSuiteRows(initialRows);

    const updateRow = (targetMode: TabMode, patch: Partial<SuiteCheckRow>): void => {
      setSuiteRows((prev) =>
        prev
          ? prev.map((row) => (row.mode === targetMode ? { ...row, ...patch } : row))
          : prev,
      );
    };

    try {
      for (let i = 0; i < PHYSICS_SUITE_ORDER.length; i += 1) {
        if (controller.signal.aborted) break;
        const physicsMode = PHYSICS_SUITE_ORDER[i]!;
        const entry = ANALYSIS_MODES.find((item) => item.id === physicsMode)!;
        updateRow(physicsMode, { state: 'running', metric: 'solving…' });
        setActiveRun({
          designId: design.design_id,
          analysisType: physicsMode,
          label: `Suite ${i + 1}/6: ${entry.label}`,
          startedAt: Date.now(),
        });
        try {
          const response = await runAnalysis(
            buildRequestForMode(design.design_id, physicsMode, runInputs, effectiveSf),
            controller.signal,
          );
          if (controller.signal.aborted) break;
          setResultsByMode((prev) => ({
            ...prev,
            [physicsMode]: { result: response, inputs: runInputs },
          }));
          recordResult({
            designId: design.design_id,
            designLabel: design.label ?? design.design_id.slice(0, 8),
            analysisType: physicsMode,
            result: response,
            fixedFace: runInputs.fixedFace,
            loadFace: runInputs.loadFace,
            loadDirection: runInputs.loadDirection,
          });
          updateRow(physicsMode, {
            state:
              response.status === 'pass'
                ? 'pass'
                : response.status === 'fail'
                  ? 'fail'
                  : 'error',
            metric: headlineMetricForAnalysis(physicsMode, response),
            elapsedMs: response.elapsed_ms,
          });
        } catch (error: unknown) {
          if (controller.signal.aborted) break;
          updateRow(physicsMode, { state: 'error', metric: formatApiError(error) });
        }
      }

      if (!controller.signal.aborted) {
        updateRow('dfm_mass', { state: 'running', metric: 'screening…' });
        setActiveRun({
          designId: design.design_id,
          analysisType: 'static_structural',
          label: 'Suite 6/6: DFM & Mass',
          startedAt: Date.now(),
        });
        const dfmStart = Date.now();
        try {
          const screened = await getManufacturingScreen(
            design.design_id,
            threshold,
            controller.signal,
          );
          if (!controller.signal.aborted) {
            setDfmResult(screened);
            updateRow('dfm_mass', {
              state: screened.faces_below_threshold === 0 ? 'pass' : 'fail',
              metric: headlineMetricForDfm(screened, estimatedMassG),
              elapsedMs: screened.elapsed_ms ?? Date.now() - dfmStart,
            });
          }
        } catch (error: unknown) {
          if (!controller.signal.aborted) {
            updateRow('dfm_mass', { state: 'error', metric: formatApiError(error) });
          }
        }
      }
    } finally {
      if (runAbortRef.current === controller) {
        runAbortRef.current = null;
        setSuiteRunning(false);
        setActiveRun(null);
      }
    }
  }

  /** Autonomous closed-loop CAD repair + solver re-verification (up to 2 rounds) for any failing mode. */
  async function runAutoRepair(targetMode: TabMode, initialPrompt: string): Promise<void> {
    if (anyPipelineBusy) return;
    const routing = useRouting.getState();
    const providerId = routing.providerId;
    if (!providerId || isLocalProviderId(providerId)) {
      setRepairError(
        'Auto-repair requires a remote AI model. Select an AI provider in Chat, or click "Propose CAD Fix in Chat" to edit manually.',
      );
      return;
    }

    const controller = new AbortController();
    runAbortRef.current?.abort();
    runAbortRef.current = controller;
    const modeLabel = ANALYSIS_MODES.find((entry) => entry.id === targetMode)?.label ?? targetMode;
    const effectiveLoadN = lastRunInputs?.loadN ?? loadN ?? 200;
    const effectiveSf = targetSf ?? 2.0;
    const threshold = parsePositive(minHoleText, 10_000) ?? 0;
    const runInputs: AnalysisBoundaryInputs = lastRunInputs ?? {
      fixedFace,
      loadFace,
      loadN: effectiveLoadN,
      loadDirection: [directionVector[0], directionVector[1], directionVector[2]],
    };
    const conversationId = useConversations.getState().activeId ?? undefined;
    const baselineResult = targetMode === 'dfm_mass' ? null : resultsByMode[targetMode]?.result ?? null;
    const baselineDfm = targetMode === 'dfm_mass' ? dfmResult : null;
    const beforeMetric =
      targetMode === 'dfm_mass'
        ? baselineDfm
          ? headlineMetricForDfm(baselineDfm, estimatedMassG)
          : EM_DASH
        : baselineResult
          ? headlineMetricForAnalysis(targetMode, baselineResult)
          : EM_DASH;

    const steps: AutoRepairStep[] = [
      {
        id: 'diagnose',
        label: `Diagnosed ${modeLabel} failure`,
        status: 'done',
        detail: beforeMetric,
      },
    ];
    const pushSteps = (): void => setRepairSteps([...steps]);

    setRepairRunning(true);
    setRepairError(null);
    setRepairSummary(null);
    pushSteps();

    let currentDesign: DesignResult = design;
    let currentPrompt = initialPrompt;
    let currentAnalysis = baselineResult;
    let bestDesign: DesignResult | null = null;
    let bestAnalysis: AnalysisRunResult | null = baselineResult;
    let bestDfm: ManufacturingScreen | null = baselineDfm;
    let roundsDone = 0;

    try {
      for (let round = 1; round <= MAX_AUTO_REPAIR_ROUNDS; round += 1) {
        if (controller.signal.aborted) break;
        roundsDone = round;
        const buildStep: AutoRepairStep = {
          id: `build-${round}`,
          label: `Round ${round}/${MAX_AUTO_REPAIR_ROUNDS}: Re-author & rebuild CAD`,
          status: 'active',
          detail: `Targeting ${modeLabel} failure on ${currentDesign.design_id.slice(0, 8)}…`,
        };
        steps.push(buildStep);
        pushSteps();
        setActiveRun({
          designId: currentDesign.design_id,
          analysisType: targetMode === 'dfm_mass' ? 'static_structural' : targetMode,
          label: `Auto-repair ${modeLabel} (${round}/${MAX_AUTO_REPAIR_ROUNDS})`,
          startedAt: Date.now(),
        });

        const feedbackCtx =
          currentAnalysis !== null ? toAnalysisFeedbackContext(currentAnalysis, runInputs) : null;
        const chatResponse = await sendChat(
          {
            provider: providerId,
            ...(routing.modelId ? { model: routing.modelId } : {}),
            prompt: currentPrompt,
            allow_remote: true,
            ...(conversationId ? { conversation_id: conversationId } : {}),
            ...(routing.cadProviderId ? { cad_provider: routing.cadProviderId } : {}),
            base_design_id: currentDesign.design_id,
            ...(feedbackCtx ? { analysis_context: feedbackCtx } : {}),
          },
          {
            signal: controller.signal,
            onStage: (event) => {
              if (event.note || event.part) {
                buildStep.detail = [event.part, event.note].filter(Boolean).join(': ');
                pushSteps();
              }
            },
          },
        );
        if (controller.signal.aborted) break;
        if (!chatResponse.design) {
          buildStep.status = 'failed';
          buildStep.detail =
            chatResponse.text.slice(0, 140) || 'Model did not produce a rebuilt solid.';
          pushSteps();
          break;
        }

        const rebuilt = chatResponse.design;
        useDesigns.getState().put(rebuilt, conversationId ?? null);
        buildStep.status = 'done';
        buildStep.detail = `Rebuilt ${rebuilt.design_id.slice(0, 8)} (${rebuilt.verified ? 'verified' : 'unverified'})`;
        pushSteps();

        const verifyStep: AutoRepairStep = {
          id: `verify-${round}`,
          label: `Round ${round}/${MAX_AUTO_REPAIR_ROUNDS}: Re-verify ${modeLabel}`,
          status: 'active',
          detail: 'Running exact same boundary conditions & targets…',
        };
        steps.push(verifyStep);
        pushSteps();
        setActiveRun({
          designId: rebuilt.design_id,
          analysisType: targetMode === 'dfm_mass' ? 'static_structural' : targetMode,
          label: `Re-verifying ${modeLabel} (${round}/${MAX_AUTO_REPAIR_ROUNDS})`,
          startedAt: Date.now(),
        });

        if (targetMode === 'dfm_mass') {
          const nextDfm = await getManufacturingScreen(
            rebuilt.design_id,
            threshold,
            controller.signal,
          );
          if (controller.signal.aborted) break;
          const nextMetric = headlineMetricForDfm(nextDfm, rebuilt.measured.mass_g ?? estimatedMassG);
          const passed = nextDfm.faces_below_threshold === 0;
          verifyStep.status = passed ? 'done' : 'failed';
          verifyStep.detail = nextMetric;
          pushSteps();

          currentDesign = rebuilt;
          if (!bestDfm || nextDfm.faces_below_threshold < bestDfm.faces_below_threshold) {
            bestDesign = rebuilt;
            bestDfm = nextDfm;
          }
          if (passed) {
            preservedDesignIdRef.current = rebuilt.design_id;
            setDfmResult(nextDfm);
            setRepairSummary({
              mode: targetMode,
              outcome: 'pass',
              rounds: round,
              beforeMetric,
              afterMetric: nextMetric,
              repairedDesignId: rebuilt.design_id,
              note: `Auto-repaired DFM features and passed verification in ${round} ${round === 1 ? 'round' : 'rounds'}.`,
              steps: [...steps],
            });
            onSelectDesign?.(rebuilt.design_id);
            toastSuccess('Auto-repair passed', `${modeLabel}: ${beforeMetric} → ${nextMetric}`);
            return;
          }
          currentPrompt =
            buildFailureRepairPrompt('dfm_mass', null, nextDfm, effectiveLoadN, runInputs.loadFace) ??
            initialPrompt;
        } else {
          const nextRes = await runAnalysis(
            buildRequestForMode(rebuilt.design_id, targetMode, runInputs, effectiveSf),
            controller.signal,
          );
          if (controller.signal.aborted) break;
          const nextMetric = headlineMetricForAnalysis(targetMode, nextRes);
          const passed = nextRes.status === 'pass';
          verifyStep.status = passed ? 'done' : 'failed';
          verifyStep.detail = nextMetric;
          pushSteps();

          recordResult({
            designId: rebuilt.design_id,
            designLabel: rebuilt.label ?? rebuilt.design_id.slice(0, 8),
            analysisType: targetMode,
            result: nextRes,
            fixedFace: runInputs.fixedFace,
            loadFace: runInputs.loadFace,
            loadDirection: runInputs.loadDirection,
          });
          currentDesign = rebuilt;
          currentAnalysis = nextRes;
          if (!bestAnalysis || isAnalysisBetter(targetMode, bestAnalysis, nextRes)) {
            bestDesign = rebuilt;
            bestAnalysis = nextRes;
          }
          if (passed) {
            preservedDesignIdRef.current = rebuilt.design_id;
            setResultsByMode((prev) => ({
              ...prev,
              [targetMode]: { result: nextRes, inputs: runInputs },
            }));
            setRepairSummary({
              mode: targetMode,
              outcome: 'pass',
              rounds: round,
              beforeMetric,
              afterMetric: nextMetric,
              repairedDesignId: rebuilt.design_id,
              note: `Auto-repaired CAD geometry and passed ${modeLabel} verification in ${round} ${round === 1 ? 'round' : 'rounds'}.`,
              steps: [...steps],
            });
            onSelectDesign?.(rebuilt.design_id);
            toastSuccess('Auto-repair passed', `${modeLabel}: ${beforeMetric} → ${nextMetric}`);
            return;
          }
          currentPrompt =
            buildFailureRepairPrompt(
              targetMode,
              nextRes,
              null,
              effectiveLoadN,
              runInputs.loadFace,
            ) ?? initialPrompt;
        }
      }

      if (!controller.signal.aborted) {
        if (bestDesign) {
          preservedDesignIdRef.current = bestDesign.design_id;
          if (targetMode === 'dfm_mass' && bestDfm) setDfmResult(bestDfm);
          else if (targetMode !== 'dfm_mass' && bestAnalysis) {
            setResultsByMode((prev) => ({
              ...prev,
              [targetMode]: { result: bestAnalysis, inputs: runInputs },
            }));
          }
          onSelectDesign?.(bestDesign.design_id);
        }
        const afterMetric =
          targetMode === 'dfm_mass'
            ? bestDfm
              ? headlineMetricForDfm(bestDfm, bestDesign?.measured.mass_g ?? estimatedMassG)
              : beforeMetric
            : bestAnalysis
              ? headlineMetricForAnalysis(targetMode, bestAnalysis)
              : beforeMetric;
        setRepairSummary({
          mode: targetMode,
          outcome: 'fail',
          rounds: roundsDone,
          beforeMetric,
          afterMetric,
          repairedDesignId: bestDesign?.design_id ?? null,
          note: bestDesign
            ? `Completed ${roundsDone} auto-repair ${roundsDone === 1 ? 'round' : 'rounds'} and selected the best revision. Target not yet met — use "Propose CAD Fix in Chat" to refine further.`
            : 'Auto-repair did not produce a valid replacement solid. Use "Propose CAD Fix in Chat" to adjust manually.',
          steps: [...steps],
        });
      }
    } catch (error: unknown) {
      if (!controller.signal.aborted) setRepairError(formatApiError(error));
    } finally {
      if (runAbortRef.current === controller) {
        runAbortRef.current = null;
        setRepairRunning(false);
        setActiveRun(null);
      }
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mode === 'dfm_mass') void runDfmScreen();
    else void runAnalysisNow();
  }

  function currentFeedbackContext(): AnalysisFeedbackContext | null {
    if (result === null || lastRunInputs === null) return null;
    return toAnalysisFeedbackContext(result, lastRunInputs);
  }

  function proposeFix(prompt: string): void {
    const conversations = useConversations.getState();
    const conversationId = conversations.activeId ?? conversations.create().id;
    const ctx = currentFeedbackContext();
    if (ctx) useRouting.getState().setAnalysisContext(conversationId, ctx);
    const routing = useRouting.getState();
    routing.beginEdit(design.design_id);
    useConversations.getState().setDraft(conversationId, prompt);
    toastSuccess(
      'CAD fix draft ready',
      'Review the prompt in the chat composer before sending.',
    );
    onSendRevisionPrompt?.(prompt);
  }

  function useFeaDataInChat(): void {
    if (result === null || result.status !== 'pass' || lastRunInputs === null) return;
    const prompt = passRevisionPrompt(result, lastRunInputs.loadN, lastRunInputs.loadFace);
    if (prompt === null) return;
    const conversations = useConversations.getState();
    const conversationId = conversations.activeId ?? conversations.create().id;
    const ctx = currentFeedbackContext();
    if (ctx) useRouting.getState().setAnalysisContext(conversationId, ctx);
    const routing = useRouting.getState();
    routing.beginEdit(design.design_id);
    const conversation = useConversations
      .getState()
      .items.find((item) => item.id === conversationId);
    if (conversation && conversation.draft.trim().length === 0) {
      useConversations.getState().setDraft(conversationId, prompt);
    }
    toastSuccess(
      'FEA data attached',
      'Review the prompt in the chat composer before sending.',
    );
    onSendRevisionPrompt?.(prompt);
  }

  const meshValue =
    result !== null && result.node_count === null && result.element_count === null
      ? EM_DASH
      : `${formatCount(result?.node_count)} / ${formatCount(result?.element_count)}`;

  // Compute intuitive utilization percentage & gauge tone for visual margin bar
  const gauge = useMemo(() => {
    if (!result || (result.status !== 'pass' && result.status !== 'fail')) return null;
    const kind = result.analysis_type ?? (mode === 'dfm_mass' ? 'static_structural' : mode);
    if (
      (kind === 'static_structural' || kind === 'fatigue') &&
      result.max_von_mises_mpa !== null &&
      result.yield_strength_mpa !== null &&
      result.yield_strength_mpa > 0
    ) {
      const pct = Math.min(100, Math.max(2, (result.max_von_mises_mpa / result.yield_strength_mpa) * 100));
      const tone = !result.passed ? 'danger' : pct > 65 ? 'warning' : 'success';
      return {
        label: 'Yield stress utilization',
        readout: `${pct.toFixed(0)}% of ${formatNumber(result.yield_strength_mpa)} MPa yield`,
        pct,
        tone,
      };
    }
    if (
      kind === 'thermal' &&
      result.max_temp_c !== null &&
      result.max_temp_c !== undefined &&
      result.max_temp_limit_c !== null &&
      result.max_temp_limit_c !== undefined &&
      result.max_temp_limit_c > 0
    ) {
      const pct = Math.min(100, Math.max(4, (result.max_temp_c / result.max_temp_limit_c) * 100));
      const tone = !result.passed ? 'danger' : pct > 80 ? 'warning' : 'success';
      return {
        label: 'Thermal ceiling utilization',
        readout: `${result.max_temp_c.toFixed(1)} °C / ${result.max_temp_limit_c.toFixed(0)} °C limit`,
        pct,
        tone,
      };
    }
    if (kind === 'buckling' && result.buckling_load_factor !== null && result.buckling_load_factor !== undefined) {
      const ratio = result.buckling_load_factor / Math.max(0.5, result.target_safety_factor);
      const pct = Math.min(100, Math.max(6, (1 / Math.max(0.01, ratio)) * 100));
      const tone = !result.passed ? 'danger' : ratio < 1.3 ? 'warning' : 'success';
      return {
        label: 'Buckling load ratio',
        readout: `BLF ${result.buckling_load_factor.toFixed(2)}× vs ${result.target_safety_factor.toFixed(1)}× target`,
        pct,
        tone,
      };
    }
    return null;
  }, [result, mode]);

  // Exact material mass from measured volume & handbook density
  const volumeCm3 =
    design.measured.volume_mm3 !== null ? design.measured.volume_mm3 / 1000 : null;
  const densityGCm3 = MATERIAL_DENSITY_G_CM3[material] ?? 2.7;
  const estimatedMassG =
    design.measured.mass_g !== null
      ? design.measured.mass_g
      : volumeCm3 !== null
        ? volumeCm3 * densityGCm3
        : null;

  return (
    <div className="result-scroll result-analysis">
      <div
        className="analysis-readiness"
        data-state={
          probe.status === 'loading'
            ? 'loading'
            : probe.status === 'error'
              ? 'unavailable'
              : solver?.available
                ? 'ready'
                : 'unavailable'
        }
        role="status"
        aria-label="Analysis solver readiness"
      >
        {probe.status === 'loading' ? (
          <LoaderCircle
            className="analysis-readiness__icon analysis-readiness__spinner"
            size={15}
            strokeWidth={1.5}
            aria-hidden="true"
          />
        ) : probe.status === 'error' || !solver?.available ? (
          <ShieldAlert
            className="analysis-readiness__icon"
            size={15}
            strokeWidth={1.5}
            aria-hidden="true"
          />
        ) : (
          <CheckCircle2
            className="analysis-readiness__icon"
            size={15}
            strokeWidth={1.5}
            aria-hidden="true"
          />
        )}
        <div className="analysis-readiness__copy">
          {probe.status === 'loading' ? (
            <span className="analysis-readiness__title">Probing local analysis solver…</span>
          ) : probe.status === 'error' ? (
            <>
              <span className="analysis-readiness__title">Solver unavailable</span>
              <span className="analysis-readiness__reason">{probe.message}</span>
            </>
          ) : solver === null ? (
            <>
              <span className="analysis-readiness__title">Solver unavailable</span>
              <span className="analysis-readiness__reason">
                No analysis solver was reported by the backend.
              </span>
            </>
          ) : solver.available ? (
            <>
              <span className="analysis-readiness__title">CalculiX + Gmsh ready</span>
              {solver.version ? (
                <span className="analysis-readiness__version">
                  version {solver.version.replace(/\bThis is Version\s+/gi, 'v')}
                </span>
              ) : null}
            </>
          ) : (
            <>
              <span className="analysis-readiness__title">Solver unavailable</span>
              <span className="analysis-readiness__reason">
                {solver.reason && solver.reason.trim().length > 0
                  ? solver.reason
                  : 'No reason was reported by the backend.'}
              </span>
            </>
          )}
        </div>
      </div>

      {/* 6-mode engineering analysis selector */}
      <div className="analysis-modes" role="tablist" aria-label="Analysis type">
        {ANALYSIS_MODES.map((entry) => {
          const Icon = entry.icon;
          const active = mode === entry.id;
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={active}
              className="analysis-mode-btn"
              data-active={active ? 'true' : 'false'}
              title={entry.description}
              onClick={() => {
                setMode(entry.id);
                setRunError(null);
              }}
            >
              <Icon size={12} strokeWidth={1.6} aria-hidden="true" />
              <span>{entry.label}</span>
            </button>
          );
        })}
      </div>

      {/* 6-Check Multi-Physics Suite Scorecard (when Run All 6 is active or finished) */}
      {suiteRows ? (
        <section className="analysis-suite" aria-label="Multi-physics verification suite">
          <div className="analysis-suite__head">
            <span>Multi-Physics Suite (6 checks)</span>
            <span className="mono-small">
              {suiteRunning
                ? 'Running…'
                : `${suiteRows.filter((row) => row.state === 'pass').length}/6 passed`}
            </span>
          </div>
          <div className="analysis-suite__list">
            {suiteRows.map((row) => (
              <button
                key={row.mode}
                type="button"
                className="analysis-suite__row"
                data-state={row.state}
                onClick={() => setMode(row.mode)}
              >
                {row.state === 'pass' ? (
                  <CheckCircle2 size={13} className="analysis-suite__icon" aria-hidden="true" />
                ) : row.state === 'running' ? (
                  <LoaderCircle
                    size={13}
                    className="analysis-suite__icon analysis-readiness__spinner"
                    aria-hidden="true"
                  />
                ) : row.state === 'fail' || row.state === 'error' ? (
                  <AlertTriangle size={13} className="analysis-suite__icon" aria-hidden="true" />
                ) : (
                  <Circle size={13} className="analysis-suite__icon" aria-hidden="true" />
                )}
                <span className="analysis-suite__label">{row.label}</span>
                <span className="analysis-suite__metric mono-small">{row.metric}</span>
                <span className="analysis-pipeline__ms mono-small">
                  {row.elapsedMs !== null ? `${row.elapsedMs} ms` : ''}
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {/* Closed-loop Auto-Repair live tracker & verdict card */}
      {repairRunning && repairSteps.length > 0 ? (
        <section className="analysis-pipeline" aria-label="Auto-repair pipeline">
          <div className="analysis-pipeline__head">
            <span>Auto-repair &amp; re-verify pipeline</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              leadingIcon={<Square size={11} aria-hidden="true" />}
              onClick={stopActivePipeline}
            >
              Stop
            </Button>
          </div>
          <ol className="analysis-pipeline__list">
            {repairSteps.map((step) => (
              <li key={step.id} className="analysis-pipeline__step" data-state={step.status}>
                {step.status === 'done' ? (
                  <CheckCircle2 size={13} className="analysis-pipeline__icon" aria-hidden="true" />
                ) : step.status === 'active' ? (
                  <LoaderCircle
                    size={13}
                    className="analysis-pipeline__icon analysis-readiness__spinner"
                    aria-hidden="true"
                  />
                ) : (
                  <AlertTriangle size={13} className="analysis-pipeline__icon" aria-hidden="true" />
                )}
                <div>
                  <span>{step.label}</span>
                  {step.detail ? (
                    <span className="analysis-pipeline__detail mono-small">{step.detail}</span>
                  ) : null}
                </div>
                <span className="analysis-pipeline__ms mono-small">{step.status}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {repairError ? (
        <div className="notice notice--error" role="alert">
          <span>{repairError}</span>
        </div>
      ) : null}

      {repairSummary && !repairRunning ? (
        <section
          className="analysis-repair-card"
          data-outcome={repairSummary.outcome}
          aria-label="Auto-repair summary"
        >
          <div className="analysis-repair-card__head">
            <span>
              Auto-Repair ({ANALYSIS_MODES.find((item) => item.id === repairSummary.mode)?.label})
            </span>
            <Badge tone={repairSummary.outcome === 'pass' ? 'success' : 'warning'}>
              {repairSummary.outcome === 'pass'
                ? `REPAIRED · ${repairSummary.rounds}R`
                : `PARTIAL · ${repairSummary.rounds}R`}
            </Badge>
          </div>
          <div className="analysis-delta">
            <span>Before → After</span>
            <span className="mono">
              {repairSummary.beforeMetric} → {repairSummary.afterMetric}
            </span>
          </div>
          <p className="analysis-repair-card__summary">{repairSummary.note}</p>
        </section>
      ) : null}

      {mode === 'dfm_mass' ? (
        <section className="analysis-form" aria-label="DFM and mass properties">
          <div className="analysis-kpis">
            <div className="analysis-kpi">
              <span className="analysis-kpi__label">Est. Mass ({material})</span>
              <span className="analysis-kpi__value mono">
                {estimatedMassG === null
                  ? EM_DASH
                  : estimatedMassG >= 1000
                    ? `${(estimatedMassG / 1000).toFixed(3)} kg`
                    : `${formatNumber(estimatedMassG)} g`}
              </span>
              <span className="analysis-kpi__meta mono-small">
                ρ = {densityGCm3.toFixed(2)} g/cm³
              </span>
            </div>
            <div className="analysis-kpi">
              <span className="analysis-kpi__label">Volume</span>
              <span className="analysis-kpi__value mono">
                {volumeCm3 === null ? EM_DASH : `${formatNumber(volumeCm3)} cm³`}
              </span>
              <span className="analysis-kpi__meta mono-small">
                {design.measured.solid_count ?? 1}{' '}
                {(design.measured.solid_count ?? 1) === 1 ? 'solid' : 'solids'}
              </span>
            </div>
          </div>

          <div className="analysis-form__grid">
            <div className="field">
              <label className="field__label" htmlFor={`${baseId}-dfm-material`}>
                Material
              </label>
              <select
                id={`${baseId}-dfm-material`}
                className="input analysis-form__select"
                value={material}
                onChange={(event) => setMaterial(event.target.value)}
              >
                {MATERIALS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
            <Input
              label="Min drill / hole Ø (mm)"
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              mono
              value={minHoleText}
              onChange={(event) => setMinHoleText(event.target.value)}
            />
          </div>

          <div className="analysis-form__actions">
            <Button
              type="button"
              variant="primary"
              loading={dfmBusy}
              disabled={anyPipelineBusy}
              onClick={() => void runDfmScreen()}
            >
              Run DFM Screen
            </Button>
            <Button
              type="button"
              variant="secondary"
              loading={suiteRunning}
              disabled={anyPipelineBusy || fixedFace === loadFace}
              leadingIcon={<Play size={12} strokeWidth={1.6} aria-hidden="true" />}
              onClick={() => void runAllChecks()}
            >
              Run All 6
            </Button>
            {anyPipelineBusy ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                leadingIcon={<Square size={11} aria-hidden="true" />}
                onClick={stopActivePipeline}
              >
                Stop
              </Button>
            ) : null}
          </div>

          {dfmBusy ? (
            <section className="analysis-pipeline" aria-label="Live DFM progress">
              <div className="analysis-pipeline__head">
                <span>Running DFM &amp; Mass pipeline</span>
                <span className="mono-small">{(elapsedLiveMs / 1000).toFixed(1)} s</span>
              </div>
              <ol className="analysis-pipeline__list">
                {LIVE_PIPELINE_BY_MODE.dfm_mass.map((step, idx) => {
                  const state =
                    idx < liveStageIdx ? 'done' : idx === liveStageIdx ? 'active' : 'pending';
                  return (
                    <li key={step.id} className="analysis-pipeline__step" data-state={state}>
                      {state === 'done' ? (
                        <CheckCircle2 size={13} className="analysis-pipeline__icon" aria-hidden="true" />
                      ) : state === 'active' ? (
                        <LoaderCircle
                          size={13}
                          className="analysis-pipeline__icon analysis-readiness__spinner"
                          aria-hidden="true"
                        />
                      ) : (
                        <Circle size={13} className="analysis-pipeline__icon" aria-hidden="true" />
                      )}
                      <span>{step.label}</span>
                      <span className="analysis-pipeline__ms mono-small">
                        {state === 'active' ? 'running' : state === 'done' ? 'ok' : ''}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </section>
          ) : null}

          {dfmError ? (
            <div className="notice notice--error" role="alert">
              <span>{dfmError}</span>
            </div>
          ) : null}

          {dfmResult ? (
            <div className="analysis-result" role="region" aria-label="DFM screen result">
              <div className="analysis-result__head">
                <Badge tone={dfmResult.faces_below_threshold === 0 ? 'success' : 'warning'}>
                  {dfmResult.faces_below_threshold === 0 ? 'DFM OK' : 'CHECK FEATURES'}
                </Badge>
                <span className="analysis-result__meta mono-small">
                  OCCT B-Rep screen · {dfmResult.cylindrical_faces} cylindrical faces
                  {dfmResult.elapsed_ms !== undefined ? ` · ${dfmResult.elapsed_ms} ms` : ''}
                </span>
              </div>
              <div className="analysis-kpis">
                <div className="analysis-kpi">
                  <span className="analysis-kpi__label">Bounding envelope</span>
                  <span className="analysis-kpi__value mono">
                    {dfmResult.size_mm.map((v) => v.toFixed(1)).join(' × ')} mm
                  </span>
                </div>
                <div className="analysis-kpi">
                  <span className="analysis-kpi__label">Smallest cylinder Ø</span>
                  <span className="analysis-kpi__value mono">
                    {dfmResult.smallest_cylinder_diameter_mm === null
                      ? EM_DASH
                      : `${dfmResult.smallest_cylinder_diameter_mm.toFixed(2)} mm`}
                  </span>
                  <span className="analysis-kpi__meta mono-small">
                    {dfmResult.faces_below_threshold} below {dfmResult.diameter_threshold_mm} mm
                  </span>
                </div>
              </div>
              {dfmResult.stages && dfmResult.stages.length > 0 ? (
                <div className="analysis-pipeline" aria-label="DFM execution trace">
                  <div className="analysis-pipeline__head">
                    <span>What ran in the background</span>
                    <span className="mono-small">
                      {dfmResult.elapsed_ms !== undefined ? `${dfmResult.elapsed_ms} ms total` : ''}
                    </span>
                  </div>
                  <ol className="analysis-pipeline__list">
                    {dfmResult.stages.map((stage) => (
                      <li key={stage.id} className="analysis-pipeline__step" data-state={stage.status}>
                        <CheckCircle2 size={13} className="analysis-pipeline__icon" aria-hidden="true" />
                        <div>
                          <span>{stage.label}</span>
                          {stage.detail ? (
                            <span className="analysis-pipeline__detail mono-small">
                              {stage.detail}
                            </span>
                          ) : null}
                        </div>
                        <span className="analysis-pipeline__ms mono-small">
                          {stage.elapsed_ms} ms
                        </span>
                      </li>
                    ))}
                  </ol>
                </div>
              ) : null}
              {dfmResult.faces_below_threshold > 0 && revisionPrompt ? (
                <div className="analysis-result__fix">
                  <div className="analysis-repair-actions">
                    <Button
                      type="button"
                      variant="primary"
                      loading={repairRunning}
                      disabled={anyPipelineBusy}
                      leadingIcon={<Sparkles size={13} strokeWidth={1.6} aria-hidden="true" />}
                      onClick={() => void runAutoRepair('dfm_mass', revisionPrompt)}
                    >
                      Auto-Repair &amp; Re-Verify
                    </Button>
                    {onSendRevisionPrompt ? (
                      <Button
                        type="button"
                        variant="secondary"
                        leadingIcon={<Wrench size={13} strokeWidth={1.5} aria-hidden="true" />}
                        onClick={() => proposeFix(revisionPrompt)}
                      >
                        Propose CAD Fix in Chat
                      </Button>
                    ) : null}
                  </div>
                  <p className="analysis-result__fix-note">
                    Automatically enlarges undersized cylindrical features, rebuilds the CAD solid,
                    and re-runs OCCT DFM verification.
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : (
        <>
          <BoundaryDiagram
            analysisType={mode}
            fixedFace={fixedFace}
            loadFace={loadFace}
            loadDirection={directionVector}
            sizeMm={design.measured.size_mm}
          />

          <form
            className="analysis-form"
            aria-label="Static structural FEA"
            onSubmit={handleSubmit}
          >
            <div className="analysis-form__grid">
              <div className="field analysis-form__span">
                <label className="field__label" htmlFor={`${baseId}-material`}>
                  Material
                </label>
                <select
                  id={`${baseId}-material`}
                  className="input analysis-form__select"
                  value={material}
                  onChange={(event) => setMaterial(event.target.value)}
                >
                  {MATERIALS.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label className="field__label" htmlFor={`${baseId}-fixed-face`}>
                  {mode === 'thermal' ? 'Heat-sink face' : 'Fixed face'}
                </label>
                <select
                  id={`${baseId}-fixed-face`}
                  className="input analysis-form__select"
                  value={fixedFace}
                  onChange={(event) => setFixedFace(event.target.value as BoundaryFace)}
                >
                  {FACE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              {mode !== 'modal' ? (
                <div className="field">
                  <label className="field__label" htmlFor={`${baseId}-load-face`}>
                    {mode === 'thermal' ? 'Heat-input face' : 'Load face'}
                  </label>
                  <select
                    id={`${baseId}-load-face`}
                    className="input analysis-form__select"
                    value={loadFace}
                    onChange={(event) => setLoadFace(event.target.value as BoundaryFace)}
                  >
                    {FACE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <Input
                  label="Modes to extract"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={12}
                  step={1}
                  mono
                  value={numModesText}
                  onChange={(event) => setNumModesText(event.target.value)}
                />
              )}

              {needsForce ? (
                <>
                  <Input
                    label="Load magnitude (N)"
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step="any"
                    mono
                    value={loadText}
                    onChange={(event) => setLoadText(event.target.value)}
                  />

                  <div className="field">
                    <label className="field__label" htmlFor={`${baseId}-direction`}>
                      Load direction
                    </label>
                    <select
                      id={`${baseId}-direction`}
                      className="input analysis-form__select"
                      value={direction}
                      onChange={(event) => setDirection(event.target.value as DirectionValue)}
                    >
                      {DIRECTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <Input
                    label={mode === 'buckling' ? 'Target BLF' : 'Target safety factor'}
                    type="number"
                    inputMode="decimal"
                    min={0.5}
                    max={20}
                    step={0.1}
                    mono
                    value={targetSfText}
                    onChange={(event) => setTargetSfText(event.target.value)}
                  />
                </>
              ) : null}

              {mode === 'modal' ? (
                <Input
                  label="Operating frequency (Hz, optional)"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  mono
                  placeholder="e.g. 120"
                  value={operatingFreqText}
                  onChange={(event) => setOperatingFreqText(event.target.value)}
                />
              ) : null}

              {mode === 'thermal' ? (
                <>
                  <Input
                    label="Sink / ambient temp (°C)"
                    type="number"
                    inputMode="decimal"
                    step="any"
                    mono
                    value={ambientTempText}
                    onChange={(event) => setAmbientTempText(event.target.value)}
                  />
                  <Input
                    label="Heat input (W)"
                    type="number"
                    inputMode="decimal"
                    min={0.01}
                    step="any"
                    mono
                    value={heatLoadText}
                    onChange={(event) => setHeatLoadText(event.target.value)}
                  />
                  <Input
                    label="Max temp limit (°C, optional)"
                    type="number"
                    inputMode="decimal"
                    step="any"
                    mono
                    placeholder="Material default"
                    value={maxTempText}
                    onChange={(event) => setMaxTempText(event.target.value)}
                  />
                </>
              ) : null}

              {mode === 'fatigue' ? (
                <>
                  <div className="field">
                    <label className="field__label" htmlFor={`${baseId}-stress-ratio`}>
                      Cyclic load ratio (R)
                    </label>
                    <select
                      id={`${baseId}-stress-ratio`}
                      className="input analysis-form__select"
                      value={stressRatioText}
                      onChange={(event) => setStressRatioText(event.target.value)}
                    >
                      {STRESS_RATIOS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <Input
                    label="Target cycles"
                    type="number"
                    inputMode="numeric"
                    min={1000}
                    step={10000}
                    mono
                    value={targetCyclesText}
                    onChange={(event) => setTargetCyclesText(event.target.value)}
                  />
                </>
              ) : null}
            </div>

            {facesCollide ? (
              <p className="analysis-form__hint">Fixed face and load face must differ.</p>
            ) : null}
            {needsForce && loadN === null ? (
              <p className="analysis-form__hint">
                Load must be a positive number up to 10,000,000 N.
              </p>
            ) : null}
            {needsForce && targetSf === null ? (
              <p className="analysis-form__hint">
                Target safety factor must be between 0.5 and 20.0.
              </p>
            ) : null}
            {thermalLimitInvalid ? (
              <p className="analysis-form__hint">
                Max temp limit must be higher than ambient temperature.
              </p>
            ) : null}

            <div className="analysis-form__actions">
              <Button
                type="button"
                variant="primary"
                loading={running}
                disabled={!canRun}
                onClick={() => {
                  void runAnalysisNow();
                }}
              >
                {activeModeEntry.runLabel}
              </Button>
              <Button
                type="button"
                variant="secondary"
                loading={suiteRunning}
                disabled={anyPipelineBusy || fixedFace === loadFace}
                leadingIcon={<Play size={12} strokeWidth={1.6} aria-hidden="true" />}
                onClick={() => {
                  void runAllChecks();
                }}
              >
                Run All 6
              </Button>
              {anyPipelineBusy ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  leadingIcon={<Square size={11} aria-hidden="true" />}
                  onClick={stopActivePipeline}
                >
                  Stop
                </Button>
              ) : null}
              {running ? (
                <span className="analysis-form__running mono-small" role="status">
                  Solving {activeModeEntry.label}… {(elapsedLiveMs / 1000).toFixed(1)}s
                </span>
              ) : null}
            </div>
          </form>

          {/* Live background pipeline progress tracker while solving */}
          {running ? (
            <section className="analysis-pipeline" aria-label="Live solver progress">
              <div className="analysis-pipeline__head">
                <span>Running {activeModeEntry.label} pipeline in background</span>
                <span className="mono-small">{(elapsedLiveMs / 1000).toFixed(1)} s</span>
              </div>
              <ol className="analysis-pipeline__list">
                {LIVE_PIPELINE_BY_MODE[mode].map((step, idx) => {
                  const state =
                    idx < liveStageIdx ? 'done' : idx === liveStageIdx ? 'active' : 'pending';
                  return (
                    <li key={step.id} className="analysis-pipeline__step" data-state={state}>
                      {state === 'done' ? (
                        <CheckCircle2 size={13} className="analysis-pipeline__icon" aria-hidden="true" />
                      ) : state === 'active' ? (
                        <LoaderCircle
                          size={13}
                          className="analysis-pipeline__icon analysis-readiness__spinner"
                          aria-hidden="true"
                        />
                      ) : (
                        <Circle size={13} className="analysis-pipeline__icon" aria-hidden="true" />
                      )}
                      <span>{step.label}</span>
                      <span className="analysis-pipeline__ms mono-small">
                        {state === 'active' ? 'running' : state === 'done' ? 'ok' : ''}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </section>
          ) : null}

          {runError ? (
            <div className="notice notice--error analysis-run-error" role="alert">
              <span>{runError}</span>
            </div>
          ) : null}

          {result !== null ? (
            <section className="analysis-result" aria-label="Analysis result">
              <div className="analysis-result__head">
                <Badge tone={statusTone(result.status)}>{STATUS_LABEL[result.status]}</Badge>
                <span className="analysis-result__meta mono-small">
                  {result.solver}
                  {result.solver_version
                    ? ` ${result.solver_version.replace(/\bThis is Version\s+/gi, 'v')}`
                    : ''}{' '}
                  · {formatDuration(result.elapsed_ms)}
                </span>
                {result.field && onInspect3DHeatmap ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    leadingIcon={<Box size={13} strokeWidth={1.6} aria-hidden="true" />}
                    onClick={() => {
                      setOverlayVisible(design.design_id, true);
                      onInspect3DHeatmap();
                    }}
                  >
                    View 3D Heatmap
                  </Button>
                ) : null}
              </div>

              {/* Before vs After iteration delta comparison */}
              {previousComparable &&
              result.max_von_mises_mpa !== null &&
              previousComparable.result.max_von_mises_mpa !== null ? (
                <div className="analysis-delta" role="status">
                  <span>
                    vs prior run ({previousComparable.designLabel}):{' '}
                    <span className="mono">
                      {previousComparable.result.max_von_mises_mpa.toFixed(1)} →{' '}
                      {result.max_von_mises_mpa.toFixed(1)} MPa
                    </span>
                  </span>
                  {(() => {
                    const prev = previousComparable.result.max_von_mises_mpa;
                    const diffPct = prev > 0 ? ((result.max_von_mises_mpa - prev) / prev) * 100 : 0;
                    const improved = diffPct <= 0;
                    return (
                      <span className={improved ? 'analysis-delta__good' : 'analysis-delta__worse'}>
                        {diffPct > 0 ? '+' : ''}
                        {diffPct.toFixed(1)}% stress
                      </span>
                    );
                  })()}
                </div>
              ) : null}

              {/* Visual margin / utilization bar */}
              {gauge ? (
                <div className="analysis-gauge">
                  <div className="analysis-gauge__head">
                    <span>{gauge.label}</span>
                    <span className="mono-small">{gauge.readout}</span>
                  </div>
                  <div className="analysis-gauge__track" aria-hidden="true">
                    <div
                      className="analysis-gauge__fill"
                      data-tone={gauge.tone}
                      style={{ width: `${gauge.pct.toFixed(1)}%` }}
                    />
                  </div>
                </div>
              ) : null}

              {/* Mode-specific KPI cards */}
              {(result.analysis_type ?? mode) === 'modal' ? (
                <>
                  <div className="analysis-kpis" aria-label="Modal results">
                    <div className="analysis-kpi">
                      <span className="analysis-kpi__label">Mode 1 Frequency</span>
                      <span className="analysis-kpi__value mono">
                        {result.natural_frequency_hz === null ||
                        result.natural_frequency_hz === undefined
                          ? EM_DASH
                          : `${formatNumber(result.natural_frequency_hz)} Hz`}
                      </span>
                    </div>
                    <div className="analysis-kpi">
                      <span className="analysis-kpi__label">Mesh</span>
                      <span className="analysis-kpi__value mono">{meshValue}</span>
                    </div>
                  </div>
                  {result.modes && result.modes.length > 0 ? (
                    <div className="analysis-modes-chart" aria-label="Extracted vibration modes">
                      {(() => {
                        const peakHz = Math.max(
                          1,
                          ...result.modes.map((entry) => entry.frequency_hz),
                        );
                        return result.modes.map((entry) => (
                          <div key={entry.mode} className="analysis-mode-bar">
                            <span className="mono-small">Mode {entry.mode}</span>
                            <div className="analysis-mode-bar__track">
                              <div
                                className="analysis-mode-bar__fill"
                                style={{
                                  width: `${Math.max(4, (entry.frequency_hz / peakHz) * 100).toFixed(1)}%`,
                                }}
                              />
                            </div>
                            <span className="mono-small">{entry.frequency_hz.toFixed(1)} Hz</span>
                          </div>
                        ));
                      })()}
                    </div>
                  ) : null}
                </>
              ) : (result.analysis_type ?? mode) === 'buckling' ? (
                <div className="analysis-kpis" aria-label="Buckling results">
                  <div className="analysis-kpi">
                    <span className="analysis-kpi__label">Buckling Factor (BLF)</span>
                    <span className="analysis-kpi__value mono">
                      {result.buckling_load_factor === null ||
                      result.buckling_load_factor === undefined
                        ? EM_DASH
                        : `${formatNumber(result.buckling_load_factor)}×`}
                    </span>
                    <span className="analysis-kpi__meta mono-small">
                      vs target {formatNumber(result.target_safety_factor)}×
                    </span>
                  </div>
                  <div className="analysis-kpi">
                    <span className="analysis-kpi__label">Critical Collapse Load</span>
                    <span className="analysis-kpi__value mono">
                      {result.critical_load_n === null || result.critical_load_n === undefined
                        ? EM_DASH
                        : `${formatNumber(result.critical_load_n)} N`}
                    </span>
                  </div>
                  <div className="analysis-kpi analysis-form__span">
                    <span className="analysis-kpi__label">Mesh</span>
                    <span className="analysis-kpi__value mono">{meshValue}</span>
                  </div>
                </div>
              ) : (result.analysis_type ?? mode) === 'thermal' ? (
                <div className="analysis-kpis" aria-label="Thermal results">
                  <div className="analysis-kpi">
                    <span className="analysis-kpi__label">Peak Temperature</span>
                    <span className="analysis-kpi__value mono">
                      {result.max_temp_c === null || result.max_temp_c === undefined
                        ? EM_DASH
                        : `${result.max_temp_c.toFixed(1)} °C`}
                    </span>
                    {result.max_temp_limit_c !== null && result.max_temp_limit_c !== undefined ? (
                      <span className="analysis-kpi__meta mono-small">
                        limit {result.max_temp_limit_c.toFixed(0)} °C
                      </span>
                    ) : null}
                  </div>
                  <div className="analysis-kpi">
                    <span className="analysis-kpi__label">Thermal Gradient ΔT</span>
                    <span className="analysis-kpi__value mono">
                      {result.delta_t_c === null || result.delta_t_c === undefined
                        ? EM_DASH
                        : `${result.delta_t_c.toFixed(1)} °C`}
                    </span>
                    {result.min_temp_c !== null && result.min_temp_c !== undefined ? (
                      <span className="analysis-kpi__meta mono-small">
                        min {result.min_temp_c.toFixed(1)} °C
                      </span>
                    ) : null}
                  </div>
                  <div className="analysis-kpi analysis-form__span">
                    <span className="analysis-kpi__label">Mesh</span>
                    <span className="analysis-kpi__value mono">{meshValue}</span>
                  </div>
                </div>
              ) : (result.analysis_type ?? mode) === 'fatigue' ? (
                <div className="analysis-kpis" aria-label="Fatigue results">
                  <div className="analysis-kpi">
                    <span className="analysis-kpi__label">Estimated Life</span>
                    <span className="analysis-kpi__value mono">
                      {formatCycles(result.estimated_cycles, result.infinite_life)}
                    </span>
                    {result.endurance_limit_mpa !== null &&
                    result.endurance_limit_mpa !== undefined ? (
                      <span className="analysis-kpi__meta mono-small">
                        Se = {result.endurance_limit_mpa.toFixed(1)} MPa
                      </span>
                    ) : null}
                  </div>
                  <div className="analysis-kpi">
                    <span className="analysis-kpi__label">Fatigue Safety Factor</span>
                    <span className="analysis-kpi__value mono">
                      {result.fatigue_safety_factor === null ||
                      result.fatigue_safety_factor === undefined
                        ? EM_DASH
                        : formatNumber(result.fatigue_safety_factor)}
                    </span>
                    <span className="analysis-kpi__meta mono-small">
                      vs target {formatNumber(result.target_safety_factor)}
                    </span>
                  </div>
                  <div className="analysis-kpi">
                    <span className="analysis-kpi__label">Peak Von Mises</span>
                    <span className="analysis-kpi__value mono">
                      {result.max_von_mises_mpa === null
                        ? EM_DASH
                        : `${formatNumber(result.max_von_mises_mpa)} MPa`}
                    </span>
                  </div>
                  <div className="analysis-kpi">
                    <span className="analysis-kpi__label">Mesh</span>
                    <span className="analysis-kpi__value mono">{meshValue}</span>
                  </div>
                </div>
              ) : (
                <div className="analysis-kpis" aria-label="FEA results">
                  <div className="analysis-kpi">
                    <span className="analysis-kpi__label">Peak Von Mises</span>
                    <span className="analysis-kpi__value mono">
                      {result.max_von_mises_mpa === null
                        ? EM_DASH
                        : `${formatNumber(result.max_von_mises_mpa)} MPa`}
                    </span>
                    {result.peak_location_mm ? (
                      <span className="analysis-kpi__meta mono-small">
                        @ [{result.peak_location_mm.map((v) => v.toFixed(1)).join(', ')}] mm
                      </span>
                    ) : null}
                  </div>
                  <div className="analysis-kpi">
                    <span className="analysis-kpi__label">Max Displacement</span>
                    <span className="analysis-kpi__value mono">
                      {formatDisplacementMm(result.max_displacement_mm)}
                    </span>
                  </div>
                  <div className="analysis-kpi">
                    <span className="analysis-kpi__label">Safety Factor</span>
                    <span className="analysis-kpi__value mono">
                      {result.safety_factor === null ? EM_DASH : formatNumber(result.safety_factor)}
                    </span>
                    <span className="analysis-kpi__meta mono-small">
                      vs target {formatNumber(result.target_safety_factor)}
                    </span>
                  </div>
                  <div className="analysis-kpi">
                    <span className="analysis-kpi__label">Mesh</span>
                    <span className="analysis-kpi__value mono">{meshValue}</span>
                  </div>
                </div>
              )}

              <p className="analysis-result__summary">{result.summary}</p>

              {/* Real backend per-stage execution breakdown */}
              {result.stages && result.stages.length > 0 ? (
                <div className="analysis-pipeline" aria-label="Solver execution trace">
                  <div className="analysis-pipeline__head">
                    <span>What ran in the background</span>
                    <span className="mono-small">{formatDuration(result.elapsed_ms)} total</span>
                  </div>
                  <ol className="analysis-pipeline__list">
                    {result.stages.map((stage) => (
                      <li key={stage.id} className="analysis-pipeline__step" data-state={stage.status}>
                        {stage.status === 'failed' ? (
                          <AlertTriangle size={13} className="analysis-pipeline__icon" aria-hidden="true" />
                        ) : stage.status === 'skipped' ? (
                          <Circle size={13} className="analysis-pipeline__icon" aria-hidden="true" />
                        ) : (
                          <CheckCircle2 size={13} className="analysis-pipeline__icon" aria-hidden="true" />
                        )}
                        <div>
                          <span>{stage.label}</span>
                          {stage.detail ? (
                            <span className="analysis-pipeline__detail mono-small">
                              {stage.detail}
                            </span>
                          ) : null}
                        </div>
                        <span className="analysis-pipeline__ms mono-small">
                          {stage.elapsed_ms} ms
                        </span>
                      </li>
                    ))}
                  </ol>
                </div>
              ) : null}

              {result.solver_log_excerpt ? (
                <details className="analysis-log-disclosure">
                  <summary>Solver log (Gmsh + CalculiX)</summary>
                  <pre className="analysis-log-pre">{result.solver_log_excerpt}</pre>
                </details>
              ) : null}

              <div className="analysis-result__block">
                <div className="panel-section-title">Warnings</div>
                {result.warnings.length === 0 ? (
                  <p className="analysis-result__muted">No warnings reported.</p>
                ) : (
                  <ul className="analysis-warnings">
                    {result.warnings.map((warning, index) => (
                      <li key={`${warning}-${index}`}>
                        <AlertTriangle size={13} strokeWidth={1.5} aria-hidden="true" />
                        <span>{warning}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {revisionPrompt !== null ? (
                <div className="analysis-result__fix">
                  <div className="analysis-repair-actions">
                    <Button
                      type="button"
                      variant="primary"
                      loading={repairRunning}
                      disabled={anyPipelineBusy}
                      leadingIcon={<Sparkles size={13} strokeWidth={1.6} aria-hidden="true" />}
                      onClick={() => void runAutoRepair(mode, revisionPrompt)}
                    >
                      Auto-Repair &amp; Re-Verify
                    </Button>
                    {onSendRevisionPrompt ? (
                      <Button
                        type="button"
                        variant="secondary"
                        leadingIcon={<Wrench size={13} strokeWidth={1.5} aria-hidden="true" />}
                        onClick={() => proposeFix(revisionPrompt)}
                      >
                        Propose CAD Fix in Chat
                      </Button>
                    ) : null}
                  </div>
                  <p className="analysis-result__fix-note">
                    Auto-Repair modifies CAD geometry, rebuilds, and re-runs {activeModeEntry.label}{' '}
                    verification automatically (up to {MAX_AUTO_REPAIR_ROUNDS} rounds) — or review
                    the draft first in Chat.
                  </p>
                </div>
              ) : null}

              {result.status === 'pass' ? (
                <div className="analysis-result__fix analysis-result__fix--pass">
                  <Button
                    variant="secondary"
                    size="sm"
                    leadingIcon={<CheckCircle2 size={13} strokeWidth={1.5} aria-hidden="true" />}
                    onClick={useFeaDataInChat}
                  >
                    Use FEA Data in Chat
                  </Button>
                  <p className="analysis-result__fix-note">
                    Attaches the measured FEA context to the chat draft so the next revision keeps
                    the same material, boundary conditions and safety factor target.
                  </p>
                </div>
              ) : null}
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
