import { create } from 'zustand';

export interface ModelSelection {
  designId: string;
  id: string;
  kind: 'assembly' | 'component' | 'feature';
}
interface SelectionState {
  selection: ModelSelection | null;
  select(selection: ModelSelection | null): void;
}
export const useSelection = create<SelectionState>()((set) => ({
  selection: null,
  select: (selection) => set({ selection }),
}));
export const selectionCount = (state: SelectionState): number => state.selection ? 1 : 0;
