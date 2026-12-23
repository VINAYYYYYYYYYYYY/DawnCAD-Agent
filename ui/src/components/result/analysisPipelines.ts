/**
 * Shared pipeline definitions, verification suite formatters, and closed-loop
 * Auto-Repair & Re-Verify helpers for all 6 Dawn CAD engineering analyses.
 */

import type { AnalysisRunResult, AnalysisType, BoundaryFace } from '../../api/analysis';
import type { ManufacturingScreen } from '../../api/design';
import { EM_DASH, formatCount, formatNumber } from '../../lib/format';

export type AnalysisTabMode = AnalysisType | 'dfm_mass';

export interface PipelineStepTemplate {
  id: string;
  label: string;
}

export const LIVE_PIPELINE_BY_MODE: Record<AnalysisTabMode, readonly PipelineStepTemplate[]> = {
  static_structural: [
    { id: 'step_load', label: 'Exporting STEP geometry' },
    { id: 'gmsh_mesh', label: 'Meshing 3D quadratic tetrahedra (Gmsh C3D10)' },
    { id: 'boundary_setup', label: 'Applying fixed face & force vector BCs' },
    { id: 'calculix_solve', label: 'Solving static equilibrium (*STATIC)' },
    { id: 'post_process', label: 'Extracting Von Mises stress contour & safety factor' },
  ],
  modal: [
    { id: 'step_load', label: 'Exporting STEP geometry' },
    { id: 'gmsh_mesh', label: 'Meshing 3D quadratic tetrahedra (Gmsh C3D10)' },
    { id: 'boundary_setup', label: 'Applying clamped support & material density' },
    { id: 'calculix_solve', label: 'Solving natural vibration eigenvalues (*FREQUENCY)' },
    { id: 'post_process', label: 'Extracting natural frequencies & Mode 1 shape' },
  ],
  buckling: [
    { id: 'step_load', label: 'Exporting STEP geometry' },
    { id: 'gmsh_mesh', label: 'Meshing 3D quadratic tetrahedra (Gmsh C3D10)' },
    { id: 'boundary_setup', label: 'Applying fixed face & buckling load path' },
    { id: 'calculix_solve', label: 'Solving linear buckling eigenvalues (*BUCKLE)' },
    { id: 'post_process', label: 'Computing buckling load factor (BLF) & buckled shape' },
  ],
  thermal: [
    { id: 'step_load', label: 'Exporting STEP geometry' },
    { id: 'gmsh_mesh', label: 'Meshing 3D quadratic tetrahedra (Gmsh C3D10)' },
    { id: 'boundary_setup', label: 'Applying heat-sink temperature & *CFLUX heat load' },
    { id: 'calculix_solve', label: 'Solving steady-state conduction (*HEAT TRANSFER)' },
    { id: 'post_process', label: 'Extracting peak °C, ΔT & 3D temperature contour' },
  ],
  fatigue: [
    { id: 'step_load', label: 'Exporting STEP geometry' },
    { id: 'gmsh_mesh', label: 'Meshing 3D quadratic tetrahedra (Gmsh C3D10)' },
    { id: 'boundary_setup', label: 'Applying cyclic load BCs & stress ratio (R)' },
    { id: 'calculix_solve', label: 'Solving peak cyclic stress (*STATIC)' },
    { id: 'post_process', label: 'Evaluating Goodman / Basquin S-N fatigue life' },
  ],
  dfm_mass: [
    { id: 'brep_load', label: 'Loading exact OCCT B-Rep solid' },
    { id: 'envelope_mass', label: 'Computing bounding envelope & material mass' },
    { id: 'cylinder_screen', label: 'Screening cylindrical faces against min drill Ø' },
  ],
};

export interface SuiteCheckRow {
  mode: AnalysisTabMode;
  label: string;
  state: 'pending' | 'running' | 'pass' | 'fail' | 'error';
  metric: string;
  elapsedMs: number | null;
}

export interface AutoRepairStep {
  id: string;
  label: string;
  status: 'done' | 'active' | 'failed';
  detail?: string | undefined;
}

export interface AutoRepairSummary {
  mode: AnalysisTabMode;
  outcome: 'pass' | 'fail';
  rounds: number;
  beforeMetric: string;
  afterMetric: string;
  repairedDesignId: string | null;
  note: string;
  steps: AutoRepairStep[];
}

