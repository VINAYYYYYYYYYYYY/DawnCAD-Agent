/**
 * Which design an edit starts from.
 *
 * The backend always edits a conversation's approved model (its workspace
 * head), never a client-supplied older one. A design that is still a pending
 * proposal must be approved before it can be revised, and an older design
 * cannot be revised at all. These helpers say which case a design is in and,
 * on an explicit user action, approve a pending one first.
 */
import { getWorkspace, transactWorkspace } from '../api/workspace';
import type { WorkspaceSnapshot } from '../api/workspace';
import { useWorkspaces } from './workspaces';

export type BaseState = 'current' | 'pending' | 'stale' | 'unknown';

/** Where `designId` stands in the conversation's workspace. */
export function baseState(snapshot: WorkspaceSnapshot | undefined, designId: string): BaseState {
  if (!snapshot) return 'unknown';
  if (snapshot.model.design_id === designId) return 'current';
  if (snapshot.proposal?.status === 'pending' && snapshot.proposal.model.design_id === designId) {
    return 'pending';
  }
  return 'stale';
}

export type PrepareResult = 'ready' | 'approved' | 'stale';

/**
 * Make `designId` the model the next edit starts from. A pending proposal is
 * approved (the caller's button says so); a design that is neither the model
 * nor the pending proposal is refused. Without a workspace there is nothing
 * to prepare.
 */
export async function prepareBase(workspaceId: string, designId: string): Promise<PrepareResult> {
  let snapshot: WorkspaceSnapshot;
  try {
    snapshot = await getWorkspace(workspaceId);
  } catch {
    return 'ready';
  }
  useWorkspaces.getState().put(snapshot);
  const state = baseState(snapshot, designId);
  if (state === 'pending') {
    useWorkspaces.getState().put(await transactWorkspace(snapshot, 'approve'));
    return 'approved';
  }
  return state === 'stale' ? 'stale' : 'ready';
}

export const STALE_DESIGN_DETAIL =
  'Edits start from the conversation’s current model. Revise the latest design instead.';
