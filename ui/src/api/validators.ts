/**
 * Runtime validators for every response the UI renders and every value it
 * sends (SPEC §10.5: validate responses before use, validate before sending).
 *
 * A `ValidationError` becomes a `malformed_response` API error for responses
 * and an `invalid_request` error for local values; the UI never half-renders a
 * payload that failed validation.
 */

import {
  DRAWING_VIEWS,
  EXPORT_FORMATS,
  MAX_FOCUS_LENGTH,
  MAX_HISTORY_MESSAGES,
  MAX_HISTORY_MESSAGE_LENGTH,
  MAX_HISTORY_TOTAL_LENGTH,
  MAX_MODEL_ID_LENGTH,
  MAX_PROMPT_LENGTH,
  isArtifactKind,
  isCadProviderId,
  isChatHistoryRole,
  isChatProviderId,
  isDesignId,
  isDrawingViewName,
  isExportFormat,
  isSectionPlane,
  unicodeLength,
} from '../lib/ids';
import type {
  ArtifactKind,
  CadProviderId,
  ChatProviderId,
  DrawingViewName,
  ExportFormat,
  SectionPlane,
} from '../lib/ids';
import type {
  AnalysisFeedbackContext,
  Bounds,
  CadProviderRecord,
  CalcField,
  CalcOutput,
  CalcResult,
  ChatHistoryMessage,
  ChatRequest,
  ChatResponse,
  ChatUsage,
  CheckValue,
  ChoiceOption,
  ClarificationDiagram,
  ClarificationQuestion,
  ClarificationSpec,
  CredentialSource,
  CredentialStatus,
  DatasheetContext,
  DesignArtifacts,
  DesignCheck,
  DesignMeasured,
  DesignResult,
  DesignView,
  DiagramCallout,
  DrawingPolyline,
  DrawingResponse,
  DrawingView,
  GeometryWorkerHealth,
  LengthField,
  NumericParam,
  ShaftSection,
  ShaftShoulder,
  HandoffRequest,
  HealthResponse,
  ImportResponse,
  ImportStepDatums,
  IntegrationRecord,
  JournalEvent,
  JournalPage,
  JournalVerify,
  ModelCatalog,
  ModelPricing,
  ModelRow,
  PreviewResponse,
  PrimitiveRequest,
  ProviderOption,
  ProviderRecord,
  ReferenceImageRecord,
  ReferenceImagesResponse,
  ReferenceStepContext,
  ReferenceStepCylinder,
  ReferenceStepPlane,
  SectionBounds2D,
  SectionLoop,
  SectionResponse,
  SettingsResponse,
  SilhouetteContext,
  WorkerState,
  DesignViewParts,
} from './types';

export class ValidationError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = 'ValidationError';
    this.path = path;
  }
}

function fail(path: string, message: string): never {
  throw new ValidationError(path, message);
}

export function asObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(path, 'expected an object');
  }
  return value as Record<string, unknown>;
}

export function asArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path, 'expected an array');
  return value;
}

function field(record: Record<string, unknown>, key: string, path: string): unknown {
  void path;
  return record[key];
}

export function requireString(
  record: Record<string, unknown>,
  key: string,
  path: string,
): string {
  const value = field(record, key, path);
  if (typeof value !== 'string') fail(`${path}.${key}`, 'expected a string');
  return value;
}

export function optionalString(
  record: Record<string, unknown>,
  key: string,
  path: string,
): string | null {
  const value = field(record, key, path);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail(`${path}.${key}`, 'expected a string or null');
  return value;
}

export function requireNumber(
  record: Record<string, unknown>,
  key: string,
  path: string,
): number {
  const value = field(record, key, path);
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(`${path}.${key}`, 'expected a finite number');
  }
  return value;
}

export function optionalNumber(
  record: Record<string, unknown>,
  key: string,
  path: string,
): number | null {
  const value = field(record, key, path);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(`${path}.${key}`, 'expected a finite number or null');
  }
  return value;
}

export function requireInteger(
  record: Record<string, unknown>,
  key: string,
  path: string,
): number {
  const value = requireNumber(record, key, path);
  if (!Number.isInteger(value)) fail(`${path}.${key}`, 'expected an integer');
  return value;
}

export function optionalInteger(
  record: Record<string, unknown>,
  key: string,
  path: string,
): number | null {
  const value = optionalNumber(record, key, path);
  if (value === null) return null;
  if (!Number.isInteger(value)) fail(`${path}.${key}`, 'expected an integer');
  return value;
}

export function requireBoolean(
  record: Record<string, unknown>,
  key: string,
  path: string,
): boolean {
  const value = field(record, key, path);
  if (typeof value !== 'boolean') fail(`${path}.${key}`, 'expected a boolean');
  return value;
}

export function optionalBoolean(
  record: Record<string, unknown>,
  key: string,
  path: string,
): boolean | null {
  const value = field(record, key, path);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') fail(`${path}.${key}`, 'expected a boolean or null');
  return value;
}

export function stringArray(value: unknown, path: string): string[] {
  return asArray(value, path).map((entry, index) => {
    if (typeof entry !== 'string') fail(`${path}[${index}]`, 'expected a string');
    return entry;
  });
}

export function numberArray(value: unknown, path: string): number[] {
  return asArray(value, path).map((entry, index) => {
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      fail(`${path}[${index}]`, 'expected a finite number');
    }
    return entry;
  });
}

export function indexArray(value: unknown, path: string): number[] {
  return asArray(value, path).map((entry, index) => {
    if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 0) {
      fail(`${path}[${index}]`, 'expected a non-negative integer');
    }
    return entry;
  });
}

export function triple(value: unknown, path: string): [number, number, number] {
  const entries = asArray(value, path);
  if (entries.length !== 3) fail(path, 'expected exactly three numbers');
  const [first, second, third] = entries;
  for (const entry of [first, second, third]) {
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      fail(path, 'expected exactly three finite numbers');
    }
  }
  return [first as number, second as number, third as number];
}

export function pair(value: unknown, path: string): [number, number] {
  const entries = asArray(value, path);
  if (entries.length !== 2) fail(path, 'expected exactly two numbers');
  const [first, second] = entries;
  if (
    typeof first !== 'number' ||
    !Number.isFinite(first) ||
    typeof second !== 'number' ||
    !Number.isFinite(second)
  ) {
    fail(path, 'expected exactly two finite numbers');
  }
  return [first, second];
}

export function optionalTriple(
  record: Record<string, unknown>,
  key: string,
  path: string,
): [number, number, number] | null {
  const value = field(record, key, path);
  return value === undefined || value === null ? null : triple(value, `${path}.${key}`);
}

export function bounds(value: unknown, path: string): Bounds {
  const record = asObject(value, path);
  return {
    min: triple(field(record, 'min', path), `${path}.min`),
    max: triple(field(record, 'max', path), `${path}.max`),
  };
}

export function optionalBounds(
  record: Record<string, unknown>,
  key: string,
  path: string,
): Bounds | null {
  const value = field(record, key, path);
  return value === undefined || value === null ? null : bounds(value, `${path}.${key}`);
}

function enumString<T extends string>(
  value: unknown,
  allowed: readonly T[],
  path: string,
): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    fail(path, `expected one of ${allowed.join(', ')}`);
  }
  return value as T;
}

const WORKER_STATES: readonly WorkerState[] = [
  'starting',
  'ready',
  'restarting',
  'stopped',
  'failed',
];

const CREDENTIAL_SOURCES: readonly CredentialSource[] = [
  'none',
  'environment',
  'stored',
];

const PROVIDER_KINDS = ['builtin', 'api_key', 'local'] as const;

const CHECK_STATUSES = ['passed', 'failed', 'not_reported'] as const;
const CALC_STATUSES = ['pass', 'caution', 'fail', 'info'] as const;

/* ------------------------------------------------------------------ health */

export function parseHealth(value: unknown): HealthResponse {
  const path = 'health';
  const record = asObject(value, path);
  const health: HealthResponse = {
    status: requireString(record, 'status', path),
    service: requireString(record, 'service', path),
    version: requireString(record, 'version', path),
    offline: requireBoolean(record, 'offline', path),
    step_available: requireBoolean(record, 'step_available', path),
    integrations: stringArray(field(record, 'integrations', path), `${path}.integrations`),
    providers: stringArray(field(record, 'providers', path), `${path}.providers`),
  };
  const budget = optionalInteger(record, 'design_turn_budget_seconds', path);
  const workspaceVersion = optionalInteger(record, 'workspace_api_version', path);
  if (workspaceVersion !== null) health.workspace_api_version = workspaceVersion;
  if (budget !== null) health.design_turn_budget_seconds = budget;
  const designAvailable = optionalBoolean(record, 'design_available', path);
  if (designAvailable !== null) health.design_available = designAvailable;
  const worker = field(record, 'geometry_worker', path);
  if (worker !== undefined && worker !== null) {
    health.geometry_worker = parseGeometryWorker(worker);
  }
  return health;
}

function parseGeometryWorker(value: unknown): GeometryWorkerHealth {
  const path = 'health.geometry_worker';
  const record = asObject(value, path);
  return {
    state: enumString(field(record, 'state', path), WORKER_STATES, `${path}.state`),
    version: optionalString(record, 'version', path),
    design_available: requireBoolean(record, 'design_available', path),
  };
}

/* ---------------------------------------------------------- integrations */

