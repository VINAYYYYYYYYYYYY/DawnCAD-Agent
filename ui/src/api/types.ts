/**
 * The wire DTOs of the Studio routes (SPEC §10.6–§10.7, ADR-0012 and the Rust
 * `schemas.rs`). `null` always means "the backend did not report it".
 */

import type {
  ArtifactKind,
  ChatHistoryRole,
  DrawingViewName,
  ExportFormat,
  SectionPlane,
} from '../lib/ids';

export type WorkerState = 'starting' | 'ready' | 'restarting' | 'stopped' | 'failed';

export interface GeometryWorkerHealth {
  state: WorkerState;
  version: string | null;
  design_available: boolean;
}

export interface HealthResponse {
  workspace_api_version?: number;
  status: string;
  service: string;
  version: string;
  offline: boolean;
  /** Absent on an older backend: the client falls back to 70 minutes. */
  design_turn_budget_seconds?: number;
  step_available: boolean;
  /** Absent on an older backend: design features are hidden with one note. */
  design_available?: boolean;
  integrations: string[];
  providers: string[];
  geometry_worker?: GeometryWorkerHealth;
}

export interface IntegrationRecord {
  id: string;
  name: string;
  category: string;
  platforms: string[];
  status: string;
  capabilities: string[];
  notes: string;
}

export type ProviderKind = 'builtin' | 'api_key' | 'local';

/** Where a stored key came from; `null` on a provider means no key. */
export type ProviderSource = 'environment' | 'stored' | null;

export interface ProviderOption {
  name: string;
  label: string;
  value: string | null;
  required: boolean;
  placeholder: string | null;
}

export interface ProviderRecord {
  id: string;
  name: string;
  kind: ProviderKind;
  configured: boolean;
  notes: string;
  /** `null` means no probe reported availability — never "available". */
  available: boolean | null;
  reason: string | null;
  source: ProviderSource;
  /** The environment variable that can supply the key, when one exists. */
  key_env: string | null;
  /** Where the user can create a key, when the provider offers one. */
  key_url: string | null;
  /** Per-provider settings, e.g. Bedrock's region or Ollama's base URL. */
  options: ProviderOption[];
  /** A sensible model to use before/without a fetched catalogue. */
  default_model: string | null;
  reasoning_supported?: boolean;
}

export type CredentialSource = 'none' | 'environment' | 'stored';

export interface CredentialStatus {
  provider: string;
  env_var: string;
  configured: boolean;
  source: CredentialSource;
}

export interface SettingsResponse {
  credentials: CredentialStatus[];
  providers: ProviderRecord[];
  offline: boolean;
}

export interface ModelPricing {
  prompt: number;
  completion: number;
}

export interface ModelRow {
  id: string;
  name: string;
  context_length?: number;
  pricing?: ModelPricing;
  free: boolean;
  supports_tools?: boolean;
}

export interface ModelCatalog {
  provider: string;
  source: string;
  fetched_at?: string;
  models: ModelRow[];
  error?: string;
}

export interface CadProviderRecord {
  id: string;
  name: string;
  available: boolean;
  version: string | null;
  reason: string | null;
  measured_by: string;
  mode: string;
}

export type CheckValue = boolean | number | [number, number];

export interface ChatUsage {
  input_tokens: number | null;
  output_tokens: number | null;
}

export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

export interface DesignMeasured {
  volume_mm3: number | null;
  surface_area_mm2: number | null;
  centroid_mm: [number, number, number] | null;
  bounds: Bounds | null;
  size_mm: [number, number, number] | null;
  valid: boolean | null;
  solid_count: number | null;
  mass_g: number | null;
}

export interface DesignCheck {
  id: string;
  label: string;
  expected: CheckValue;
  measured: CheckValue | null;
  tolerance: number;
  unit: string;
  passed: boolean;
  status: 'passed' | 'failed' | 'not_reported';
}

