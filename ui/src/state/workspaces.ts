import { create } from 'zustand';
import type { WorkspaceSnapshot } from '../api/workspace';

export const useWorkspaces = create<{
  byId: Record<string, WorkspaceSnapshot>;
  put(snapshot: WorkspaceSnapshot): void;
}>()((set) => ({
  byId: {},
  put: (snapshot) => set((state) => ({ byId: { ...state.byId, [snapshot.id]: snapshot } })),
}));
