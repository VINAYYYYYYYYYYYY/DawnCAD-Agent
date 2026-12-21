/**
 * The routing of one turn: chat provider, model, explicit egress consent and
 * the CAD target (SPEC §1 rules 6–7).
 *
 * Consent is per provider, is granted only by a control the user ticked, and
 * is cleared by a provider change or an app restart. The CAD target starts
 * unset in every session and is never chosen on the user's behalf.
 */

import { create } from 'zustand';

import type {
  AnalysisFeedbackContext,
  DatasheetContext,
  ReferenceStepContext,
  SilhouetteContext,
} from '../api/types';
import { isCadProviderId } from '../lib/ids';
import { isLocalProviderId } from '../lib/providerNames';

export interface RoutingState {
  providerId: string | null;
  modelId: string | null;
  /** The provider the user ticked consent for, or null. */
  consentProviderId: string | null;
  cadProviderId: string | null;
  /** The stored design an edit turn revises (ADR-0012). */
  baseDesignId: string | null;
  focus: string | null;
  parts: string[];
  /** Attached reference STEP context, keyed by conversation. */
  referenceSteps: Record<string, ReferenceStepContext>;
  /** Attached measured FEA feedback context, keyed by conversation. */
  analysisContexts: Record<string, AnalysisFeedbackContext>;
  /** Attached local PDF datasheet context, keyed by conversation. */
  datasheets: Record<string, DatasheetContext>;
  /** Attached traced 2D silhouette polygon context, keyed by conversation. */
  silhouettes: Record<string, SilhouetteContext>;
  /** Opt-in Concept mode per conversation; absent means strict mode (off). */
  conceptModes: Record<string, boolean>;
  setParts(parts: string[]): void;
  setProvider(providerId: string | null): void;
  setModel(modelId: string | null): void;
  grantConsent(): void;
  revokeConsent(): void;
  setCadProvider(cadProviderId: string | null): void;
  beginEdit(baseDesignId: string, focus?: string | null): void;
  /** Update the selected feature without leaving edit mode. */
  setFocus(focus: string | null): void;
  setReferenceStep(conversationId: string, step: ReferenceStepContext): void;
  clearReferenceStep(conversationId: string): void;
  setAnalysisContext(conversationId: string, ctx: AnalysisFeedbackContext): void;
  clearAnalysisContext(conversationId: string): void;
  setDatasheet(conversationId: string, datasheet: DatasheetContext): void;
  clearDatasheet(conversationId: string): void;
  setSilhouette(conversationId: string, silhouette: SilhouetteContext): void;
  clearSilhouette(conversationId: string): void;
  setConceptMode(conversationId: string, enabled: boolean): void;
  toggleConceptMode(conversationId: string): void;
  clearEdit(): void;
  reset(): void;
}

export const useRouting = create<RoutingState>()((set, get) => ({
  providerId: null,
  modelId: null,
  consentProviderId: null,
  cadProviderId: null,
  baseDesignId: null,
  focus: null,
  parts: [],
  referenceSteps: {},
  analysisContexts: {},
  datasheets: {},
  silhouettes: {},
  conceptModes: {},
  setParts: (parts) => set({ parts }),

  setProvider: (providerId) => {
    const previous = get().providerId;
    set({
      providerId,
      modelId: previous === providerId ? get().modelId : null,
      consentProviderId: previous === providerId ? get().consentProviderId : null,
    });
  },

  setModel: (modelId) => set({ modelId }),

  grantConsent: () => {
    const { providerId } = get();
    if (!providerId || isLocalProviderId(providerId)) return;
    set({ consentProviderId: providerId });
  },

  revokeConsent: () => set({ consentProviderId: null }),

  setCadProvider: (cadProviderId) => {
    if (cadProviderId !== null && !isCadProviderId(cadProviderId)) {
      throw new Error(`unknown CAD provider '${cadProviderId}'`);
    }
    set({ cadProviderId });
  },

  beginEdit: (baseDesignId, focus = null) =>
    set({ baseDesignId, focus: focus && focus.trim().length > 0 ? focus.trim() : null, parts: [] }),

  setFocus: (focus) => set({ focus: focus && focus.length > 0 ? focus : null }),

  setReferenceStep: (conversationId, step) =>
    set((state) => ({
      referenceSteps: { ...state.referenceSteps, [conversationId]: step },
    })),

  clearReferenceStep: (conversationId) =>
    set((state) => {
      if (!(conversationId in state.referenceSteps)) return {};
      const referenceSteps = { ...state.referenceSteps };
      delete referenceSteps[conversationId];
      return { referenceSteps };
    }),

  setAnalysisContext: (conversationId, ctx) =>
    set((state) => ({
      analysisContexts: { ...state.analysisContexts, [conversationId]: ctx },
    })),

  clearAnalysisContext: (conversationId) =>
    set((state) => {
      if (!(conversationId in state.analysisContexts)) return {};
      const analysisContexts = { ...state.analysisContexts };
      delete analysisContexts[conversationId];
      return { analysisContexts };
    }),

  setDatasheet: (conversationId, datasheet) =>
    set((state) => ({
      datasheets: { ...state.datasheets, [conversationId]: datasheet },
    })),

  clearDatasheet: (conversationId) =>
    set((state) => {
      if (!(conversationId in state.datasheets)) return {};
      const datasheets = { ...state.datasheets };
      delete datasheets[conversationId];
      return { datasheets };
    }),

  setSilhouette: (conversationId, silhouette) =>
    set((state) => ({
      silhouettes: { ...state.silhouettes, [conversationId]: silhouette },
    })),

  clearSilhouette: (conversationId) =>
    set((state) => {
      if (!(conversationId in state.silhouettes)) return {};
      const silhouettes = { ...state.silhouettes };
      delete silhouettes[conversationId];
      return { silhouettes };
    }),

  setConceptMode: (conversationId, enabled) =>
    set((state) => {
      if (enabled) {
        if (state.conceptModes[conversationId]) return {};
        return { conceptModes: { ...state.conceptModes, [conversationId]: true } };
      }
      if (!(conversationId in state.conceptModes)) return {};
      const conceptModes = { ...state.conceptModes };
      delete conceptModes[conversationId];
      return { conceptModes };
    }),

  toggleConceptMode: (conversationId) =>
    set((state) => {
      if (state.conceptModes[conversationId]) {
        const conceptModes = { ...state.conceptModes };
        delete conceptModes[conversationId];
        return { conceptModes };
      }
      return { conceptModes: { ...state.conceptModes, [conversationId]: true } };
    }),

  clearEdit: () => set({ baseDesignId: null, focus: null, parts: [] }),

  reset: () =>
    set({
      providerId: null,
      modelId: null,
      consentProviderId: null,
      cadProviderId: null,
      baseDesignId: null,
      focus: null,
      parts: [],
      referenceSteps: {},
      analysisContexts: {},
      datasheets: {},
      silhouettes: {},
      conceptModes: {},
    }),
}));

/** `local` and the local model servers need no egress consent. */
export function consentRequired(providerId: string | null): boolean {
  return providerId !== null && !isLocalProviderId(providerId);
}

/** The `allow_remote` value for the next turn. */
export function allowRemoteFor(state: Pick<RoutingState, 'providerId' | 'consentProviderId'>): boolean {
  return (
    state.providerId !== null &&
    !isLocalProviderId(state.providerId) &&
    state.consentProviderId === state.providerId
  );
}

/** Whether the current turn can be sent without another decision. */
export function routingReady(state: RoutingState): boolean {
  if (!state.providerId) return false;
  if (consentRequired(state.providerId) && !allowRemoteFor(state)) return false;
  return true;
}