export interface DesignView {
  positions: number[];
  normals: number[];
  indices: number[];
  vertex_count: number;
  triangle_count: number;
  deflection_mm: number;
  engine: string;
  bounds: Bounds;
  solids: number;
  warnings: string[];
  /**
   * Which part each run of triangles belongs to, for selection and highlight
   * only: `runs` is `[part index, triangle count]` in mesh order, with -1 for
   * triangles no part's analytic box holds. Absent for a single-part design.
   */
  parts?: DesignViewParts;
}

export interface DesignViewParts {
  names: string[];
  runs: [number, number][];
}

export interface DesignArtifacts {
  script_sha256: string;
  step_sha256: string | null;
  native_sha256: string | null;
  native_kind: string | null;
}

export interface FitResult {
  kind: 'overlap' | 'tight_fit';
  parts: [string, string];
  region_mm?: Bounds;
  message: string;
}

export interface DesignResult {
  design_id: string;
  label: string;
  provider: string;
  provider_version: string | null;
  measured_by: string;
  script: Record<string, unknown>;
  measured: DesignMeasured;
  checks: DesignCheck[];
  fit?: FitResult[];
  verified: boolean;
  view: DesignView;
  artifacts: DesignArtifacts;
  journal_head: string | null;
  material: string | null;
  tolerances: string[];
  declared_envelope: Bounds | null;
  cached: boolean;
  warnings: string[];
  component_count: number;
  fused: boolean;
}

/**
 * One prior completed message sent with a chat turn. `content` is plain text;
 * the current `prompt` is never repeated here.
 */
export interface ChatHistoryMessage {
  role: ChatHistoryRole;
  content: string;
}

export type ReasoningEffort = 'auto' | 'off' | 'low' | 'medium' | 'high';

export interface ReferenceStepCylinder {
  origin_mm: [number, number, number];
  axis: [number, number, number];
  diameter_mm: number;
  length_mm: number;
  is_hole: boolean;
}

export interface ReferenceStepPlane {
  origin_mm: [number, number, number];
  normal: [number, number, number];
  offset_mm: number;
  area_mm2: number;
}

export interface ImportStepDatums {
  cylinders: ReferenceStepCylinder[];
  planes: ReferenceStepPlane[];
}

export interface ReferenceStepContext {
  filename: string;
  min_mm: [number, number, number];
  max_mm: [number, number, number];
  size_mm: [number, number, number];
  centroid_mm?: [number, number, number] | null | undefined;
  volume_mm3?: number | null | undefined;
  solids: number;
  notes?: string | null | undefined;
  cylinders?: ReferenceStepCylinder[] | undefined;
  planes?: ReferenceStepPlane[] | undefined;
}

/** Measured CalculiX + Gmsh FEA feedback attached to a chat turn. */
export interface AnalysisFeedbackContext {
  design_id: string;
  solver: string;
  material: string;
  fixed_face: string;
  load_face: string;
  load_n: number;
  load_direction: [number, number, number];
  target_safety_factor: number;
  status: string; // "pass" | "fail"
  max_von_mises_mpa: number;
  max_displacement_mm: number;
  safety_factor: number;
  yield_strength_mpa: number;
  node_count?: number | null | undefined;
  element_count?: number | null | undefined;
  warnings?: string[] | undefined;
}

/** Extracted engineering spec lines from an attached local PDF datasheet. */
export interface DatasheetContext {
  filename: string;
  page_count?: number | null | undefined;
  specs: string[];
  excerpt?: string | null | undefined;
}

/** The sketch planes a traced 2D silhouette profile can live on. */
export type SketchPlane = 'XY' | 'XZ' | 'YZ';

/**
 * A traced 2D silhouette polygon attached to a chat turn. Matches the Rust
 * `SilhouetteContext` in `schemas.rs` 1:1.
 */
export interface SilhouetteContext {
  filename: string;
  plane: SketchPlane;
  width_mm: number;
  height_mm: number;
  points: [number, number][];
}

/** One free Wikimedia reference image record returned by the studio route. */
export interface ReferenceImageRecord {
  title: string;
  thumb_url: string;
  source_url: string;
  width: number;
  height: number;
}

export interface ReferenceImagesResponse {
  images: ReferenceImageRecord[];
  offline?: boolean;
}

