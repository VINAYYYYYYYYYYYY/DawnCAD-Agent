/**
 * Local multi-physics engineering analysis (CalculiX + Gmsh).
 *
 * `GET /api/studio/providers/analysis` probes the local executables;
 * `POST /api/studio/analyze` runs static structural, modal frequency,
 * linear buckling, steady-state thermal, or S-N fatigue analysis on a stored
 * design. Every response is validated before the UI renders it; unavailable
 * solvers stay unavailable and never receive invented numbers.
 */

import { BUDGETS, apiRequest } from './client';
import {
  ValidationError,
  asArray,
  asObject,
  optionalInteger,
  optionalNumber,
  optionalString,
  requireBoolean,
  requireInteger,
  requireNumber,
  requireString,
  stringArray,
  triple,
} from './validators';
import { isDesignId } from '../lib/ids';

export type AnalysisType =
  | 'static_structural'
  | 'modal'
  | 'buckling'
  | 'thermal'
  | 'fatigue';

export const ANALYSIS_TYPES: readonly AnalysisType[] = [
  'static_structural',
  'modal',
  'buckling',
  'thermal',
  'fatigue',
];

export interface AnalysisSolverRecord {
  id: string;
  name: string;
  available: boolean;
  version?: string | null | undefined;
  reason?: string | null | undefined;
  capabilities: string[];
}

export type BoundaryFace = 'min_x' | 'max_x' | 'min_y' | 'max_y' | 'min_z' | 'max_z';

export const BOUNDARY_FACES: readonly BoundaryFace[] = [
  'min_x',
  'max_x',
  'min_y',
  'max_y',
  'min_z',
  'max_z',
];

export interface AnalysisStageTrace {
  id: string;
  label: string;
  status: 'done' | 'failed' | 'skipped';
  elapsed_ms: number;
  detail: string;
}

export interface ModalModeRecord {
  mode: number;
  frequency_hz: number;
}

export interface AnalysisSurfaceField {
  field_name: string;
  unit: string;
  min_value: number;
  max_value: number;
  peak_location_mm: [number, number, number];
  positions: number[];
  indices: number[];
  values: number[];
  displacements?: number[] | null | undefined;
}

export interface AnalysisRunRequest {
  design_id: string;
  analysis_type?: AnalysisType | undefined;
  material: string;
  fixed_face: BoundaryFace;
  load_face: BoundaryFace;
  load_n: number;
  load_direction: [number, number, number];
  target_safety_factor: number;
  mesh_size_mm?: number | undefined;
  /** Modal: number of modes to extract (1-12). */
  num_modes?: number | undefined;
  /** Modal: optional operating excitation frequency (Hz) for resonance check. */
  operating_freq_hz?: number | undefined;
  /** Thermal: ambient / heat-sink temperature (°C) on fixed face. */
  ambient_temp_c?: number | undefined;
  /** Thermal: heat input (W) on load face. */
  heat_load_w?: number | undefined;
  /** Thermal: maximum allowed service temperature (°C). */
  max_temp_c?: number | undefined;
  /** Fatigue: stress ratio R = sigma_min / sigma_max (-1 reversed to 0.9). */
  stress_ratio_r?: number | undefined;
  /** Fatigue: target cyclic life (cycles). */
  target_cycles?: number | undefined;
}

export type AnalysisRunStatus = 'pass' | 'fail' | 'solver_unavailable' | 'error';