export function parseIntegrations(value: unknown): IntegrationRecord[] {
  const path = 'integrations';
  const record = asObject(value, path);
  return asArray(field(record, 'integrations', path), `${path}.integrations`).map(
    (entry, index) => {
      const rowPath = `${path}.integrations[${index}]`;
      const row = asObject(entry, rowPath);
      return {
        id: requireString(row, 'id', rowPath),
        name: requireString(row, 'name', rowPath),
        category: requireString(row, 'category', rowPath),
        platforms: stringArray(field(row, 'platforms', rowPath), `${rowPath}.platforms`),
        status: requireString(row, 'status', rowPath),
        capabilities: stringArray(
          field(row, 'capabilities', rowPath),
          `${rowPath}.capabilities`,
        ),
        notes: requireString(row, 'notes', rowPath),
      };
    },
  );
}

/* --------------------------------------------------------------- providers */

function parseProviderOption(value: unknown, path: string): ProviderOption {
  const record = asObject(value, path);
  return {
    name: requireString(record, 'name', path),
    label: requireString(record, 'label', path),
    value: optionalString(record, 'value', path),
    required: requireBoolean(record, 'required', path),
    placeholder: optionalString(record, 'placeholder', path),
  };
}

function parseProviderSource(
  record: Record<string, unknown>,
  path: string,
): ProviderRecord['source'] {
  const value = field(record, 'source', path);
  if (value === undefined || value === null) return null;
  if (value === 'environment' || value === 'stored') return value;
  return fail(`${path}.source`, 'expected environment, stored or null');
}

export function parseProviderRecord(value: unknown, path: string): ProviderRecord {
  const record = asObject(value, path);
  const provider: ProviderRecord = {
    id: requireString(record, 'id', path),
    name: requireString(record, 'name', path),
    kind: enumString(field(record, 'kind', path), PROVIDER_KINDS, `${path}.kind`),
    configured: requireBoolean(record, 'configured', path),
    notes: requireString(record, 'notes', path),
    available: optionalBoolean(record, 'available', path),
    reason: optionalString(record, 'reason', path),
    source: parseProviderSource(record, path),
    key_env: optionalString(record, 'key_env', path),
    key_url: optionalString(record, 'key_url', path),
    options: asArray(field(record, 'options', path), `${path}.options`).map((entry, index) =>
      parseProviderOption(entry, `${path}.options[${index}]`),
    ),
    default_model: optionalString(record, 'default_model', path),
    reasoning_supported: record['reasoning_supported'] === undefined ? false : requireBoolean(record, 'reasoning_supported', path),
  };
  return provider;
}

export function parseProviders(value: unknown): ProviderRecord[] {
  const path = 'providers';
  const record = asObject(value, path);
  return asArray(field(record, 'providers', path), `${path}.providers`).map((entry, index) =>
    parseProviderRecord(entry, `${path}.providers[${index}]`),
  );
}

export function parseCadProviders(value: unknown): CadProviderRecord[] {
  const path = 'cad_providers';
  const record = asObject(value, path);
  return asArray(field(record, 'providers', path), `${path}.providers`).map(
    (entry, index) => {
      const rowPath = `${path}.providers[${index}]`;
      const row = asObject(entry, rowPath);
      return {
        id: requireString(row, 'id', rowPath),
        name: requireString(row, 'name', rowPath),
        available: requireBoolean(row, 'available', rowPath),
        version: optionalString(row, 'version', rowPath),
        reason: optionalString(row, 'reason', rowPath),
        measured_by: requireString(row, 'measured_by', rowPath),
        mode: requireString(row, 'mode', rowPath),
      };
    },
  );
}

function parsePricing(value: unknown, path: string): ModelPricing {
  const record = asObject(value, path);
  return {
    prompt: requireNumber(record, 'prompt', path),
    completion: requireNumber(record, 'completion', path),
  };
}

export function parseModelCatalog(value: unknown): ModelCatalog {
  const path = 'model_catalog';
  const record = asObject(value, path);
  const catalog: ModelCatalog = {
    provider: requireString(record, 'provider', path),
    source: requireString(record, 'source', path),
    models: asArray(field(record, 'models', path), `${path}.models`).map((entry, index) => {
      const rowPath = `${path}.models[${index}]`;
      const row = asObject(entry, rowPath);
      const model: ModelRow = {
        id: requireString(row, 'id', rowPath),
        name: requireString(row, 'name', rowPath),
        free: requireBoolean(row, 'free', rowPath),
      };
      const contextLength = optionalInteger(row, 'context_length', rowPath);
      if (contextLength !== null) model.context_length = contextLength;
      const pricing = field(row, 'pricing', rowPath);
      if (pricing !== undefined && pricing !== null) {
        model.pricing = parsePricing(pricing, `${rowPath}.pricing`);
      }
      const supportsTools = optionalBoolean(row, 'supports_tools', rowPath);
      if (supportsTools !== null) model.supports_tools = supportsTools;
      return model;
    }),
  };
  const fetchedAt = optionalString(record, 'fetched_at', path);
  if (fetchedAt !== null) catalog.fetched_at = fetchedAt;
  const error = optionalString(record, 'error', path);
  if (error !== null) catalog.error = error;
  return catalog;
}

/* ---------------------------------------------------------------- settings */

export function parseSettings(value: unknown): SettingsResponse {
  const path = 'settings';
  const record = asObject(value, path);
  return {
    credentials: asArray(field(record, 'credentials', path), `${path}.credentials`).map(
      (entry, index) => {
        const rowPath = `${path}.credentials[${index}]`;
        const row = asObject(entry, rowPath);
        const credential: CredentialStatus = {
          provider: requireString(row, 'provider', rowPath),
          env_var: requireString(row, 'env_var', rowPath),
          configured: requireBoolean(row, 'configured', rowPath),
          source: enumString(
            field(row, 'source', rowPath),
            CREDENTIAL_SOURCES,
            `${rowPath}.source`,
          ),
        };
        return credential;
      },
    ),
    providers: asArray(field(record, 'providers', path), `${path}.providers`).map(
      (entry, index) => parseProviderRecord(entry, `${path}.providers[${index}]`),
    ),
    offline: requireBoolean(record, 'offline', path),
  };
}

/* ------------------------------------------------------------------ design */

export function parseCheckValue(value: unknown, path: string): CheckValue {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return pair(value, path);
  fail(path, 'expected a boolean, a number or a pair of numbers');
}

function parseMeasured(value: unknown): DesignMeasured {
  const path = 'design.measured';
  const record = asObject(value, path);
  return {
    volume_mm3: optionalNumber(record, 'volume_mm3', path),
    surface_area_mm2: optionalNumber(record, 'surface_area_mm2', path),
    centroid_mm: optionalTriple(record, 'centroid_mm', path),
    bounds: optionalBounds(record, 'bounds', path),
    size_mm: optionalTriple(record, 'size_mm', path),
    valid: optionalBoolean(record, 'valid', path),
    solid_count: optionalInteger(record, 'solid_count', path),
    mass_g: optionalNumber(record, 'mass_g', path),
  };
}

function parseCheck(value: unknown, path: string): DesignCheck {
  const record = asObject(value, path);
  const measured = field(record, 'measured', path);
  return {
    id: requireString(record, 'id', path),
    label: requireString(record, 'label', path),
    expected: parseCheckValue(field(record, 'expected', path), `${path}.expected`),
    measured:
      measured === undefined || measured === null
        ? null
        : parseCheckValue(measured, `${path}.measured`),
    tolerance: requireNumber(record, 'tolerance', path),
    unit: requireString(record, 'unit', path),
    passed: requireBoolean(record, 'passed', path),
    status: enumString(field(record, 'status', path), CHECK_STATUSES, `${path}.status`),
  };
}

function parseDesignView(value: unknown): DesignView {
  const path = 'design.view';
  const record = asObject(value, path);
  return {
    positions: numberArray(field(record, 'positions', path), `${path}.positions`),
    normals: numberArray(field(record, 'normals', path), `${path}.normals`),
    indices: indexArray(field(record, 'indices', path), `${path}.indices`),
    vertex_count: requireInteger(record, 'vertex_count', path),
    triangle_count: requireInteger(record, 'triangle_count', path),
    deflection_mm: requireNumber(record, 'deflection_mm', path),
    engine: requireString(record, 'engine', path),
    bounds: bounds(field(record, 'bounds', path), `${path}.bounds`),
    solids: requireInteger(record, 'solids', path),
    warnings: stringArray(field(record, 'warnings', path), `${path}.warnings`),
    ...viewParts(record, path),
  };
}

/** The optional part runs; a malformed value is dropped, never trusted. */
function viewParts(record: Record<string, unknown>, path: string): { parts?: DesignViewParts } {
  const raw = record['parts'];
  if (raw === undefined || raw === null) return {};
  const parts = asObject(raw, `${path}.parts`);
  const names = stringArray(field(parts, 'names', `${path}.parts`), `${path}.parts.names`);
  const runsValue = parts['runs'];
  if (!Array.isArray(runsValue)) return {};
  const runs: [number, number][] = [];
  for (const run of runsValue) {
    if (
      !Array.isArray(run) ||
      run.length !== 2 ||
      !Number.isInteger(run[0]) ||
      !Number.isInteger(run[1]) ||
      (run[0] as number) < -1 ||
      (run[0] as number) >= names.length ||
      (run[1] as number) < 1
    ) {
      return {};
    }
    runs.push([run[0] as number, run[1] as number]);
  }
  return { parts: { names, runs } };
}

function parseArtifacts(value: unknown): DesignArtifacts {
  const path = 'design.artifacts';
  const record = asObject(value, path);
  return {
    script_sha256: requireString(record, 'script_sha256', path),
    step_sha256: optionalString(record, 'step_sha256', path),
    native_sha256: optionalString(record, 'native_sha256', path),
    native_kind: optionalString(record, 'native_kind', path),
  };
}

