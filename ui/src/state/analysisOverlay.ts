/**
 * Live analysis run state, 3D surface heatmap overlays, and session comparison history.
 *
 * Bridges the Analysis workspace, the 3D WebGL viewport (View3D), and the bottom
 * StatusBar so engineers always see what is solving in the background, inspect
 * real CalculiX stress/thermal/modal/buckling contours in 3D, and compare before
 * vs after metrics across design iterations.
 */

import { create } from 'zustand';

import type {
  AnalysisRunResult,
  AnalysisSurfaceField,
  AnalysisType,
  BoundaryFace,
} from '../api/analysis';

export interface ActiveAnalysisRun {
  designId: string;
  analysisType: AnalysisType;
  label: string;
  startedAt: number;
}

export interface AnalysisOverlayEntry {
  visible: boolean;
  /** 0 = undeformed, 1 = auto-normalized deflection, 3 = exaggerated. */
  deformScale: number;
  analysisType: AnalysisType;
  field: AnalysisSurfaceField;
  fixedFace: BoundaryFace;
  loadFace: BoundaryFace;
  loadDirection: [number, number, number];
}

export interface AnalysisHistoryEntry {
  id: string;
  recordedAt: number;
  designId: string;
  designLabel: string;
  analysisType: AnalysisType;
  result: AnalysisRunResult;
}

export interface AnalysisOverlayState {
  activeRun: ActiveAnalysisRun | null;
  overlayByDesign: Record<string, AnalysisOverlayEntry | null>;
  history: AnalysisHistoryEntry[];
  setActiveRun(run: ActiveAnalysisRun | null): void;
  recordResult(params: {
    designId: string;
    designLabel: string;
    analysisType: AnalysisType;
    result: AnalysisRunResult;
    fixedFace: BoundaryFace;
    loadFace: BoundaryFace;
    loadDirection: [number, number, number];
  }): void;
  setOverlayVisible(designId: string, visible: boolean): void;
  setDeformScale(designId: string, scale: number): void;
  clearOverlay(designId: string): void;
}

export const useAnalysisOverlay = create<AnalysisOverlayState>()((set) => ({
  activeRun: null,
  overlayByDesign: {},
  history: [],
  setActiveRun: (activeRun) => set({ activeRun }),
  recordResult: ({
    designId,
    designLabel,
    analysisType,
    result,
    fixedFace,
    loadFace,
    loadDirection,
  }) =>
    set((state) => {
      const entry: AnalysisHistoryEntry = {
        id: `${designId}-${analysisType}-${Date.now()}`,
        recordedAt: Date.now(),
        designId,
        designLabel,
        analysisType,
        result,
      };
      const nextHistory = [entry, ...state.history].slice(0, 20);
      const nextOverlays = { ...state.overlayByDesign };
      if (result.field) {
        nextOverlays[designId] = {
          visible: true,
          deformScale: analysisType === 'modal' || analysisType === 'buckling' ? 1 : 0,
          analysisType,
          field: result.field,
          fixedFace,
          loadFace,
          loadDirection,
        };
      }
      return {
        history: nextHistory,
        overlayByDesign: nextOverlays,
      };
    }),
  setOverlayVisible: (designId, visible) =>
    set((state) => {
      const current = state.overlayByDesign[designId];
      if (!current) return state;
      return {
        overlayByDesign: {
          ...state.overlayByDesign,
          [designId]: { ...current, visible },
        },
      };
    }),
  setDeformScale: (designId, deformScale) =>
    set((state) => {
      const current = state.overlayByDesign[designId];
      if (!current) return state;
      return {
        overlayByDesign: {
          ...state.overlayByDesign,
          [designId]: { ...current, deformScale },
        },
      };
    }),
  clearOverlay: (designId) =>
    set((state) => {
      const next = { ...state.overlayByDesign };
      delete next[designId];
      return { overlayByDesign: next };
    }),
}));