export interface AnalysisRunResult {
  solver: string;
  solver_version: string | null;
  design_id: string;
  analysis_type?: AnalysisType | undefined;
  material: string;
  status: AnalysisRunStatus;
  passed: boolean;
  target_safety_factor: number;
  max_von_mises_mpa: number | null;
  max_displacement_mm: number | null;
  safety_factor: number | null;
  yield_strength_mpa: number | null;
  node_count: number | null;
  element_count: number | null;
  elapsed_ms: number;
  summary: string;
  warnings: string[];
  revision_prompt?: string | null | undefined;
  stages?: AnalysisStageTrace[] | undefined;
  solver_log_excerpt?: string | null | undefined;
  peak_location_mm?: [number, number, number] | null | undefined;
  fixed_node_count?: number | null | undefined;
  load_node_count?: number | null | undefined;
  field?: AnalysisSurfaceField | null | undefined;
  /* Modal */
  modes?: ModalModeRecord[] | null | undefined;
  natural_frequency_hz?: number | null | undefined;
  /* Buckling */
  buckling_load_factor?: number | null | undefined;
  critical_load_n?: number | null | undefined;
  /* Thermal */
  min_temp_c?: number | null | undefined;
  max_temp_c?: number | null | undefined;
  delta_t_c?: number | null | undefined;
  max_temp_limit_c?: number | null | undefined;
  /* Fatigue */
  fatigue_safety_factor?: number | null | undefined;
  endurance_limit_mpa?: number | null | undefined;
  estimated_cycles?: number | null | undefined;
  infinite_life?: boolean | null | undefined;
}

const RUN_STATUSES: readonly AnalysisRunStatus[] = [
  'pass',
  'fail',
  'solver_unavailable',
  'error',
];

/** A static structural solve can wait on two 60 s solver stages. */
export const ANALYSIS_TIMEOUT_MS = 180_000;

function invalidRequest(message: string): never {
  throw new ValidationError('invalid_request', message);
}

function assertBoundaryFace(value: unknown, label: string): BoundaryFace {
  if (typeof value !== 'string' || !(BOUNDARY_FACES as readonly string[]).includes(value)) {
    return invalidRequest(`${label} must be one of ${BOUNDARY_FACES.join(', ')}`);
  }
  return value as BoundaryFace;
}

function parseSolverRecord(value: unknown, path: string): AnalysisSolverRecord {
  const record = asObject(value, path);
  const id = requireString(record, 'id', path);
  if (id.trim().length === 0) throw new ValidationError(`${path}.id`, 'expected a non-empty string');
  const name = requireString(record, 'name', path);
  if (name.trim().length === 0) {
    throw new ValidationError(`${path}.name`, 'expected a non-empty string');
  }
  return {
    id,
    name,
    available: requireBoolean(record, 'available', path),
    version: optionalString(record, 'version', path),
    reason: optionalString(record, 'reason', path),
    capabilities: stringArray(record['capabilities'], `${path}.capabilities`),
  };
}

export function parseAnalysisSolvers(value: unknown): AnalysisSolverRecord[] {
  const path = 'analysis_solvers';
  const record = asObject(value, path);
  return asArray(record['solvers'], `${path}.solvers`).map((entry, index) =>
    parseSolverRecord(entry, `${path}.solvers[${index}]`),
  );
}

function parseStatus(value: unknown, path: string): AnalysisRunStatus {
  if (typeof value !== 'string' || !(RUN_STATUSES as readonly string[]).includes(value)) {
    throw new ValidationError(path, `expected one of ${RUN_STATUSES.join(', ')}`);
  }
  return value as AnalysisRunStatus;
}

function parseOptionalAnalysisType(value: unknown): AnalysisType | undefined {
  if (typeof value !== 'string') return undefined;
  return (ANALYSIS_TYPES as readonly string[]).includes(value)
    ? (value as AnalysisType)
    : undefined;
}

function parseStages(value: unknown): AnalysisStageTrace[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const stages: AnalysisStageTrace[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec['id'] === 'string' ? rec['id'] : '';
    const label = typeof rec['label'] === 'string' ? rec['label'] : '';
    const rawStatus = rec['status'];
    const status =
      rawStatus === 'done' || rawStatus === 'failed' || rawStatus === 'skipped'
        ? rawStatus
        : 'done';
    const elapsed_ms =
      typeof rec['elapsed_ms'] === 'number' && Number.isFinite(rec['elapsed_ms'])
        ? Math.max(0, Math.round(rec['elapsed_ms']))
        : 0;
    const detail = typeof rec['detail'] === 'string' ? rec['detail'] : '';
    if (id && label) stages.push({ id, label, status, elapsed_ms, detail });
  }
  return stages.length > 0 ? stages : undefined;
}