export const MAX_AUTO_REPAIR_ROUNDS = 2;

export function formatCyclesShort(
  cycles: number | null | undefined,
  infinite: boolean | null | undefined,
): string {
  if (infinite) return 'Infinite (> 10⁷)';
  if (cycles === null || cycles === undefined) return EM_DASH;
  if (cycles >= 1_000_000) return `${(cycles / 1_000_000).toFixed(2)}M cycles`;
  if (cycles >= 1_000) return `${(cycles / 1_000).toFixed(1)}k cycles`;
  return `${formatCount(cycles)} cycles`;
}

export function headlineMetricForAnalysis(
  mode: AnalysisType,
  result: AnalysisRunResult,
): string {
  if (result.status === 'solver_unavailable') return 'Solver unavailable';
  if (result.status === 'error') return 'Solver error';
  if (mode === 'modal') {
    return result.natural_frequency_hz !== null && result.natural_frequency_hz !== undefined
      ? `Mode 1 = ${result.natural_frequency_hz.toFixed(1)} Hz`
      : EM_DASH;
  }
  if (mode === 'buckling') {
    if (result.buckling_load_factor === null || result.buckling_load_factor === undefined) {
      return EM_DASH;
    }
    const crit =
      result.critical_load_n !== null && result.critical_load_n !== undefined
        ? ` · ${formatNumber(result.critical_load_n)} N`
        : '';
    return `BLF ${result.buckling_load_factor.toFixed(2)}×${crit}`;
  }
  if (mode === 'thermal') {
    if (result.max_temp_c === null || result.max_temp_c === undefined) return EM_DASH;
    const dt =
      result.delta_t_c !== null && result.delta_t_c !== undefined
        ? ` · ΔT ${result.delta_t_c.toFixed(1)} °C`
        : '';
    return `${result.max_temp_c.toFixed(1)} °C${dt}`;
  }
  if (mode === 'fatigue') {
    const life = formatCyclesShort(result.estimated_cycles, result.infinite_life);
    const sf =
      result.fatigue_safety_factor !== null && result.fatigue_safety_factor !== undefined
        ? ` · SF ${result.fatigue_safety_factor.toFixed(2)}`
        : '';
    return `${life}${sf}`;
  }
  const stress =
    result.max_von_mises_mpa !== null ? `${result.max_von_mises_mpa.toFixed(1)} MPa` : EM_DASH;
  const sf = result.safety_factor !== null ? ` · SF ${result.safety_factor.toFixed(2)}` : '';
  return `${stress}${sf}`;
}

export function headlineMetricForDfm(
  screen: ManufacturingScreen,
  estimatedMassG: number | null,
): string {
  const mass =
    estimatedMassG === null
      ? ''
      : estimatedMassG >= 1000
        ? ` · ${(estimatedMassG / 1000).toFixed(2)} kg`
        : ` · ${estimatedMassG.toFixed(1)} g`;
  if (screen.faces_below_threshold === 0) {
    return `DFM OK (${screen.cylindrical_faces} cyl)${mass}`;
  }
  const smallest =
    screen.smallest_cylinder_diameter_mm !== null
      ? ` (min ${screen.smallest_cylinder_diameter_mm.toFixed(2)} mm)`
      : '';
  return `${screen.faces_below_threshold} < ${screen.diameter_threshold_mm} mm${smallest}`;
}

