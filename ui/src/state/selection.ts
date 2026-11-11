import { create } from 'zustand';

export const useSelection = create<{ selected: string[] }>()(() => ({
  selected: [],
}));

export const selectionCount = (state: { selected: string[] }): number => state.selected.length;
