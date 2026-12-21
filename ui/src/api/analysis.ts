/**
 * Local structural FEA (CalculiX + Gmsh).
 *
 * `GET /api/studio/providers/analysis` probes the local executables;
 * `POST /api/studio/analyze` runs a static structural solve for a stored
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

export interface AnalysisRunRequest {
  design_id: string;
  material: string;
  fixed_face: BoundaryFace;
  load_face: BoundaryFace;
  load_n: number;
  load_direction: [number, number, number];
  target_safety_factor: number;
  mesh_size_mm?: number | undefined;
}

export type AnalysisRunStatus = 'pass' | 'fail' | 'solver_unavailable' | 'error';

export interface AnalysisRunResult {
  solver: string;
  solver_version: string | null;
  design_id: string;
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
  return {
    solver: requireString(record, 'solver', path),
    solver_version: optionalString(record, 'solver_version', path),
    design_id: designId,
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
  };
}

/** Validate and normalize one `POST /analyze` request before it is sent. */
export function assertAnalysisRunRequest(request: AnalysisRunRequest): AnalysisRunRequest {
  if (!request || typeof request !== 'object') invalidRequest('analysis request must be an object');
  if (!isDesignId(request.design_id)) {
    invalidRequest('design_id must be a 64-character sha256 design id');
  }
  if (typeof request.material !== 'string' || request.material.trim().length === 0) {
    invalidRequest('material must be a non-empty string');
  }
  const fixedFace = assertBoundaryFace(request.fixed_face, 'fixed_face');
  const loadFace = assertBoundaryFace(request.load_face, 'load_face');
  if (fixedFace === loadFace) {
    invalidRequest('fixed_face and load_face must differ');
  }
  if (
    typeof request.load_n !== 'number' ||
    !Number.isFinite(request.load_n) ||
    request.load_n <= 0 ||
    request.load_n > 10_000_000
  ) {
    invalidRequest('load_n must be a finite number greater than 0 and at most 10,000,000 N');
  }
  if (!Array.isArray(request.load_direction) || request.load_direction.length !== 3) {
    invalidRequest('load_direction must contain three finite numbers');
  }
  const direction = triple(request.load_direction, 'load_direction');
  if (direction[0] === 0 && direction[1] === 0 && direction[2] === 0) {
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