export function parseDesignResult(value: unknown, path = 'design'): DesignResult {
  const record = asObject(value, path);
  const designId = requireString(record, 'design_id', path);
  if (!isDesignId(designId)) fail(`${path}.design_id`, 'expected a sha256 design id');
  const label = requireString(record, 'label', path);
  if (label.length === 0) fail(`${path}.label`, 'expected a non-empty label');
  return {
    design_id: designId,
    label,
    provider: requireString(record, 'provider', path),
    provider_version: optionalString(record, 'provider_version', path),
    measured_by: requireString(record, 'measured_by', path),
    script: asObject(field(record, 'script', path), `${path}.script`),
    measured: parseMeasured(field(record, 'measured', path)),
    checks: asArray(field(record, 'checks', path), `${path}.checks`).map((entry, index) =>
      parseCheck(entry, `${path}.checks[${index}]`),
    ),
    ...(record.fit === undefined ? {} : { fit: asArray(record.fit, `${path}.fit`).map((entry, index) => {
      const fitPath = `${path}.fit[${index}]`;
      const fit = asObject(entry, fitPath);
      const parts = stringArray(field(fit, 'parts', fitPath), `${fitPath}.parts`);
      if (parts.length !== 2) fail(`${fitPath}.parts`, 'expected two part names');
      return {
        kind: enumString(field(fit, 'kind', fitPath), ['overlap', 'tight_fit'] as const, `${fitPath}.kind`),
        parts: [parts[0]!, parts[1]!] as [string, string],
        ...(fit.region_mm === undefined ? {} : { region_mm: bounds(fit.region_mm, `${fitPath}.region_mm`) }),
        message: requireString(fit, 'message', fitPath),
      };
    }) }),
    verified: requireBoolean(record, 'verified', path),
    view: parseDesignView(field(record, 'view', path)),
    artifacts: parseArtifacts(field(record, 'artifacts', path)),
    journal_head: optionalString(record, 'journal_head', path),
    material: optionalString(record, 'material', path),
    tolerances: stringArray(field(record, 'tolerances', path), `${path}.tolerances`),
    declared_envelope: optionalBounds(record, 'declared_envelope', path),
    cached: requireBoolean(record, 'cached', path),
    warnings: stringArray(field(record, 'warnings', path), `${path}.warnings`),
    component_count: requireInteger(record, 'component_count', path),
    fused: requireBoolean(record, 'fused', path),
  };
}

/* ------------------------------------------------------------- datasheet */

const MAX_DATASHEET_FILENAME_LENGTH = 128;
const MAX_DATASHEET_PAGES = 10_000;
const MAX_DATASHEET_SPECS = 24;
const MAX_DATASHEET_SPEC_LENGTH = 240;
const MAX_DATASHEET_EXCERPT_LENGTH = 1_500;
const DATASHEET_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const DATASHEET_EXCERPT_CONTROL_CHARS = /[\u0000-\u0009\u000b-\u001f\u007f]/;

function parseDatasheetRecord(
  value: unknown,
  path: string,
  rejectUnknown: boolean,
): DatasheetContext {
  const record = asObject(value, path);
  if (rejectUnknown) {
    const known = new Set(['filename', 'page_count', 'specs', 'excerpt']);
    for (const key of Object.keys(record)) {
      if (!known.has(key)) fail(`${path}.${key}`, 'unknown field');
    }
  }
  const filename = requireString(record, 'filename', path);
  if (filename.trim().length === 0) {
    fail(`${path}.filename`, 'expected a non-empty string');
  }
  if (Array.from(filename).length > MAX_DATASHEET_FILENAME_LENGTH) {
    fail(`${path}.filename`, `expected at most ${MAX_DATASHEET_FILENAME_LENGTH} characters`);
  }
  if (DATASHEET_CONTROL_CHARS.test(filename)) {
    fail(`${path}.filename`, 'must not contain control characters');
  }
  let pageCount: number | null = null;
  const pageCountRaw = field(record, 'page_count', path);
  if (pageCountRaw !== undefined && pageCountRaw !== null) {
    if (
      typeof pageCountRaw !== 'number' ||
      !Number.isInteger(pageCountRaw) ||
      pageCountRaw < 0 ||
      pageCountRaw > MAX_DATASHEET_PAGES
    ) {
      fail(
        `${path}.page_count`,
        `expected an integer between 0 and ${MAX_DATASHEET_PAGES}`,
      );
    }
    pageCount = pageCountRaw;
  }
  const specsRaw = field(record, 'specs', path);
  if (!Array.isArray(specsRaw)) fail(`${path}.specs`, 'expected an array');
  if (specsRaw.length > MAX_DATASHEET_SPECS) {
    fail(`${path}.specs`, `expected at most ${MAX_DATASHEET_SPECS} specs`);
  }
  const specs = specsRaw.map((entry, index) => {
    const entryPath = `${path}.specs[${index}]`;
    if (typeof entry !== 'string') fail(entryPath, 'expected a string');
    if (Array.from(entry).length > MAX_DATASHEET_SPEC_LENGTH) {
      fail(entryPath, `expected at most ${MAX_DATASHEET_SPEC_LENGTH} characters`);
    }
    if (DATASHEET_CONTROL_CHARS.test(entry)) {
      fail(entryPath, 'must not contain control characters');
    }
    return entry;
  });
  let excerpt: string | null = null;
  const excerptRaw = field(record, 'excerpt', path);
  if (excerptRaw !== undefined && excerptRaw !== null) {
    if (typeof excerptRaw !== 'string') {
      fail(`${path}.excerpt`, 'expected a string or null');
    }
    if (Array.from(excerptRaw).length > MAX_DATASHEET_EXCERPT_LENGTH) {
      fail(`${path}.excerpt`, `expected at most ${MAX_DATASHEET_EXCERPT_LENGTH} characters`);
    }
    if (DATASHEET_EXCERPT_CONTROL_CHARS.test(excerptRaw)) {
      fail(`${path}.excerpt`, 'must not contain control characters other than newline');
    }
    excerpt = excerptRaw;
  }
  return {
    filename,
    ...(pageCount !== null ? { page_count: pageCount } : {}),
    specs,
    ...(excerpt !== null ? { excerpt } : {}),
  };
}

/** Parse the `POST /api/studio/datasheet` response payload. */
export function parseDatasheetContext(value: unknown): DatasheetContext {
  return parseDatasheetRecord(value, 'datasheet', false);
}

/** Validate an extracted PDF datasheet context before it is sent to chat. */
export function assertDatasheetContext(
  value: unknown,
  path = 'datasheet_context',
): DatasheetContext {
  return parseDatasheetRecord(value, path, true);
}

/* ------------------------------------------------ reference images / silhouette */

const SILHOUETTE_PLANES = ['XY', 'XZ', 'YZ'] as const;
const MAX_SILHOUETTE_FILENAME_LENGTH = 128;
const MIN_SILHOUETTE_DIMENSION_MM = 0.1;
const MAX_SILHOUETTE_DIMENSION_MM = 5_000;
const MIN_SILHOUETTE_POINTS = 3;
const MAX_SILHOUETTE_POINTS = 64;
const MAX_SILHOUETTE_COORDINATE_MM = 5_000;
const MIN_SILHOUETTE_EDGE_MM = 0.001;
const MIN_SILHOUETTE_AREA_MM2 = 0.001;
const SILHOUETTE_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const ALLOWED_WIKIMEDIA_IMAGE_PREFIX = 'https://upload.wikimedia.org/';

function isAllowedWikimediaThumbnailUrl(raw: string): boolean {
  if (raw.length === 0 || raw.length > 1024) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\s\\]/.test(raw)) return false;
  if (!raw.startsWith(ALLOWED_WIKIMEDIA_IMAGE_PREFIX)) return false;
  const rest = raw.slice(ALLOWED_WIKIMEDIA_IMAGE_PREFIX.length);
  if (!rest.startsWith('wikipedia/') || rest.includes('?') || rest.includes('#')) return false;
  const lower = rest.toLowerCase();
  if (lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c')) return false;
  if (rest.split('/').some((seg) => seg.length === 0 || seg === '.' || seg === '..')) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'upload.wikimedia.org' &&
      parsed.port === '' &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.search === '' &&
      parsed.hash === '' &&
      parsed.pathname.startsWith('/wikipedia/')
    );
  } catch {
    return false;
  }
}

/**
 * Validate one proxied Wikimedia reference image record. The thumbnail URL is
 * restricted to the same allowlist the backend proxy enforces.
 */
function parseReferenceImageRecord(value: unknown, path: string): ReferenceImageRecord {
  const record = asObject(value, path);
  const title = requireString(record, 'title', path);
  if (title.trim().length === 0) fail(`${path}.title`, 'expected a non-empty string');
  const thumb_url = requireString(record, 'thumb_url', path);
  if (!isAllowedWikimediaThumbnailUrl(thumb_url)) {
    fail(`${path}.thumb_url`, 'expected an upload.wikimedia.org URL');
  }
  const source_url = requireString(record, 'source_url', path);
  if (source_url.trim().length === 0) fail(`${path}.source_url`, 'expected a non-empty string');
  const width = requireInteger(record, 'width', path);
  if (width < 0) fail(`${path}.width`, 'expected a non-negative integer');
  const height = requireInteger(record, 'height', path);
  if (height < 0) fail(`${path}.height`, 'expected a non-negative integer');
  return { title, thumb_url, source_url, width, height };
}