function parseModes(value: unknown): ModalModeRecord[] | null {
  if (!Array.isArray(value)) return null;
  const modes: ModalModeRecord[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec['mode'] === 'number' &&
      Number.isFinite(rec['mode']) &&
      typeof rec['frequency_hz'] === 'number' &&
      Number.isFinite(rec['frequency_hz'])
    ) {
      modes.push({ mode: Math.round(rec['mode']), frequency_hz: rec['frequency_hz'] });
    }
  }
  return modes.length > 0 ? modes : null;
}

function parseNumberList(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const out: number[] = [];
  for (const v of value) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    out.push(v);
  }
  return out;
}

function parseOptionalTriple(value: unknown): [number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [a, b, c] = value;
  if (
    typeof a === 'number' && Number.isFinite(a) &&
    typeof b === 'number' && Number.isFinite(b) &&
    typeof c === 'number' && Number.isFinite(c)
  ) {
    return [a, b, c];
  }
  return null;
}

function parseSurfaceField(value: unknown): AnalysisSurfaceField | null {
  if (typeof value !== 'object' || value === null) return null;
  const rec = value as Record<string, unknown>;
  const field_name = typeof rec['field_name'] === 'string' ? rec['field_name'] : null;
  const unit = typeof rec['unit'] === 'string' ? rec['unit'] : '';
  const min_value = typeof rec['min_value'] === 'number' && Number.isFinite(rec['min_value']) ? rec['min_value'] : null;
  const max_value = typeof rec['max_value'] === 'number' && Number.isFinite(rec['max_value']) ? rec['max_value'] : null;
  const peak_location_mm = parseOptionalTriple(rec['peak_location_mm']);
  const positions = parseNumberList(rec['positions']);
  const indices = parseNumberList(rec['indices']);
  const values = parseNumberList(rec['values']);
  if (
    !field_name ||
    min_value === null ||
    max_value === null ||
    !peak_location_mm ||
    !positions ||
    !indices ||
    !values ||
    positions.length < 9 ||
    indices.length < 3 ||
    values.length * 3 !== positions.length
  ) {
    return null;
  }
  const displacements = parseNumberList(rec['displacements']);
  return {
    field_name,
    unit,
    min_value,
    max_value,
    peak_location_mm,
    positions,
    indices,
    values,
    ...(displacements && displacements.length === positions.length ? { displacements } : {}),
  };
}

