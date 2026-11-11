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
export interface WorkspaceSnapshot {
  id: string;
  revision: number;
  units: string;
  model: WorkspaceModel;
  proposal: null | { id: string; base_revision: number; status: string; model: WorkspaceModel };
  can_undo: boolean;
  can_redo: boolean;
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