/** Parse the `GET /api/studio/reference-images` response payload. */
export function parseReferenceImagesResponse(value: unknown): ReferenceImagesResponse {
  const path = 'reference_images';
  const record = asObject(value, path);
  const images = asArray(field(record, 'images', path), `${path}.images`).map(
    (entry, index) => parseReferenceImageRecord(entry, `${path}.images[${index}]`),
  );
  const response: ReferenceImagesResponse = { images };
  const offline = field(record, 'offline', path);
  if (offline !== undefined && offline !== null) {
    if (typeof offline !== 'boolean') fail(`${path}.offline`, 'expected a boolean or null');
    response.offline = offline;
  }
  return response;
}

/**
 * Validate a traced 2D silhouette polygon before it is sent to chat. Mirrors
 * the Rust `schemas.rs` bounds exactly: 3..=64 finite points within ±5000 mm,
 * consecutive vertices at least 0.001 mm apart, non-zero enclosed area, and
 * bounding dimensions in 0.1..=5000 mm.
 */
export function assertSilhouetteContext(
  value: unknown,
  path = 'silhouette_context',
): SilhouetteContext {
  const record = asObject(value, path);
  const known = new Set(['filename', 'plane', 'width_mm', 'height_mm', 'points']);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) fail(`${path}.${key}`, 'unknown field');
  }
  const rawFilename = field(record, 'filename', path);
  if (typeof rawFilename !== 'string') {
    fail(`${path}.filename`, 'expected a non-empty string');
  }
  const filename = rawFilename.trim();
  if (filename.length === 0) {
    fail(`${path}.filename`, 'expected a non-empty string');
  }
  if (Array.from(filename).length > MAX_SILHOUETTE_FILENAME_LENGTH) {
    fail(
      `${path}.filename`,
      `expected at most ${MAX_SILHOUETTE_FILENAME_LENGTH} characters`,
    );
  }
  if (SILHOUETTE_CONTROL_CHARS.test(filename)) {
    fail(`${path}.filename`, 'must not contain control characters');
  }
  const rawPlane = field(record, 'plane', path);
  if (typeof rawPlane !== 'string') {
    fail(`${path}.plane`, 'expected one of XY, XZ, YZ');
  }
  const plane = enumString(rawPlane.trim(), SILHOUETTE_PLANES, `${path}.plane`);
  const dimension = (key: 'width_mm' | 'height_mm'): number => {
    const raw = field(record, key, path);
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      fail(`${path}.${key}`, 'expected a finite number');
    }
    if (raw < MIN_SILHOUETTE_DIMENSION_MM || raw > MAX_SILHOUETTE_DIMENSION_MM) {
      fail(`${path}.${key}`, 'expected a finite number between 0.1 and 5000');
    }
    return raw;
  };
  const width_mm = dimension('width_mm');
  const height_mm = dimension('height_mm');
  const rawPoints = field(record, 'points', path);
  if (!Array.isArray(rawPoints)) fail(`${path}.points`, 'expected an array');
  if (rawPoints.length < MIN_SILHOUETTE_POINTS || rawPoints.length > MAX_SILHOUETTE_POINTS) {
    fail(
      `${path}.points`,
      `expected ${MIN_SILHOUETTE_POINTS} to ${MAX_SILHOUETTE_POINTS} points, not ${rawPoints.length}`,
    );
  }
  const points: [number, number][] = rawPoints.map((entry, index) => {
    const entryPath = `${path}.points[${index}]`;
    const point = pair(entry, entryPath);
    for (const coordinate of point) {
      if (Math.abs(coordinate) > MAX_SILHOUETTE_COORDINATE_MM) {
        fail(entryPath, 'expected coordinates within ±5000 mm');
      }
    }
    return point;
  });
  for (let index = 0; index < points.length; index += 1) {
    const here = points[index]!;
    const next = points[(index + 1) % points.length]!;
    if (
      Math.abs(here[0] - next[0]) < MIN_SILHOUETTE_EDGE_MM &&
      Math.abs(here[1] - next[1]) < MIN_SILHOUETTE_EDGE_MM
    ) {
      fail(
        `${path}.points`,
        'a polygon must not repeat a point; it closes itself, so leave out the first point at the end',
      );
    }
  }
  let twiceArea = 0;
  for (let index = 0; index < points.length; index += 1) {
    const [u0, v0] = points[index]!;
    const [u1, v1] = points[(index + 1) % points.length]!;
    twiceArea += u0 * v1 - u1 * v0;
  }
  if (Math.abs(twiceArea) / 2 < MIN_SILHOUETTE_AREA_MM2) {
    fail(`${path}.points`, 'a polygon must enclose an area');
  }
  return { filename, plane, width_mm, height_mm, points };
}

/* -------------------------------------------------------------------- chat */

export function parseUsage(value: unknown, path: string): ChatUsage | null {
  if (value === undefined || value === null) return null;
  const record = asObject(value, path);
  return {
    input_tokens: optionalInteger(record, 'input_tokens', path),
    output_tokens: optionalInteger(record, 'output_tokens', path),
  };
}

function parseDiagramCallout(value: unknown, path: string): DiagramCallout {
  const rec = asObject(value, path);
  return {
    id: requireString(rec, 'id', path),
    label: requireString(rec, 'label', path),
    x: requireNumber(rec, 'x', path),
    y: requireNumber(rec, 'y', path),
  };
}

function parseClarificationDiagram(value: unknown, path: string): ClarificationDiagram {
  const rec = asObject(value, path);
  const kind = requireString(rec, 'kind', path);
  if (kind === 'stepped_shaft') {
    const sections: ShaftSection[] = asArray(rec['sections'], `${path}.sections`).map((entry, idx) => {
      const p = `${path}.sections[${idx}]`;
      const row = asObject(entry, p);
      return {
        id: requireString(row, 'id', p),
        label: requireString(row, 'label', p),
        diameter_mm: requireNumber(row, 'diameter_mm', p),
        length_mm: optionalNumber(row, 'length_mm', p) ?? undefined,
        suggested_mm: optionalNumber(row, 'suggested_mm', p) ?? undefined,
      };
    });
    const shoulders: ShaftShoulder[] =
      rec['shoulders'] === undefined
        ? []
        : asArray(rec['shoulders'], `${path}.shoulders`).map((entry, idx) => {
            const p = `${path}.shoulders[${idx}]`;
            const row = asObject(entry, p);
            const betweenArr = asArray(row['between'], `${p}.between`);
            if (betweenArr.length !== 2 || typeof betweenArr[0] !== 'string' || typeof betweenArr[1] !== 'string') {
              fail(`${p}.between`, 'expected a pair of section ids');
            }
            return {
              id: requireString(row, 'id', p),
              between: [betweenArr[0], betweenArr[1]],
              label: requireString(row, 'label', p),
            };
          });
    return {
      kind: 'stepped_shaft',
      total_length_mm: optionalNumber(rec, 'total_length_mm', path) ?? undefined,
      sections,
      shoulders,
    };
  }
  if (kind === 'plate_bracket') {
    const callouts =
      rec['callouts'] === undefined
        ? []
        : asArray(rec['callouts'], `${path}.callouts`).map((entry, idx) =>
            parseDiagramCallout(entry, `${path}.callouts[${idx}]`),
          );
    return {
      kind: 'plate_bracket',
      width_mm: optionalNumber(rec, 'width_mm', path) ?? undefined,
      height_mm: optionalNumber(rec, 'height_mm', path) ?? undefined,
      depth_mm: optionalNumber(rec, 'depth_mm', path) ?? undefined,
      thickness_mm: optionalNumber(rec, 'thickness_mm', path) ?? undefined,
      callouts,
    };
  }
  if (kind === 'profile_2d') {
    const points = asArray(rec['points'], `${path}.points`).map((entry, idx) =>
      pair(entry, `${path}.points[${idx}]`),
    );
    const callouts =
      rec['callouts'] === undefined
        ? []
        : asArray(rec['callouts'], `${path}.callouts`).map((entry, idx) =>
            parseDiagramCallout(entry, `${path}.callouts[${idx}]`),
          );
    return {
      kind: 'profile_2d',
      plane: requireString(rec, 'plane', path),
      points,
      callouts,
    };
  }
  if (kind === 'options_only') {
    return { kind: 'options_only' };
  }
  return fail(`${path}.kind`, `unknown clarification diagram kind '${kind}'`);
}

function parseNumericParam(value: unknown, path: string): NumericParam {
  const rec = asObject(value, path);
  return {
    key: requireString(rec, 'key', path),
    label: requireString(rec, 'label', path),
    unit: requireString(rec, 'unit', path),
    default_value: requireNumber(rec, 'default_value', path),
    min: optionalNumber(rec, 'min', path) ?? undefined,
    max: optionalNumber(rec, 'max', path) ?? undefined,
    step: optionalNumber(rec, 'step', path) ?? undefined,
  };
}

function parseChoiceOption(value: unknown, path: string): ChoiceOption {
  const rec = asObject(value, path);
  return {
    id: requireString(rec, 'id', path),
    label: requireString(rec, 'label', path),
    detail: optionalString(rec, 'detail', path) ?? undefined,
    visual: optionalString(rec, 'visual', path) ?? undefined,
    recommended: rec['recommended'] === undefined ? undefined : requireBoolean(rec, 'recommended', path),
    params:
      rec['params'] === undefined
        ? undefined
        : asArray(rec['params'], `${path}.params`).map((entry, idx) =>
            parseNumericParam(entry, `${path}.params[${idx}]`),
          ),
  };
}