export function parseAnalysisRunResult(value: unknown): AnalysisRunResult {
  const path = 'analysis';
  const record = asObject(value, path);
  const designId = requireString(record, 'design_id', path);
  if (!isDesignId(designId)) {
    throw new ValidationError(`${path}.design_id`, 'expected a sha256 design id');
  }
  const warnings = stringArray(record['warnings'], `${path}.warnings`);
  const nodeCount = optionalInteger(record, 'node_count', path);
  if (nodeCount !== null && nodeCount < 0) {
    throw new ValidationError(`${path}.node_count`, 'expected a non-negative integer');
  }
  const elementCount = optionalInteger(record, 'element_count', path);
  if (elementCount !== null && elementCount < 0) {
    throw new ValidationError(`${path}.element_count`, 'expected a non-negative integer');
  }
  const elapsedMs = requireInteger(record, 'elapsed_ms', path);
  if (elapsedMs < 0) {
    throw new ValidationError(`${path}.elapsed_ms`, 'expected a non-negative integer');
  }
  const analysisType = parseOptionalAnalysisType(record['analysis_type']);
  const stages = parseStages(record['stages']);
  const solverLog = optionalString(record, 'solver_log_excerpt', path);
  const peakLoc = parseOptionalTriple(record['peak_location_mm']);
  const fixedNodeCount = optionalInteger(record, 'fixed_node_count', path);
  const loadNodeCount = optionalInteger(record, 'load_node_count', path);
  const field = parseSurfaceField(record['field']);
  const modes = parseModes(record['modes']);
  const naturalFreq = optionalNumber(record, 'natural_frequency_hz', path);
  const blf = optionalNumber(record, 'buckling_load_factor', path);
  const critLoad = optionalNumber(record, 'critical_load_n', path);
  const minTemp = optionalNumber(record, 'min_temp_c', path);
  const maxTemp = optionalNumber(record, 'max_temp_c', path);
  const deltaT = optionalNumber(record, 'delta_t_c', path);
  const maxTempLimit = optionalNumber(record, 'max_temp_limit_c', path);
  const fatigueSf = optionalNumber(record, 'fatigue_safety_factor', path);
  const endurance = optionalNumber(record, 'endurance_limit_mpa', path);
  const estCycles = optionalInteger(record, 'estimated_cycles', path);
  const infiniteLife =
    typeof record['infinite_life'] === 'boolean' ? record['infinite_life'] : null;

  return {
    solver: requireString(record, 'solver', path),
    solver_version: optionalString(record, 'solver_version', path),
    design_id: designId,
    ...(analysisType !== undefined ? { analysis_type: analysisType } : {}),
    material: requireString(record, 'material', path),
    status: parseStatus(record['status'], `${path}.status`),
    passed: requireBoolean(record, 'passed', path),
    target_safety_factor: requireNumber(record, 'target_safety_factor', path),
    max_von_mises_mpa: optionalNumber(record, 'max_von_mises_mpa', path),
    max_displacement_mm: optionalNumber(record, 'max_displacement_mm', path),
    safety_factor: optionalNumber(record, 'safety_factor', path),
    yield_strength_mpa: optionalNumber(record, 'yield_strength_mpa', path),
    node_count: nodeCount,
    element_count: elementCount,
    elapsed_ms: elapsedMs,
    summary: requireString(record, 'summary', path),
    warnings,
    revision_prompt: optionalString(record, 'revision_prompt', path),
    ...(stages !== undefined ? { stages } : {}),
    ...(solverLog !== null ? { solver_log_excerpt: solverLog } : {}),
    ...(peakLoc !== null ? { peak_location_mm: peakLoc } : {}),
    ...(fixedNodeCount !== null ? { fixed_node_count: fixedNodeCount } : {}),
    ...(loadNodeCount !== null ? { load_node_count: loadNodeCount } : {}),
    ...(field !== null ? { field } : {}),
    ...(modes !== null ? { modes } : {}),
    ...(naturalFreq !== null ? { natural_frequency_hz: naturalFreq } : {}),
    ...(blf !== null ? { buckling_load_factor: blf } : {}),
    ...(critLoad !== null ? { critical_load_n: critLoad } : {}),
    ...(minTemp !== null ? { min_temp_c: minTemp } : {}),
    ...(maxTemp !== null ? { max_temp_c: maxTemp } : {}),
    ...(deltaT !== null ? { delta_t_c: deltaT } : {}),
    ...(maxTempLimit !== null ? { max_temp_limit_c: maxTempLimit } : {}),
    ...(fatigueSf !== null ? { fatigue_safety_factor: fatigueSf } : {}),
    ...(endurance !== null ? { endurance_limit_mpa: endurance } : {}),
    ...(estCycles !== null ? { estimated_cycles: estCycles } : {}),
    ...(infiniteLife !== null ? { infinite_life: infiniteLife } : {}),
  };
}