export interface ChatRequest {
  reasoning?: ReasoningEffort;
  provider: string;
  model?: string;
  prompt: string;
  allow_remote: boolean;
  /** The conversation this turn belongs to (the OpenCode session header). */
  conversation_id?: string;
  cad_provider?: string;
  base_design_id?: string;
  parts?: string[];
  retry_parts?: string[];
  focus?: string;
  /** Optional bounded suffix of completed exchanges from this conversation. */
  history?: ChatHistoryMessage[];
  /** Optional OCCT-measured geometry of an imported reference STEP part. */
  reference_step?: ReferenceStepContext | undefined;
  /** Opt-in concept mode; omitted when off so strict-mode requests are unchanged. */
  concept_mode?: boolean | undefined;
  /** Measured CalculiX + Gmsh FEA feedback for this turn, when attached. */
  analysis_context?: AnalysisFeedbackContext | undefined;
  /** Specs extracted from an attached local PDF datasheet, when present. */
  datasheet_context?: DatasheetContext | undefined;
  /** Traced 2D silhouette polygon attached to this turn, when present. */
  silhouette_context?: SilhouetteContext | undefined;
}

export interface Suggestion { part: string; change: string; reason: string; source: 'fit' | 'model' }

export interface MissingPart { name: string; reason: string }

export interface ShaftSection {
  id: string;
  label: string;
  diameter_mm: number;
  length_mm?: number | undefined;
  suggested_mm?: number | undefined;
}

export interface ShaftShoulder {
  id: string;
  between: [string, string];
  label: string;
}

export interface DiagramCallout {
  id: string;
  label: string;
  x: number;
  y: number;
}

export type ClarificationDiagram =
  | {
      kind: 'stepped_shaft';
      total_length_mm?: number | undefined;
      sections: ShaftSection[];
      shoulders: ShaftShoulder[];
    }
  | {
      kind: 'plate_bracket';
      width_mm?: number | undefined;
      height_mm?: number | undefined;
      depth_mm?: number | undefined;
      thickness_mm?: number | undefined;
      callouts: DiagramCallout[];
    }
  | {
      kind: 'profile_2d';
      plane: string;
      points: [number, number][];
      callouts: DiagramCallout[];
    }
  | { kind: 'options_only' };

export interface LengthField {
  key: string;
  label: string;
  diameter_mm?: number | undefined;
  value?: number | undefined;
  suggested?: number | undefined;
}

export interface NumericParam {
  key: string;
  label: string;
  unit: string;
  default_value: number;
  min?: number | undefined;
  max?: number | undefined;
  step?: number | undefined;
}

export interface ChoiceOption {
  id: string;
  label: string;
  detail?: string | undefined;
  visual?: string | undefined;
  recommended?: boolean | undefined;
  params?: NumericParam[] | undefined;
}

export type ClarificationQuestion =
  | {
      kind: 'split_length';
      id: string;
      label: string;
      total_mm: number;
      fields: LengthField[];
    }
  | {
      kind: 'single_choice';
      id: string;
      label: string;
      options: ChoiceOption[];
    }
  | {
      kind: 'multi_choice';
      id: string;
      label: string;
      options: ChoiceOption[];
    }
  | {
      kind: 'number_field';
      id: string;
      label: string;
      unit: string;
      suggested?: number | undefined;
      min?: number | undefined;
      max?: number | undefined;
      callout_id?: string | undefined;
    };

export interface ClarificationSpec {
  title: string;
  summary?: string | undefined;
  diagram: ClarificationDiagram;
  questions: ClarificationQuestion[];
}

export type CalcStatus = 'pass' | 'caution' | 'fail' | 'info';

export interface CalcField {
  label: string;
  value: string;
}

export interface CalcOutput {
  label: string;
  value: string;
  unit?: string | undefined;
}

export interface CalcResult {
  kind: string;
  title: string;
  standard: string;
  status: CalcStatus;
  summary: string;
  inputs: CalcField[];
  outputs: CalcOutput[];
  assumptions: string[];
  warnings: string[];
}