function parseClarificationQuestion(value: unknown, path: string): ClarificationQuestion {
  const rec = asObject(value, path);
  const kind = requireString(rec, 'kind', path);
  const id = requireString(rec, 'id', path);
  const label = requireString(rec, 'label', path);
  if (kind === 'split_length') {
    const fields: LengthField[] = asArray(rec['fields'], `${path}.fields`).map((entry, idx) => {
      const p = `${path}.fields[${idx}]`;
      const row = asObject(entry, p);
      return {
        key: requireString(row, 'key', p),
        label: requireString(row, 'label', p),
        diameter_mm: optionalNumber(row, 'diameter_mm', p) ?? undefined,
        value: optionalNumber(row, 'value', p) ?? undefined,
        suggested: optionalNumber(row, 'suggested', p) ?? undefined,
      };
    });
    return {
      kind: 'split_length',
      id,
      label,
      total_mm: requireNumber(rec, 'total_mm', path),
      fields,
    };
  }
  if (kind === 'single_choice' || kind === 'multi_choice') {
    return {
      kind,
      id,
      label,
      options: asArray(rec['options'], `${path}.options`).map((entry, idx) =>
        parseChoiceOption(entry, `${path}.options[${idx}]`),
      ),
    };
  }
  if (kind === 'number_field') {
    return {
      kind: 'number_field',
      id,
      label,
      unit: requireString(rec, 'unit', path),
      suggested: optionalNumber(rec, 'suggested', path) ?? undefined,
      min: optionalNumber(rec, 'min', path) ?? undefined,
      max: optionalNumber(rec, 'max', path) ?? undefined,
      callout_id: optionalString(rec, 'callout_id', path) ?? undefined,
    };
  }
  return fail(`${path}.kind`, `unknown clarification question kind '${kind}'`);
}

function parseClarification(value: unknown, path: string): ClarificationSpec {
  const rec = asObject(value, path);
  return {
    title: requireString(rec, 'title', path),
    summary: optionalString(rec, 'summary', path) ?? undefined,
    diagram: parseClarificationDiagram(field(rec, 'diagram', path), `${path}.diagram`),
    questions: asArray(field(rec, 'questions', path), `${path}.questions`).map((entry, idx) =>
      parseClarificationQuestion(entry, `${path}.questions[${idx}]`),
    ),
  };
}

function parseCalcField(value: unknown, path: string): CalcField {
  const record = asObject(value, path);
  return {
    label: requireString(record, 'label', path),
    value: requireString(record, 'value', path),
  };
}

function parseCalcOutput(value: unknown, path: string): CalcOutput {
  const record = asObject(value, path);
  const unit = optionalString(record, 'unit', path);
  return {
    label: requireString(record, 'label', path),
    value: requireString(record, 'value', path),
    ...(unit !== null ? { unit } : {}),
  };
}

export function parseCalcResult(value: unknown, path = 'calc'): CalcResult {
  const record = asObject(value, path);
  return {
    kind: requireString(record, 'kind', path),
    title: requireString(record, 'title', path),
    standard: requireString(record, 'standard', path),
    status: enumString(field(record, 'status', path), CALC_STATUSES, `${path}.status`),
    summary: requireString(record, 'summary', path),
    inputs: asArray(field(record, 'inputs', path), `${path}.inputs`).map((entry, index) =>
      parseCalcField(entry, `${path}.inputs[${index}]`),
    ),
    outputs: asArray(field(record, 'outputs', path), `${path}.outputs`).map((entry, index) =>
      parseCalcOutput(entry, `${path}.outputs[${index}]`),
    ),
    assumptions: stringArray(field(record, 'assumptions', path), `${path}.assumptions`),
    warnings: stringArray(field(record, 'warnings', path), `${path}.warnings`),
  };
}

export function parseChatResponse(value: unknown): ChatResponse {
  const path = 'chat';
  const record = asObject(value, path);
  const design = field(record, 'design', path);
  return {
    text: requireString(record, 'text', path),
    provider: requireString(record, 'provider', path),
    model: optionalString(record, 'model', path),
    offline: requireBoolean(record, 'offline', path),
    design:
      design === undefined || design === null
        ? null
        : parseDesignResult(design, `${path}.design`),
    usage: parseUsage(field(record, 'usage', path), `${path}.usage`),
    ...(record.missing_parts === undefined ? {} : { missing_parts: asArray(record.missing_parts, `${path}.missing_parts`).map((entry, index) => {
      const rowPath = `${path}.missing_parts[${index}]`;
      const row = asObject(entry, rowPath);
      const name = requireString(row, 'name', rowPath);
      const reason = requireString(row, 'reason', rowPath);
      if (!name.trim() || Array.from(name).length > 64 || !reason.trim() || Array.from(reason).length > 300) fail(rowPath, 'invalid missing part');
      return { name, reason };
    }) }),
    ...(record.suggestions === undefined ? {} : { suggestions: asArray(record.suggestions, `${path}.suggestions`).map((entry, index) => {
      const rowPath = `${path}.suggestions[${index}]`;
      const row = asObject(entry, rowPath);
      const source = requireString(row, 'source', rowPath);
      if (source !== 'fit' && source !== 'model') return fail(`${rowPath}.source`, 'expected fit or model');
      return { part: requireString(row, 'part', rowPath), change: requireString(row, 'change', rowPath), reason: requireString(row, 'reason', rowPath), source };
    }) }),
    ...(record.clarification === undefined || record.clarification === null
      ? {}
      : { clarification: parseClarification(record.clarification, `${path}.clarification`) }),
    ...(record.calculations === undefined || record.calculations === null
      ? {}
      : {
          calculations: asArray(record.calculations, `${path}.calculations`).map((entry, index) =>
            parseCalcResult(entry, `${path}.calculations[${index}]`),
          ),
        }),
  };
}

/* ----------------------------------------------------------------- drawing */

function parsePolyline(value: unknown, path: string): DrawingPolyline {
  const record = asObject(value, path);
  return {
    points: asArray(field(record, 'points', path), `${path}.points`).map((entry, index) =>
      pair(entry, `${path}.points[${index}]`),
    ),
    closed: requireBoolean(record, 'closed', path),
    point_count: requireInteger(record, 'point_count', path),
  };
}

export function parseDrawingResponse(value: unknown): DrawingResponse {
  const path = 'drawing';
  const record = asObject(value, path);
  const designId = requireString(record, 'design_id', path);
  if (!isDesignId(designId)) fail(`${path}.design_id`, 'expected a sha256 design id');
  return {
    design_id: designId,
    views: asArray(field(record, 'views', path), `${path}.views`).map((entry, index) => {
      const rowPath = `${path}.views[${index}]`;
      const row = asObject(entry, rowPath);
      const view: DrawingView = {
        name: requireString(row, 'name', rowPath),
        visible: asArray(field(row, 'visible', rowPath), `${rowPath}.visible`).map(
          (line, lineIndex) => parsePolyline(line, `${rowPath}.visible[${lineIndex}]`),
        ),
        hidden: asArray(field(row, 'hidden', rowPath), `${rowPath}.hidden`).map(
          (line, lineIndex) => parsePolyline(line, `${rowPath}.hidden[${lineIndex}]`),
        ),
        truncated: requireBoolean(row, 'truncated', rowPath),
        point_count: requireInteger(row, 'point_count', rowPath),
        polyline_count: requireInteger(row, 'polyline_count', rowPath),
      };
      return view;
    }),
    chord_tolerance_mm: requireNumber(record, 'chord_tolerance_mm', path),
    max_points: requireInteger(record, 'max_points', path),
    point_count: requireInteger(record, 'point_count', path),
  };
}

/* ----------------------------------------------------------------- section */

function parseSectionBounds(value: unknown, path: string): SectionBounds2D {
  const record = asObject(value, path);
  return {
    min_u: requireNumber(record, 'min_u', path),
    min_v: requireNumber(record, 'min_v', path),
    max_u: requireNumber(record, 'max_u', path),
    max_v: requireNumber(record, 'max_v', path),
    width: requireNumber(record, 'width', path),
    height: requireNumber(record, 'height', path),
    center_u: requireNumber(record, 'center_u', path),
    center_v: requireNumber(record, 'center_v', path),
  };
}

function parseSectionLoop(value: unknown, path: string): SectionLoop {
  const record = asObject(value, path);
  return {
    points: asArray(field(record, 'points', path), `${path}.points`).map((entry, index) =>
      pair(entry, `${path}.points[${index}]`),
    ),
    area_mm2: requireNumber(record, 'area_mm2', path),
    area_exact: requireBoolean(record, 'area_exact', path),
    outer: requireBoolean(record, 'outer', path),
    bounds: parseSectionBounds(field(record, 'bounds', path), `${path}.bounds`),
    centroid: pair(field(record, 'centroid', path), `${path}.centroid`),
    point_count: requireInteger(record, 'point_count', path),
  };
}

export function parseSectionResponse(value: unknown): SectionResponse {
  const path = 'section';
  const record = asObject(value, path);
  const designId = requireString(record, 'design_id', path);
  if (!isDesignId(designId)) fail(`${path}.design_id`, 'expected a sha256 design id');
  return {
    design_id: designId,
    plane: requireString(record, 'plane', path),
    offset_mm: requireNumber(record, 'offset_mm', path),
    loops: asArray(field(record, 'loops', path), `${path}.loops`).map((entry, index) =>
      parseSectionLoop(entry, `${path}.loops[${index}]`),
    ),
    area_mm2: requireNumber(record, 'area_mm2', path),
    area_exact: requireBoolean(record, 'area_exact', path),
    chord_tolerance_mm: requireNumber(record, 'chord_tolerance_mm', path),
    truncated: requireBoolean(record, 'truncated', path),
    outer_loop_count: requireInteger(record, 'outer_loop_count', path),
    inner_loop_count: requireInteger(record, 'inner_loop_count', path),
    point_count: requireInteger(record, 'point_count', path),
  };
}