/** Validate and normalize one `POST /analyze` request before it is sent. */
export function assertAnalysisRunRequest(request: AnalysisRunRequest): AnalysisRunRequest {
  if (!request || typeof request !== 'object') invalidRequest('analysis request must be an object');
  if (!isDesignId(request.design_id)) {
    invalidRequest('design_id must be a 64-character sha256 design id');
  }
  const analysisType: AnalysisType = request.analysis_type ?? 'static_structural';
  if (!(ANALYSIS_TYPES as readonly string[]).includes(analysisType)) {
    invalidRequest(`analysis_type must be one of ${ANALYSIS_TYPES.join(', ')}`);
  }
  if (typeof request.material !== 'string' || request.material.trim().length === 0) {
    invalidRequest('material must be a non-empty string');
  }
  const fixedFace = assertBoundaryFace(request.fixed_face, 'fixed_face');
  const loadFace = assertBoundaryFace(request.load_face, 'load_face');
  if (analysisType !== 'modal' && fixedFace === loadFace) {
    invalidRequest('fixed_face and load_face must differ');
  }
  const needsForce =
    analysisType === 'static_structural' ||
    analysisType === 'buckling' ||
    analysisType === 'fatigue';
  if (
    needsForce &&
    (typeof request.load_n !== 'number' ||
      !Number.isFinite(request.load_n) ||
      request.load_n <= 0 ||
      request.load_n > 10_000_000)
  ) {
    invalidRequest('load_n must be a finite number greater than 0 and at most 10,000,000 N');
  }
  if (!Array.isArray(request.load_direction) || request.load_direction.length !== 3) {
    invalidRequest('load_direction must contain three finite numbers');
  }
  const direction = triple(request.load_direction, 'load_direction');
  if (needsForce && direction[0] === 0 && direction[1] === 0 && direction[2] === 0) {
    invalidRequest('load_direction must be non-zero');
  }
  if (
    typeof request.target_safety_factor !== 'number' ||
    !Number.isFinite(request.target_safety_factor) ||
    request.target_safety_factor < 0.5 ||
    request.target_safety_factor > 20
  ) {
    invalidRequest('target_safety_factor must be between 0.5 and 20');
  }
  const payload: AnalysisRunRequest = {
    design_id: request.design_id,
    ...(request.analysis_type !== undefined ? { analysis_type: analysisType } : {}),
    material: request.material,
    fixed_face: fixedFace,
    load_face: loadFace,
    load_n: request.load_n,
    load_direction: direction,
    target_safety_factor: request.target_safety_factor,
  };
  if (request.mesh_size_mm !== undefined) {
    if (
      typeof request.mesh_size_mm !== 'number' ||
      !Number.isFinite(request.mesh_size_mm) ||
      request.mesh_size_mm <= 0
    ) {
      invalidRequest('mesh_size_mm must be a finite positive number when provided');
    }
    payload.mesh_size_mm = request.mesh_size_mm;
  }
  if (request.num_modes !== undefined) payload.num_modes = Math.min(12, Math.max(1, Math.round(request.num_modes)));
  if (request.operating_freq_hz !== undefined && Number.isFinite(request.operating_freq_hz) && request.operating_freq_hz > 0) {
    payload.operating_freq_hz = request.operating_freq_hz;
  }
  if (request.ambient_temp_c !== undefined && Number.isFinite(request.ambient_temp_c)) {
    payload.ambient_temp_c = request.ambient_temp_c;
  }
  if (request.heat_load_w !== undefined && Number.isFinite(request.heat_load_w) && request.heat_load_w > 0) {
    payload.heat_load_w = request.heat_load_w;
  }
  if (request.max_temp_c !== undefined && Number.isFinite(request.max_temp_c)) {
    const ambient = payload.ambient_temp_c ?? 25;
    if (request.max_temp_c <= ambient) {
      invalidRequest('max_temp_c must be greater than ambient_temp_c');
    }
    payload.max_temp_c = request.max_temp_c;
  }
  if (request.stress_ratio_r !== undefined && Number.isFinite(request.stress_ratio_r)) {
    payload.stress_ratio_r = Math.min(0.9, Math.max(-1.0, request.stress_ratio_r));
  }
  if (request.target_cycles !== undefined && Number.isFinite(request.target_cycles) && request.target_cycles > 0) {
    payload.target_cycles = Math.round(request.target_cycles);
  }
  return payload;
}

/** `GET /providers/analysis`, the live local solver probe. */
export async function listAnalysisSolvers(
  signal?: AbortSignal | undefined,
): Promise<AnalysisSolverRecord[]> {
  return apiRequest('/api/studio/providers/analysis', {
    timeoutMs: BUDGETS.boot,
    parse: parseAnalysisSolvers,
    signal,
  });
}

/** `POST /analyze`, a real Gmsh + CalculiX static structural solve. */
export function runAnalysis(
  request: AnalysisRunRequest,
  signal?: AbortSignal | undefined,
): Promise<AnalysisRunResult> {
  const payload = assertAnalysisRunRequest(request);
  return apiRequest('/api/studio/analyze', {
    method: 'POST',
    body: payload,
    timeoutMs: ANALYSIS_TIMEOUT_MS,
    parse: parseAnalysisRunResult,
    signal,
  });
}
