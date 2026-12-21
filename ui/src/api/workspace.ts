import { apiRequest, BUDGETS, chatBudgetMs } from './client';
import { assertChatRequest, parseChatResponse, parseDesignResult } from './validators';
import type { ChatOptions } from './chat';
import type { ChatRequest, ChatResponse, DesignResult } from './types';

export interface WorkspaceFeature {
  id: string;
  component_index: number;
  step_index: number;
  operation: string;
  parameters: Record<string, unknown>;
  depends_on: string[];
}
export interface WorkspaceModel {
  design_id: string | null;
  features: { id: string; name: string; features: WorkspaceFeature[] }[];
}
export type PartStatus = 'planned' | 'drafting' | 'review' | 'frozen' | 'stale';

export interface InterfaceDatum {
  id: string;
  name: string;
  kind: string;
  origin_mm: [number, number, number];
  axis?: [number, number, number] | undefined;
  diameter_mm?: number | undefined;
}

export interface BomPart {
  name: string;
  material?: string | undefined;
  status: PartStatus;
  design_id?: string | undefined;
  spec_summary?: string | undefined;
  volume_mm3?: number | undefined;
  mass_g?: number | undefined;
  interfaces: InterfaceDatum[];
  stale_reason?: string | undefined;
}

export type MateKind = 'coaxial' | 'coincident' | 'bolt_align' | 'clearance';

export interface MateConstraint {
  id: string;
  kind: MateKind;
  part_a: string;
  datum_a: string;
  part_b: string;
  datum_b: string;
  offset_mm: number;
  status: 'resolved' | 'clash' | 'unresolved';
  detail?: string | undefined;
}

export interface AssemblyBom {
  parts: BomPart[];
  mates: MateConstraint[];
  active_part?: string | undefined;
}

export interface WorkspaceSnapshot {
  id: string;
  revision: number;
  units: string;
  model: WorkspaceModel;
  proposal: null | { id: string; base_revision: number; status: string; model: WorkspaceModel };
  can_undo: boolean;
  can_redo: boolean;
  bom?: AssemblyBom | null | undefined;
}
function path(id: string): string {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Error('Invalid workspace identifier.');
  return `/api/studio/workspaces/${id}`;
}
export function parseWorkspace(value: unknown): WorkspaceSnapshot {
  const w = value as WorkspaceSnapshot;
  if (!w || typeof w.id !== 'string' || !Number.isSafeInteger(w.revision) || w.revision < 0 ||
      typeof w.units !== 'string' || !w.model || !Array.isArray(w.model.features) ||
      (w.model.design_id !== null && typeof w.model.design_id !== 'string') ||
      typeof w.can_undo !== 'boolean' || typeof w.can_redo !== 'boolean' ||
      (w.proposal !== null && (!w.proposal || typeof w.proposal.id !== 'string' ||
        typeof w.proposal.status !== 'string' || !w.proposal.model || !Array.isArray(w.proposal.model.features)))) {
    throw new Error('The backend returned an invalid workspace.');
  }
  const validModel = (model: WorkspaceModel) => (model.design_id === null || /^[a-f0-9]{64}$/.test(model.design_id)) &&
    model.features.every((component) => component && typeof component.id === 'string' && typeof component.name === 'string' &&
      Array.isArray(component.features) && component.features.every((feature) => feature && typeof feature.id === 'string' &&
        typeof feature.operation === 'string' && feature.parameters && typeof feature.parameters === 'object' && !Array.isArray(feature.parameters)));
  if (!validModel(w.model) || (w.proposal !== null && !validModel(w.proposal.model))) {
    throw new Error('The backend returned an invalid feature tree.');
  }
  return w;
}
export function getWorkspace(id: string, signal?: AbortSignal): Promise<WorkspaceSnapshot> {
  return apiRequest(path(id), { timeoutMs: BUDGETS.catalog, parse: parseWorkspace, signal });
}
export function transactWorkspace(snapshot: WorkspaceSnapshot, action: 'approve' | 'reject' | 'undo' | 'redo'): Promise<WorkspaceSnapshot> {
  return apiRequest(path(snapshot.id), { method: 'POST', timeoutMs: BUDGETS.catalog, parse: parseWorkspace,
    body: { action, expected_revision: snapshot.revision, proposal_id: snapshot.proposal?.id } });
}
export async function sendWorkspaceChat(id: string, request: ChatRequest, options: ChatOptions): Promise<{
  workspace: WorkspaceSnapshot; chat: ChatResponse; preview: DesignResult | null;
}> {
  const workspace = await getWorkspace(id, options.signal);
  return apiRequest(path(id), { method: 'POST', signal: options.signal,
    timeoutMs: chatBudgetMs(options.designTurnBudgetSeconds),
    body: { action: 'chat', expected_revision: workspace.revision, request: assertChatRequest(request) },
    parse: (value) => {
      const result = value as Record<string, unknown>;
      return { workspace: parseWorkspace(result.workspace), chat: parseChatResponse(result.chat),
        preview: result.preview === null ? null : parseDesignResult(result.preview) };
    },
  });
}

/** Build an edited feature and stage it for the existing approval flow. */
export function editWorkspaceFeature(snapshot: WorkspaceSnapshot, provider: string, componentIndex: number, stepIndex: number, parameters: Record<string, number>): Promise<{ workspace: WorkspaceSnapshot; preview: DesignResult }> {
  return apiRequest(path(snapshot.id), { method: 'POST', timeoutMs: BUDGETS.design,
    body: { action: 'edit_feature', expected_revision: snapshot.revision, cad_provider: provider, component_index: componentIndex, step_index: stepIndex, parameters },
    parse: (value) => {
      const result = value as Record<string, unknown>;
      return { workspace: parseWorkspace(result.workspace), preview: parseDesignResult(result.preview) };
    },
  });
}

export type MateInput = Pick<MateConstraint, 'kind' | 'part_a' | 'datum_a' | 'part_b' | 'datum_b'> & {
  offset_mm?: number | undefined;
};

function bomAction(snapshot: WorkspaceSnapshot, body: Record<string, unknown>): Promise<WorkspaceSnapshot> {
  return apiRequest(path(snapshot.id), { method: 'POST', timeoutMs: BUDGETS.catalog,
    body: { ...body, expected_revision: snapshot.revision }, parse: parseWorkspace });
}

export function freezeWorkspacePart(snapshot: WorkspaceSnapshot, part: string): Promise<WorkspaceSnapshot> {
  return bomAction(snapshot, { action: 'freeze_part', part });
}
export function unfreezeWorkspacePart(snapshot: WorkspaceSnapshot, part: string): Promise<WorkspaceSnapshot> {
  return bomAction(snapshot, { action: 'unfreeze_part', part });
}
export function setWorkspacePartMaterial(snapshot: WorkspaceSnapshot, part: string, material: string | null): Promise<WorkspaceSnapshot> {
  return bomAction(snapshot, { action: 'set_part_material', part, material });
}
export function addWorkspaceMate(snapshot: WorkspaceSnapshot, mate: MateInput): Promise<WorkspaceSnapshot> {
  return bomAction(snapshot, { action: 'add_mate', mate });
}
export function removeWorkspaceMate(snapshot: WorkspaceSnapshot, mateId: string): Promise<WorkspaceSnapshot> {
  return bomAction(snapshot, { action: 'remove_mate', mate_id: mateId });
}