/* ----------------------------------------------------------------- journal */

function parseJournalEvent(value: unknown, path: string): JournalEvent {
  const record = asObject(value, path);
  const payload = field(record, 'payload', path);
  return {
    sequence: requireInteger(record, 'sequence', path),
    event_type: requireString(record, 'event_type', path),
    aggregate_id: requireString(record, 'aggregate_id', path),
    payload:
      payload === undefined || payload === null
        ? null
        : asObject(payload, `${path}.payload`),
    digest: requireString(record, 'digest', path),
    occurred_at: requireString(record, 'occurred_at', path),
    previous_event_digest: requireString(record, 'previous_event_digest', path),
    event_digest: requireString(record, 'event_digest', path),
  };
}

export function parseJournalPage(value: unknown): JournalPage {
  const path = 'journal';
  const record = asObject(value, path);
  return {
    events: asArray(field(record, 'events', path), `${path}.events`).map((entry, index) =>
      parseJournalEvent(entry, `${path}.events[${index}]`),
    ),
    next_after: requireInteger(record, 'next_after', path),
    has_more: requireBoolean(record, 'has_more', path),
    limit: requireInteger(record, 'limit', path),
  };
}

export function parseJournalVerify(value: unknown): JournalVerify {
  const path = 'journal_verify';
  const record = asObject(value, path);
  return {
    ok: requireBoolean(record, 'ok', path),
    event_count: requireInteger(record, 'event_count', path),
    head_digest: optionalString(record, 'head_digest', path),
    first_bad_sequence: optionalInteger(record, 'first_bad_sequence', path),
  };
}

/* ------------------------------------------------------ import / preview */

export function parsePreviewResponse(value: unknown): PreviewResponse {
  const path = 'preview';
  const record = asObject(value, path);
  return {
    positions: numberArray(field(record, 'positions', path), `${path}.positions`),
    normals: numberArray(field(record, 'normals', path), `${path}.normals`),
    indices: indexArray(field(record, 'indices', path), `${path}.indices`),
    bounds: bounds(field(record, 'bounds', path), `${path}.bounds`),
    engine: requireString(record, 'engine', path),
    warnings: stringArray(field(record, 'warnings', path), `${path}.warnings`),
  };
}

const MAX_STEP_DATUM_CYLINDERS = 24;
const MAX_STEP_DATUM_PLANES = 12;
const MAX_STEP_DATUM_COORD_MM = 100_000;
const REFERENCE_STEP_CYLINDER_KEYS = new Set([
  'origin_mm',
  'axis',
  'diameter_mm',
  'length_mm',
  'is_hole',
]);
const REFERENCE_STEP_PLANE_KEYS = new Set(['origin_mm', 'normal', 'offset_mm', 'area_mm2']);

function boundedTriple(value: unknown, path: string): [number, number, number] {
  const vector = triple(value, path);
  for (let index = 0; index < 3; index += 1) {
    if (Math.abs(vector[index]!) > MAX_STEP_DATUM_COORD_MM) {
      fail(
        `${path}[${index}]`,
        `expected a number between -${MAX_STEP_DATUM_COORD_MM} and ${MAX_STEP_DATUM_COORD_MM}`,
      );
    }
  }
  return vector;
}

function nonZeroVector(value: unknown, path: string): [number, number, number] {
  const vector = boundedTriple(value, path);
  const normSq =
    vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2];
  if (!Number.isFinite(normSq) || normSq <= 0) {
    fail(path, 'expected a non-zero finite vector');
  }
  return vector;
}

function parseReferenceStepCylinder(
  value: unknown,
  path: string,
  rejectUnknown = false,
): ReferenceStepCylinder {
  const record = asObject(value, path);
  if (rejectUnknown) {
    for (const key of Object.keys(record)) {
      if (!REFERENCE_STEP_CYLINDER_KEYS.has(key)) fail(`${path}.${key}`, 'unknown field');
    }
  }
  const origin = boundedTriple(field(record, 'origin_mm', path), `${path}.origin_mm`);
  const axis = nonZeroVector(field(record, 'axis', path), `${path}.axis`);
  const diameter = requireNumber(record, 'diameter_mm', path);
  if (diameter <= 0 || diameter > 10_000) {
    fail(`${path}.diameter_mm`, 'expected a number greater than 0 and at most 10000');
  }
  const length = requireNumber(record, 'length_mm', path);
  if (length <= 0 || length > 100_000) {
    fail(`${path}.length_mm`, 'expected a number greater than 0 and at most 100000');
  }
  const isHole = requireBoolean(record, 'is_hole', path);
  return {
    origin_mm: origin,
    axis,
    diameter_mm: diameter,
    length_mm: length,
    is_hole: isHole,
  };
}

function parseReferenceStepPlane(
  value: unknown,
  path: string,
  rejectUnknown = false,
): ReferenceStepPlane {
  const record = asObject(value, path);
  if (rejectUnknown) {
    for (const key of Object.keys(record)) {
      if (!REFERENCE_STEP_PLANE_KEYS.has(key)) fail(`${path}.${key}`, 'unknown field');
    }
  }
  const origin = boundedTriple(field(record, 'origin_mm', path), `${path}.origin_mm`);
  const normal = nonZeroVector(field(record, 'normal', path), `${path}.normal`);
  const offset = requireNumber(record, 'offset_mm', path);
  if (Math.abs(offset) > MAX_STEP_DATUM_COORD_MM) {
    fail(
      `${path}.offset_mm`,
      `expected a number between -${MAX_STEP_DATUM_COORD_MM} and ${MAX_STEP_DATUM_COORD_MM}`,
    );
  }
  const area = requireNumber(record, 'area_mm2', path);
  if (area <= 0) fail(`${path}.area_mm2`, 'expected a number greater than 0');
  return {
    origin_mm: origin,
    normal,
    offset_mm: offset,
    area_mm2: area,
  };
}

function parseReferenceStepCylinders(
  value: unknown,
  path: string,
  rejectUnknown = false,
): ReferenceStepCylinder[] {
  if (!Array.isArray(value)) fail(path, 'expected an array');
  if (value.length > MAX_STEP_DATUM_CYLINDERS) {
    fail(path, `expected at most ${MAX_STEP_DATUM_CYLINDERS} cylinders`);
  }
  return value.map((entry, index) =>
    parseReferenceStepCylinder(entry, `${path}[${index}]`, rejectUnknown),
  );
}

function parseReferenceStepPlanes(
  value: unknown,
  path: string,
  rejectUnknown = false,
): ReferenceStepPlane[] {
  if (!Array.isArray(value)) fail(path, 'expected an array');
  if (value.length > MAX_STEP_DATUM_PLANES) {
    fail(path, `expected at most ${MAX_STEP_DATUM_PLANES} planes`);
  }
  return value.map((entry, index) =>
    parseReferenceStepPlane(entry, `${path}[${index}]`, rejectUnknown),
  );
}

function parseImportStepDatums(value: unknown, path: string): ImportStepDatums {
  const record = asObject(value, path);
  const cylindersRaw = field(record, 'cylinders', path);
  const planesRaw = field(record, 'planes', path);
  return {
    cylinders:
      cylindersRaw === undefined || cylindersRaw === null
        ? []
        : parseReferenceStepCylinders(cylindersRaw, `${path}.cylinders`),
    planes:
      planesRaw === undefined || planesRaw === null
        ? []
        : parseReferenceStepPlanes(planesRaw, `${path}.planes`),
  };
}

export function parseImportResponse(value: unknown): ImportResponse {
  const path = 'import';
  const record = asObject(value, path);
  const view = asObject(field(record, 'view', path), `${path}.view`);
  const digest = requireString(record, 'step_sha256', path);
  if (!isDesignId(digest)) fail(`${path}.step_sha256`, 'expected a sha256 digest');
  const minMm = optionalTriple(record, 'min_mm', path);
  const maxMm = optionalTriple(record, 'max_mm', path);
  const sizeMm = optionalTriple(record, 'size_mm', path);
  const datumsRaw = field(record, 'datums', path);
  const datums =
    datumsRaw === undefined || datumsRaw === null
      ? undefined
      : parseImportStepDatums(datumsRaw, `${path}.datums`);
  return {
    view: {
      positions: numberArray(field(view, 'positions', `${path}.view`), `${path}.view.positions`),
      normals: numberArray(field(view, 'normals', `${path}.view`), `${path}.view.normals`),
      indices: indexArray(field(view, 'indices', `${path}.view`), `${path}.view.indices`),
      bounds: bounds(field(view, 'bounds', `${path}.view`), `${path}.view.bounds`),
    },
    step_sha256: digest,
    solids: requireInteger(record, 'solids', path),
    valid: optionalBoolean(record, 'valid', path),
    volume_mm3: optionalNumber(record, 'volume_mm3', path),
    surface_area_mm2: optionalNumber(record, 'surface_area_mm2', path),
    centroid_mm: record['centroid_mm'] == null ? null : triple(record['centroid_mm'], `${path}.centroid_mm`),
    ...(minMm !== null ? { min_mm: minMm } : {}),
    ...(maxMm !== null ? { max_mm: maxMm } : {}),
    ...(sizeMm !== null ? { size_mm: sizeMm } : {}),
    ...(datums !== undefined ? { datums } : {}),
    warnings: stringArray(field(record, 'warnings', path), `${path}.warnings`),
  };
}