export type CalcRequest =
  | { kind: 'iso_fit'; nominal_mm: number; hole_class: string; shaft_class: string }
  | { kind: 'bolt_clearance'; metric_size: string; fit?: 'fine' | 'medium' | 'coarse' }
  | {
      kind: 'beam_bending';
      support: 'cantilever' | 'simply_supported';
      load_n: number;
      length_mm: number;
      width_mm: number;
      thickness_mm: number;
      material?: string;
    }
  | {
      kind: 'shaft_torsion';
      torque_nm: number;
      diameter_mm: number;
      length_mm?: number;
      material?: string;
    }
  | { kind: 'material_lookup'; material: string };

export interface ChatResponse {
  text: string;
  provider: string;
  model: string | null;
  offline: boolean;
  suggestions?: Suggestion[];
  missing_parts?: MissingPart[];
  clarification?: ClarificationSpec;
  design: DesignResult | null;
  usage: ChatUsage | null;
  calculations?: CalcResult[];
}

export interface DrawingPolyline {
  points: [number, number][];
  closed: boolean;
  point_count: number;
}

export interface DrawingView {
  name: string;
  visible: DrawingPolyline[];
  hidden: DrawingPolyline[];
  truncated: boolean;
  point_count: number;
  polyline_count: number;
}

export interface DrawingResponse {
  design_id: string;
  views: DrawingView[];
  chord_tolerance_mm: number;
  max_points: number;
  point_count: number;
}

export interface SectionBounds2D {
  min_u: number;
  min_v: number;
  max_u: number;
  max_v: number;
  width: number;
  height: number;
  center_u: number;
  center_v: number;
}

export interface SectionLoop {
  points: [number, number][];
  area_mm2: number;
  area_exact: boolean;
  outer: boolean;
  bounds: SectionBounds2D;
  centroid: [number, number];
  point_count: number;
}

export interface SectionResponse {
  design_id: string;
  plane: SectionPlane | string;
  offset_mm: number;
  loops: SectionLoop[];
  area_mm2: number;
  area_exact: boolean;
  chord_tolerance_mm: number;
  truncated: boolean;
  outer_loop_count: number;
  inner_loop_count: number;
  point_count: number;
}

export interface JournalEvent {
  sequence: number;
  event_type: string;
  aggregate_id: string;
  payload: Record<string, unknown> | null;
  digest: string;
  occurred_at: string;
  previous_event_digest: string;
  event_digest: string;
}

export interface JournalPage {
  events: JournalEvent[];
  next_after: number;
  has_more: boolean;
  limit: number;
}

export interface JournalVerify {
  ok: boolean;
  event_count: number;
  head_digest: string | null;
  first_bad_sequence: number | null;
}

export interface ImportView {
  positions: number[];
  normals: number[];
  indices: number[];
  bounds: Bounds;
}

export interface ImportResponse {
  view: ImportView;
  step_sha256: string;
  solids: number;
  valid?: boolean | null;
  volume_mm3?: number | null;
  surface_area_mm2?: number | null;
  centroid_mm?: [number, number, number] | null;
  min_mm?: [number, number, number] | null | undefined;
  max_mm?: [number, number, number] | null | undefined;
  size_mm?: [number, number, number] | null | undefined;
  datums?: ImportStepDatums | undefined;
  warnings: string[];
}

export interface PreviewResponse {
  positions: number[];
  normals: number[];
  indices: number[];
  bounds: Bounds;
  engine: string;
  warnings: string[];
}

export interface PrimitiveRequest {
  kind: 'box' | 'cylinder' | 'sphere';
  parameters?: Record<string, number | string>;
}

export interface ExportDesignRequest {
  design_id: string;
  format: ExportFormat;
}

export interface HandoffRequest {
  integration_id: string;
  kind: 'box' | 'cylinder' | 'sphere';
  parameters?: Record<string, number | string>;
  format: ExportFormat;
}

export interface DrawingQuery {
  views?: DrawingViewName[];
}

export interface SectionQuery {
  plane: SectionPlane;
  offset?: number;
}

export interface ArtifactQuery {
  kind: ArtifactKind;
}