export function buildFailureRepairPrompt(
  mode: AnalysisTabMode,
  result: AnalysisRunResult | null,
  dfmResult: ManufacturingScreen | null,
  loadN: number,
  loadFace: BoundaryFace,
): string | null {
  if (mode === 'dfm_mass') {
    if (!dfmResult || dfmResult.faces_below_threshold === 0) return null;
    if (dfmResult.revision_prompt && dfmResult.revision_prompt.trim().length > 0) {
      return dfmResult.revision_prompt.trim();
    }
    const smallest =
      dfmResult.smallest_cylinder_diameter_mm !== null
        ? ` (smallest measured: ${dfmResult.smallest_cylinder_diameter_mm.toFixed(2)} mm)`
        : '';
    return `OCCT DFM screening flagged ${dfmResult.faces_below_threshold} cylindrical face(s) below the ${dfmResult.diameter_threshold_mm.toFixed(2)} mm minimum drill diameter${smallest}. Enlarge undersized holes or cylindrical features to at least ${dfmResult.diameter_threshold_mm.toFixed(2)} mm Ø while keeping the overall envelope and mating interfaces intact.`;
  }
  if (!result || result.status !== 'fail') return null;
  if (typeof result.revision_prompt === 'string' && result.revision_prompt.trim().length > 0) {
    return result.revision_prompt.trim();
  }
  const peak = result.peak_location_mm
    ? ` near [${result.peak_location_mm.map((v) => v.toFixed(1)).join(', ')}] mm`
    : '';
  if (mode === 'modal') {
    const f1 =
      result.natural_frequency_hz !== null && result.natural_frequency_hz !== undefined
        ? `${result.natural_frequency_hz.toFixed(1)} Hz`
        : 'below target';
    return `CalculiX modal analysis failed resonance margin on ${result.material} (Mode 1 = ${f1}). Increase stiffness-to-mass ratio by adding a stiffening rib, flange, or thicker root section to raise the first natural frequency while keeping mounting interfaces intact.`;
  }
  if (mode === 'buckling') {
    const blf =
      result.buckling_load_factor !== null && result.buckling_load_factor !== undefined
        ? `${result.buckling_load_factor.toFixed(2)}×`
        : 'below target';
    return `CalculiX linear buckling analysis failed on ${result.material} (BLF = ${blf} vs target ${result.target_safety_factor.toFixed(1)}× under ${loadN} N on ${loadFace}). Thicken the slender load-bearing web or add a perpendicular stiffening rib to increase buckling stiffness.`;
  }
  if (mode === 'thermal') {
    const peakC =
      result.max_temp_c !== null && result.max_temp_c !== undefined
        ? `${result.max_temp_c.toFixed(1)} °C`
        : 'above limit';
    const limitC =
      result.max_temp_limit_c !== null && result.max_temp_limit_c !== undefined
        ? `${result.max_temp_limit_c.toFixed(0)} °C`
        : 'the service limit';
    return `CalculiX steady-state thermal analysis exceeded ${limitC} on ${result.material} (peak ${peakC}${peak}). Increase conduction cross-section thickness between the heat-input and heat-sink faces or add heat-spreading geometry to bring peak temperature safely below ${limitC}.`;
  }
  if (mode === 'fatigue') {
    const sf =
      result.fatigue_safety_factor !== null && result.fatigue_safety_factor !== undefined
        ? result.fatigue_safety_factor.toFixed(2)
        : 'below target';
    return `CalculiX fatigue screening failed on ${result.material} (fatigue SF = ${sf} vs target ${result.target_safety_factor.toFixed(1)}, peak stress ${result.max_von_mises_mpa?.toFixed(1) ?? EM_DASH} MPa${peak}). Reduce stress concentration with thicker wall section, generous fillet, or gusset rib to achieve target cyclic life.`;
  }
  return `CalculiX static structural FEA failed on ${result.material} (peak Von Mises ${result.max_von_mises_mpa?.toFixed(1) ?? EM_DASH} MPa${peak}, SF = ${result.safety_factor?.toFixed(2) ?? EM_DASH} vs target ${result.target_safety_factor.toFixed(1)} under ${loadN} N on ${loadFace}). Thicken the load-bearing wall or add a gusset rib to meet SF >= ${result.target_safety_factor.toFixed(1)}.`;
}

/** Returns true when `candidate` is strictly better than `baseline` for the given analysis mode. */
export function isAnalysisBetter(
  mode: AnalysisType,
  baseline: AnalysisRunResult,
  candidate: AnalysisRunResult,
): boolean {
  if (candidate.passed && !baseline.passed) return true;
  if (!candidate.passed && baseline.passed) return false;
  if (mode === 'modal') {
    return (candidate.natural_frequency_hz ?? 0) > (baseline.natural_frequency_hz ?? 0);
  }
  if (mode === 'buckling') {
    return (candidate.buckling_load_factor ?? 0) > (baseline.buckling_load_factor ?? 0);
  }
  if (mode === 'thermal') {
    const a = baseline.max_temp_c ?? Number.POSITIVE_INFINITY;
    const b = candidate.max_temp_c ?? Number.POSITIVE_INFINITY;
    return b < a;
  }
  if (mode === 'fatigue') {
    return (candidate.fatigue_safety_factor ?? 0) > (baseline.fatigue_safety_factor ?? 0);
  }
  return (candidate.safety_factor ?? 0) > (baseline.safety_factor ?? 0);
}