/* ------------------------------------------------- validate before sending */

function invalid(message: string): never {
  throw new ValidationError('invalid_request', message);
}

export function assertDesignId(value: string, label = 'design id'): string {
  if (!isDesignId(value)) invalid(`the ${label} is not a sha256 digest`);
  return value;
}

export function assertChatProvider(value: string): ChatProviderId {
  if (!isChatProviderId(value)) invalid(`unknown chat provider '${value}'`);
  return value;
}

export function assertCadProvider(value: string): CadProviderId {
  if (!isCadProviderId(value)) invalid(`unknown CAD provider '${value}'`);
  return value;
}

export function assertPlane(value: string): SectionPlane {
  if (!isSectionPlane(value)) invalid('the section plane must be XY, XZ or YZ');
  return value;
}

export function assertOffset(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || Math.abs(value) > 10_000) {
    invalid('the section offset must be finite and within ±10,000 mm');
  }
  return value;
}

export function assertViews(views: readonly string[] | undefined): DrawingViewName[] | undefined {
  if (views === undefined) return undefined;
  for (const view of views) {
    if (!isDrawingViewName(view)) {
      invalid(`unknown drawing view '${view}' (expected ${DRAWING_VIEWS.join(', ')})`);
    }
  }
  return views as DrawingViewName[];
}

export function assertArtifactKind(value: string): ArtifactKind {
  if (!isArtifactKind(value)) invalid(`unknown artifact kind '${value}'`);
  return value;
}

export function assertExportFormat(value: string): ExportFormat {
  if (!isExportFormat(value)) {
    invalid(`unknown export format '${value}' (expected ${EXPORT_FORMATS.join(', ')})`);
  }
  return value;
}

export function assertJournalAfter(value: number): number {
  if (!Number.isInteger(value) || value < 0) invalid('journal after must be an integer ≥ 0');
  return value;
}

export function assertJournalLimit(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 500) {
    invalid('journal limit must be an integer between 1 and 500');
  }
  return value;
}

export function assertPrompt(value: string): string {
  if (Array.from(value).length < 1 || Array.from(value).length > MAX_PROMPT_LENGTH) {
    invalid(`the prompt must be between 1 and ${MAX_PROMPT_LENGTH} characters`);
  }
  return value;
}

/**
 * The frozen additive history shape: at most 24 prior messages, each 1–4096
 * Unicode characters, and at most 32,768 in total. Entries are plain text and
 * never carry ids, roles beyond user/assistant, or extra fields.
 */
export function assertChatHistory(value: unknown): ChatHistoryMessage[] {
  if (!Array.isArray(value)) invalid('history must be an array');
  if (value.length > MAX_HISTORY_MESSAGES) {
    invalid(`history may contain at most ${MAX_HISTORY_MESSAGES} messages`);
  }
  let total = 0;
  return value.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      invalid(`history[${index}] must be an object`);
    }
    const record = entry as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key !== 'role' && key !== 'content') {
        invalid(`history[${index}] has an unknown field '${key}'`);
      }
    }
    const role = record['role'];
    if (!isChatHistoryRole(role)) {
      invalid(`history[${index}].role must be 'user' or 'assistant'`);
    }
    const content = record['content'];
    if (typeof content !== 'string') {
      invalid(`history[${index}].content must be a string`);
    }
    const length = unicodeLength(content);
    if (length < 1 || length > MAX_HISTORY_MESSAGE_LENGTH) {
      invalid(
        `history[${index}].content must be between 1 and ${MAX_HISTORY_MESSAGE_LENGTH} Unicode characters`,
      );
    }
    total += length;
    if (total > MAX_HISTORY_TOTAL_LENGTH) {
      invalid(`history may contain at most ${MAX_HISTORY_TOTAL_LENGTH} Unicode characters in total`);
    }
    return { role, content };
  });
}

/** Validate the optional OCCT-measured reference STEP context before sending. */
export function assertReferenceStep(value: unknown, path = 'reference_step'): ReferenceStepContext {
  const record = asObject(value, path);
  const known = new Set([
    'filename',
    'min_mm',
    'max_mm',
    'size_mm',
    'centroid_mm',
    'volume_mm3',
    'solids',
    'notes',
    'cylinders',
    'planes',
  ]);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) fail(`${path}.${key}`, 'unknown field');
  }
  const filename = record['filename'];
  if (typeof filename !== 'string') fail(`${path}.filename`, 'expected a non-empty string');
  const trimmedFilename = filename.trim();
  if (trimmedFilename.length === 0) fail(`${path}.filename`, 'expected a non-empty string');
  if (Array.from(trimmedFilename).length > 128) {
    fail(`${path}.filename`, 'expected at most 128 characters');
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(filename)) {
    fail(`${path}.filename`, 'must not contain control characters');
  }
  const coordinate = (
    entry: unknown,
    entryPath: string,
    nonNegative: boolean,
  ): [number, number, number] => {
    const parsed = triple(entry, entryPath);
    for (const value of parsed) {
      if (!Number.isFinite(value) || Math.abs(value) > 100_000) {
        fail(entryPath, 'expected finite coordinates within ±100,000 mm');
      }
      if (nonNegative && value < 0) fail(entryPath, 'expected non-negative numbers');
    }
    return parsed;
  };
  const min_mm = coordinate(record['min_mm'], `${path}.min_mm`, false);
  const max_mm = coordinate(record['max_mm'], `${path}.max_mm`, false);
  const size_mm = coordinate(record['size_mm'], `${path}.size_mm`, true);
  const solids = record['solids'];
  if (typeof solids !== 'number' || !Number.isInteger(solids) || solids < 0) {
    fail(`${path}.solids`, 'expected a non-negative integer');
  }
  if (solids > 100_000) fail(`${path}.solids`, 'expected at most 100000 solids');
  let centroid_mm: [number, number, number] | null | undefined;
  if (record['centroid_mm'] !== undefined) {
    const raw = record['centroid_mm'];
    centroid_mm = raw === null ? null : coordinate(raw, `${path}.centroid_mm`, false);
  }
  let volume_mm3: number | null | undefined;
  if (record['volume_mm3'] !== undefined) {
    const raw = record['volume_mm3'];
    if (raw === null) volume_mm3 = null;
    else if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
      fail(`${path}.volume_mm3`, 'expected a finite non-negative number');
    } else volume_mm3 = raw;
  }
  let notes: string | null | undefined;
  if (record['notes'] !== undefined) {
    const raw = record['notes'];
    if (raw === null) notes = null;
    else if (typeof raw !== 'string') fail(`${path}.notes`, 'expected a string or null');
    else {
      if (Array.from(raw.trim()).length > 512) {
        fail(`${path}.notes`, 'expected at most 512 characters');
      }
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(raw)) {
        fail(`${path}.notes`, 'must not contain control characters other than newline');
      }
      notes = raw;
    }
  }
  let cylinders: ReferenceStepCylinder[] | undefined;
  if (record['cylinders'] !== undefined) {
    cylinders = parseReferenceStepCylinders(record['cylinders'], `${path}.cylinders`, true);
  }
  let planes: ReferenceStepPlane[] | undefined;
  if (record['planes'] !== undefined) {
    planes = parseReferenceStepPlanes(record['planes'], `${path}.planes`, true);
  }
  return {
    filename,
    min_mm,
    max_mm,
    size_mm,
    solids,
    ...(centroid_mm !== undefined ? { centroid_mm } : {}),
    ...(volume_mm3 !== undefined ? { volume_mm3 } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(cylinders !== undefined ? { cylinders } : {}),
    ...(planes !== undefined ? { planes } : {}),
  };
}

const MAX_ANALYSIS_WARNINGS = 8;
const MAX_ANALYSIS_WARNING_LENGTH = 256;
const MAX_ANALYSIS_LABEL_LENGTH = 64;
const MAX_ANALYSIS_MESH_COUNT = 100_000_000;
const MAX_ANALYSIS_LOAD_N = 10_000_000;
const ANALYSIS_STATUSES = ['pass', 'fail'] as const;
const ANALYSIS_BOUNDARY_FACES = ['min_x', 'max_x', 'min_y', 'max_y', 'min_z', 'max_z'] as const;
const ANALYSIS_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Validate one measured FEA feedback context before it is sent to chat. */
export function assertAnalysisContext(
  value: unknown,
  path = 'analysis_context',
): AnalysisFeedbackContext {
  const record = asObject(value, path);
  const known = new Set([
    'design_id',
    'solver',
    'material',
    'fixed_face',
    'load_face',
    'load_n',
    'load_direction',
    'target_safety_factor',
    'status',
    'max_von_mises_mpa',
    'max_displacement_mm',
    'safety_factor',
    'yield_strength_mpa',
    'node_count',
    'element_count',
    'warnings',
  ]);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) fail(`${path}.${key}`, 'unknown field');
  }
  const designId = record['design_id'];
  if (typeof designId !== 'string' || !isDesignId(designId)) {
    fail(`${path}.design_id`, 'expected a sha256 design id');
  }
  const boundedLabel = (key: string): string => {
    const raw = record[key];
    if (typeof raw !== 'string') {
      fail(`${path}.${key}`, 'expected a non-empty string');
    }
    const trimmed = raw.trim();
    if (
      trimmed.length === 0 ||
      Array.from(trimmed).length > MAX_ANALYSIS_LABEL_LENGTH ||
      ANALYSIS_CONTROL_CHARS.test(trimmed)
    ) {
      fail(
        `${path}.${key}`,
        `expected a non-empty string up to ${MAX_ANALYSIS_LABEL_LENGTH} characters without control characters`,
      );
    }
    return trimmed;
  };
  const fixedFace = enumString(
    record['fixed_face'],
    ANALYSIS_BOUNDARY_FACES,
    `${path}.fixed_face`,
  );
  const loadFace = enumString(
    record['load_face'],
    ANALYSIS_BOUNDARY_FACES,
    `${path}.load_face`,
  );
  if (fixedFace === loadFace) {
    fail(`${path}.load_face`, 'fixed_face and load_face must differ');
  }
  const boundedNumber = (
    key: string,
    bounds: { exclusiveMin?: number; min?: number; max?: number },
  ): number => {
    const raw = record[key];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      fail(`${path}.${key}`, 'expected a finite number');
    }
    if (bounds.exclusiveMin !== undefined && raw <= bounds.exclusiveMin) {
      fail(`${path}.${key}`, `expected a number greater than ${bounds.exclusiveMin}`);
    }
    if (bounds.min !== undefined && raw < bounds.min) {
      fail(`${path}.${key}`, `expected a number at least ${bounds.min}`);
    }
    if (bounds.max !== undefined && raw > bounds.max) {
      fail(`${path}.${key}`, `expected a number at most ${bounds.max}`);
    }
    return raw;
  };
  const loadDirection = triple(record['load_direction'], `${path}.load_direction`);
  const dirNormSq =
    loadDirection[0] * loadDirection[0] +
    loadDirection[1] * loadDirection[1] +
    loadDirection[2] * loadDirection[2];
  if (!Number.isFinite(dirNormSq) || dirNormSq <= 0) {
    fail(`${path}.load_direction`, 'expected a non-zero finite vector');
  }
  let nodeCount: number | null | undefined;
  if (record['node_count'] !== undefined) {
    const raw = record['node_count'];
    if (raw === null) nodeCount = null;
    else if (
      typeof raw !== 'number' ||
      !Number.isInteger(raw) ||
      raw < 0 ||
      raw > MAX_ANALYSIS_MESH_COUNT
    ) {
      fail(`${path}.node_count`, `expected an integer in 0..${MAX_ANALYSIS_MESH_COUNT}`);
    } else nodeCount = raw;
  }
  let elementCount: number | null | undefined;
  if (record['element_count'] !== undefined) {
    const raw = record['element_count'];
    if (raw === null) elementCount = null;
    else if (
      typeof raw !== 'number' ||
      !Number.isInteger(raw) ||
      raw < 0 ||
      raw > MAX_ANALYSIS_MESH_COUNT
    ) {
      fail(`${path}.element_count`, `expected an integer in 0..${MAX_ANALYSIS_MESH_COUNT}`);
    } else elementCount = raw;
  }
  let warnings: string[] | undefined;
  if (record['warnings'] !== undefined) {
    const raw = record['warnings'];
    if (!Array.isArray(raw)) fail(`${path}.warnings`, 'expected an array');
    if (raw.length > MAX_ANALYSIS_WARNINGS) {
      fail(`${path}.warnings`, `expected at most ${MAX_ANALYSIS_WARNINGS} warnings`);
    }
    warnings = raw.map((entry, index) => {
      if (typeof entry !== 'string') {
        fail(`${path}.warnings[${index}]`, 'expected a string');
      }
      if (
        Array.from(entry).length > MAX_ANALYSIS_WARNING_LENGTH ||
        ANALYSIS_CONTROL_CHARS.test(entry)
      ) {
        fail(
          `${path}.warnings[${index}]`,
          `expected at most ${MAX_ANALYSIS_WARNING_LENGTH} characters without control characters`,
        );
      }
      return entry;
    });
  }
  return {
    design_id: designId,
    solver: boundedLabel('solver'),
    material: boundedLabel('material'),
    fixed_face: fixedFace,
    load_face: loadFace,
    load_n: boundedNumber('load_n', { exclusiveMin: 0, max: MAX_ANALYSIS_LOAD_N }),
    load_direction: loadDirection,
    target_safety_factor: boundedNumber('target_safety_factor', { min: 0.5, max: 20 }),
    status: enumString(record['status'], ANALYSIS_STATUSES, `${path}.status`),
    max_von_mises_mpa: boundedNumber('max_von_mises_mpa', { exclusiveMin: 0 }),
    max_displacement_mm: boundedNumber('max_displacement_mm', { min: 0 }),
    safety_factor: boundedNumber('safety_factor', { exclusiveMin: 0 }),
    yield_strength_mpa: boundedNumber('yield_strength_mpa', { exclusiveMin: 0 }),
    ...(nodeCount !== undefined ? { node_count: nodeCount } : {}),
    ...(elementCount !== undefined ? { element_count: elementCount } : {}),
    ...(warnings !== undefined ? { warnings } : {}),
  };
}

/** Validate and normalize one `POST /chat` request before it is sent. */
export function assertChatRequest(request: ChatRequest): ChatRequest {
  const allowed = new Set([
    'provider',
    'model',
    'prompt',
    'allow_remote',
    'conversation_id',
    'cad_provider',
    'base_design_id',
    'parts',
    'retry_parts',
    'focus',
    'history',
    'reasoning',
    'reference_step',
    'concept_mode',
    'analysis_context',
    'datasheet_context',
    'silhouette_context',
  ]);
  for (const key of Object.keys(request)) {
    if (!allowed.has(key)) invalid(`unknown chat request field '${key}'`);
  }
  if (typeof request.allow_remote !== 'boolean') {
    invalid('allow_remote must be a boolean');
  }
  const payload: ChatRequest = {
    provider: assertChatProvider(request.provider),
    prompt: assertPrompt(request.prompt),
    allow_remote: request.allow_remote,
  };
  if (request.reasoning !== undefined) {
    if (!['auto', 'off', 'low', 'medium', 'high'].includes(request.reasoning)) invalid('invalid reasoning effort');
    if (request.reasoning !== 'auto') payload.reasoning = request.reasoning;
  }
  if (request.model !== undefined) payload.model = assertModelId(request.model);
  if (request.conversation_id !== undefined) {
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(request.conversation_id)) {
      invalid('conversation_id must match ^[A-Za-z0-9._:-]{1,128}$');
    }
    payload.conversation_id = request.conversation_id;
  }
  if (request.cad_provider !== undefined) {
    payload.cad_provider = assertCadProvider(request.cad_provider);
  }
  if (request.base_design_id !== undefined) {
    payload.base_design_id = assertDesignId(request.base_design_id, 'base design id');
  }
  if (request.parts !== undefined) {
    if (!request.base_design_id || !Array.isArray(request.parts) || request.parts.length > 64 || request.parts.some (part => typeof part !== 'string' || !part.trim() || Array.from(part.trim()).length > 64)) invalid('parts require a base design and valid part names');
    payload.parts = request.parts.map((part) => part.trim());
  }
  if (request.retry_parts !== undefined) {
    if (!request.base_design_id || !request.cad_provider || !Array.isArray(request.retry_parts) || request.retry_parts.length < 1 || request.retry_parts.length > 64 || request.retry_parts.some((part) => typeof part !== 'string' || !part.trim() || Array.from(part.trim()).length > 64)) invalid('retry_parts require a base design, CAD provider and valid part names');
    payload.retry_parts = request.retry_parts.map((part) => part.trim());
  }
  const focus = assertFocus(request.focus);
  if (focus !== undefined) payload.focus = focus;
  if (request.history !== undefined) {
    const history = assertChatHistory(request.history);
    if (history.length > 0) payload.history = history;
  }
  if (request.reference_step !== undefined && request.reference_step !== null) {
    payload.reference_step = assertReferenceStep(request.reference_step);
  }
  if (request.concept_mode !== undefined) {
    if (typeof request.concept_mode !== 'boolean') {
      invalid('concept_mode must be a boolean');
    }
    payload.concept_mode = request.concept_mode;
  }
  if (request.analysis_context !== undefined && request.analysis_context !== null) {
    payload.analysis_context = assertAnalysisContext(request.analysis_context);
  }
  if (request.datasheet_context !== undefined && request.datasheet_context !== null) {
    payload.datasheet_context = assertDatasheetContext(request.datasheet_context);
  }
  if (request.silhouette_context !== undefined && request.silhouette_context !== null) {
    payload.silhouette_context = assertSilhouetteContext(request.silhouette_context);
  }
  return payload;
}

export function assertModelId(value: string): string {
  if (value.length > MAX_MODEL_ID_LENGTH) {
    invalid(`the model id must be at most ${MAX_MODEL_ID_LENGTH} characters`);
  }
  if (!/^[A-Za-z0-9._:/-]{1,256}$/.test(value)) {
    invalid('the model id contains a character the backend refuses');
  }
  return value;
}

export function assertFocus(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  const text = value.trim();
  if (text.length === 0) return undefined;
  if (text.length > MAX_FOCUS_LENGTH) {
    invalid(`the focus must be at most ${MAX_FOCUS_LENGTH} characters`);
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(text)) {
    invalid('the focus must not contain control characters other than newline');
  }
  return text;
}

export function assertPrimitive(request: PrimitiveRequest): PrimitiveRequest {
  if (request.kind !== 'box' && request.kind !== 'cylinder' && request.kind !== 'sphere') {
    invalid(`unknown primitive kind '${request.kind}'`);
  }
  return request;
}

export function assertHandoff(request: HandoffRequest): HandoffRequest {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(request.integration_id)) {
    invalid('the integration id is not valid');
  }
  assertPrimitive({ kind: request.kind });
  assertExportFormat(request.format);
  return request;
}
