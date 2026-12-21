import {
  ArrowUp,
  Box,
  Check,
  Compass,
  FileText,
  Image as ImageIcon,
  Info,
  Paperclip,
  Search,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { MAX_FOCUS_LENGTH, MAX_PROMPT_LENGTH, isDesignId } from '../../lib/ids';
import type {
  AnalysisFeedbackContext,
  CadProviderRecord,
  DatasheetContext,
  ModelRow,
  ProviderRecord,
  ReferenceStepContext,
  SilhouetteContext,
  SketchPlane,
} from '../../api/types';
import {
  fetchReferenceImageBlob,
  searchReferenceImages,
} from '../../api/referenceImages';
import type { ReferenceImageRecord } from '../../api/referenceImages';
import { traceImageFile } from '../../lib/silhouetteTracer';
import { formatCount } from '../../lib/format';
import { providerDisplayName } from '../../lib/providerNames';
import { usePreferences } from '../../state/preferences';
import { RECENT_CONTEXT_SUMMARY } from '../../lib/conversationCopy';
import { providerReadiness } from '../../lib/providerReadiness';
import { CadPicker } from '../pickers/CadPicker';
import { ConsentControl } from '../pickers/ConsentControl';
import { ProviderPicker } from '../pickers/ProviderPicker';
import { KeyHint } from '../shared/KeyHint';
import '../../styles/chat.css';

const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\t]/;

export function focusHasControlCharacters(value: string): boolean {
  return CONTROL_CHARACTERS.test(value);
}

function formatWidthInput(value: number): string {
  if (!Number.isFinite(value)) return '100';
  return String(Math.round(value * 100) / 100);
}

function referenceImageExtension(contentType: string): string {
  const type = contentType.toLowerCase();
  if (type.includes('png')) return '.png';
  if (type.includes('webp')) return '.webp';
  if (type.includes('svg')) return '.svg';
  return '.jpg';
}

function referenceImageFilename(title: string, contentType: string): string {
  const cleaned = title.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const base = (cleaned || 'reference-image').slice(0, 100);
  const withExtension = /\.(png|jpe?g|webp|svg)$/i.test(base)
    ? base
    : `${base}${referenceImageExtension(contentType)}`;
  return Array.from(withExtension).slice(0, 128).join('');
}

export interface ComposerReviseState {
  designId: string;
  label: string;
}

export interface ComposerProps {
  draft: string;
  onDraftChange(value: string): void;
  onSend(): void;
  onStop(): void;
  sending: boolean;
  elapsedMs: number | null;
  providers: readonly ProviderRecord[];
  providerId: string | null;
  onProviderChange(providerId: string): void;
  models: readonly ModelRow[];
  modelId: string | null;
  onModelChange(modelId: string | null): void;
  modelsLoading: boolean;
  modelsError: string | null;
  cadProviders: readonly CadProviderRecord[];
  cadProviderId: string | null;
  onCadProviderChange(cadProviderId: string | null): void;
  cadLoading: boolean;
  cadError: string | null;
  consentRequired: boolean;
  consentGranted: boolean;
  onConsentChange(granted: boolean): void;
  offline: boolean;
  /** A precise reason the composer cannot send, or null. */
  disabledReason: string | null;
  banner?: ReactNode;
}

export interface PromptComposerProps extends ComposerProps {
  revise?: ComposerReviseState | null;
  reviseParts?: string[];
  selectedParts?: string[];
  onTogglePart?(part: string): void;
  reviseFocus?: string;
  onReviseFocusChange?(value: string): void;
  onClearRevise?(): void;
  onReloadModels?(): void;
  onOpenProviderSettings?(providerId: string): void;
  stopping?: boolean;
  /** Increment to open the CAD picker (the empty-state Choose action). */
  cadPickerOpenToken?: number | undefined;
  /** The user's earlier prompts, oldest first, for the up and down arrows. */
  history?: readonly string[];
  referenceStep?: ReferenceStepContext | null;
  attachingStep?: boolean;
  referenceStepError?: string | null;
  onAttachReferenceStep?(file: File): void;
  onClearReferenceStep?(): void;
  datasheet?: DatasheetContext | null;
  attachingDatasheet?: boolean;
  datasheetError?: string | null;
  onAttachDatasheet?(file: File): void;
  onClearDatasheet?(): void;
  analysisContext?: AnalysisFeedbackContext | null;
  onClearAnalysisContext?(): void;
  silhouette?: SilhouetteContext | null;
  attachingSilhouette?: boolean;
  silhouetteError?: string | null;
  conversationId?: string | null;
  onAttachSilhouette?(file: File): void;
  onClearSilhouette?(): void;
  onSetSilhouette?(silhouette: SilhouetteContext, targetConversationId?: string | null): void;
  onRescaleSilhouette?(widthMm: number): void;
  onChangeSilhouettePlane?(plane: SketchPlane): void;
  /** Opt-in Concept mode; off by default so Strict Engineering Mode stays default. */
  conceptMode?: boolean;
  onToggleConceptMode?(): void;
}

/**
 * The single composer (SPEC §5.4). It sends through the supplied callbacks and
 * never persists the draft itself: the conversation store owns drafts.
 */
export function PromptComposer({
  draft,
  onDraftChange,
  onSend,
  onStop,
  sending,
  providers,
  providerId,
  onProviderChange,
  models,
  modelId,
  onModelChange,
  modelsLoading,
  modelsError,
  cadProviders,
  cadProviderId,
  onCadProviderChange,
  cadLoading,
  cadError,
  consentRequired,
  consentGranted,
  onConsentChange,
  offline,
  disabledReason,
  banner,
  revise = null,
  reviseParts = [],
  selectedParts = [],
  onTogglePart,
  reviseFocus = '',
  onReviseFocusChange,
  onClearRevise,
  onReloadModels,
  onOpenProviderSettings,
  cadPickerOpenToken,
  history = [],
  referenceStep = null,
  attachingStep = false,
  referenceStepError = null,
  onAttachReferenceStep,
  onClearReferenceStep,
  datasheet = null,
  attachingDatasheet = false,
  datasheetError = null,
  onAttachDatasheet,
  onClearDatasheet,
  analysisContext = null,
  onClearAnalysisContext,
  silhouette = null,
  attachingSilhouette = false,
  silhouetteError = null,
  conversationId = undefined,
  onAttachSilhouette,
  onClearSilhouette,
  onSetSilhouette,
  onRescaleSilhouette,
  onChangeSilhouettePlane,
  conceptMode = false,
  onToggleConceptMode,
}: PromptComposerProps) {
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  const stepInputRef = useRef<HTMLInputElement>(null);
  const datasheetInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  // Where the arrows are in the prompt history, and the draft to come back to.
  const recall = useRef<{ index: number; saved: string } | null>(null);
  const showRecalled = (text: string) => {
    onDraftChange(text);
    requestAnimationFrame(() => {
      const area = textAreaRef.current;
      if (area) area.setSelectionRange(text.length, text.length);
    });
  };
  const frameRef = useRef<HTMLDivElement>(null);
  const helpId = useId();
  const counterId = useId();
  const focusId = useId();
  const [focusError, setFocusError] = useState<string | null>(null);

  const [silhouetteWidthText, setSilhouetteWidthText] = useState(() =>
    formatWidthInput(silhouette?.width_mm ?? 100),
  );
  const silhouetteWidthFocused = useRef(false);
  const [refOpen, setRefOpen] = useState(false);
  const [refQuery, setRefQuery] = useState('');
  const [refLoading, setRefLoading] = useState(false);
  const [refTracingUrl, setRefTracingUrl] = useState<string | null>(null);
  const [refError, setRefError] = useState<string | null>(null);
  const [refOffline, setRefOffline] = useState(false);
  const [refSearched, setRefSearched] = useState(false);
  const [refImages, setRefImages] = useState<ReferenceImageRecord[]>([]);
  const [refThumbs, setRefThumbs] = useState<Record<string, string>>({});
  const refAbortRef = useRef<AbortController | null>(null);
  const refTraceAbortRef = useRef<AbortController | null>(null);
  const refRequestId = useRef(0);

  const trimmed = draft.trim();
  const sendShortcut = usePreferences((state) => state.sendShortcut);
  const overLimit = Array.from(draft).length > MAX_PROMPT_LENGTH;
  const provider = providerId === null ? null : providers.find((item) => item.id === providerId) ?? null;
  const readiness = provider === null ? null : providerReadiness(provider);
  const focusProblem =
    focusError ??
    (focusHasControlCharacters(reviseFocus)
      ? 'The focus cannot contain tabs or control characters.'
      : null);

  let localReason: string | null = null;
  if (overLimit) {
    const extra = Array.from(draft).length - MAX_PROMPT_LENGTH;
    localReason = `The prompt is ${extra} ${extra === 1 ? 'character' : 'characters'} over the ${formatCount(MAX_PROMPT_LENGTH)} limit.`;
  } else if (providerId === null) {
    localReason = 'Choose a provider before sending.';
  } else if (readiness?.blocked) {
    // The badge plus the recovery step; the backend's full reason stays in
    // Settings → AI providers so the composer never shows a paragraph.
    localReason = `${providerDisplayName(providerId)}: ${readiness.badgeLabel}.${
      readiness.guidance ? ` ${readiness.guidance}` : ''
    }`;
  } else if (consentRequired && !consentGranted) {
    localReason = `Allow sharing with ${providerDisplayName(providerId)} before sending.`;
  } else if (revise && !isDesignId(revise.designId)) {
    localReason = 'The active design id is invalid. Open the design again.';
  } else if (revise && providerId === 'local') {
    localReason = 'The local helper cannot revise a design. Choose a remote provider.';
  } else if (revise && cadProviderId === null) {
    localReason = 'Choose a CAD tool before revising.';
  } else if (focusProblem) {
    localReason = focusProblem;
  }

  const blockedReason = disabledReason ?? localReason;
  const canSend =
    !sending &&
    trimmed.length > 0 &&
    !overLimit &&
    providerId !== null &&
    blockedReason === null &&
    focusProblem === null;

  useEffect(() => {
    setFocusError(null);
  }, [revise?.designId]);

  useEffect(() => {
    if (silhouette && !silhouetteWidthFocused.current) {
      setSilhouetteWidthText(formatWidthInput(silhouette.width_mm));
    }
  }, [silhouette?.width_mm, silhouette?.filename]);

  useEffect(() => {
    if (silhouette) setSilhouetteWidthText(formatWidthInput(silhouette.width_mm));
  }, [silhouette?.filename, conversationId]);

  useEffect(
    () => () => {
      refRequestId.current += 1;
      refAbortRef.current?.abort();
      refTraceAbortRef.current?.abort();
    },
    [],
  );

  // Switching conversations closes the reference picker and aborts any
  // in-flight Wikimedia search or trace so a result never lands on the wrong chat.
  const prevConversationId = useRef(conversationId);
  useEffect(() => {
    if (prevConversationId.current === conversationId) return;
    prevConversationId.current = conversationId;
    refRequestId.current += 1;
    refAbortRef.current?.abort();
    refAbortRef.current = null;
    refTraceAbortRef.current?.abort();
    refTraceAbortRef.current = null;
    setRefOpen(false);
    setRefLoading(false);
    setRefTracingUrl(null);
    setRefError(null);
    setRefOffline(false);
    setRefSearched(false);
    setRefImages([]);
    setRefThumbs({});
    setRefQuery('');
  }, [conversationId]);

  // Load proxied Wikimedia thumbnails as local blob: URLs (CSP forbids direct
  // foreign img-src requests) and revoke every URL on close/unmount.
  useEffect(() => {
    if (!refOpen || refImages.length === 0) return;
    const controller = new AbortController();
    let cancelled = false;
    const created: string[] = [];
    setRefThumbs({});
    for (const image of refImages.slice(0, 4)) {
      void fetchReferenceImageBlob(image.thumb_url, controller.signal)
        .then((blob) => {
          if (cancelled) return;
          if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
          const url = URL.createObjectURL(blob);
          created.push(url);
          setRefThumbs((previous) => ({ ...previous, [image.thumb_url]: url }));
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
      controller.abort();
      for (const url of created) {
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      }
    };
  }, [refOpen, refImages]);

  const closeReferencePanel = (): void => {
    refRequestId.current += 1;
    refAbortRef.current?.abort();
    refAbortRef.current = null;
    refTraceAbortRef.current?.abort();
    refTraceAbortRef.current = null;
    setRefOpen(false);
    setRefLoading(false);
    setRefTracingUrl(null);
    setRefError(null);
    setRefOffline(false);
    setRefSearched(false);
    setRefImages([]);
    setRefThumbs({});
    setRefQuery('');
  };

  const runReferenceSearch = async (rawQuery: string): Promise<void> => {
    const query = rawQuery.trim();
    if (query.length === 0) {
      setRefError('Type a subject to search free Wikimedia reference images.');
      return;
    }
    const requestId = refRequestId.current + 1;
    refRequestId.current = requestId;
    refAbortRef.current?.abort();
    const controller = new AbortController();
    refAbortRef.current = controller;
    setRefLoading(true);
    setRefError(null);
    setRefOffline(false);
    setRefSearched(false);
    setRefTracingUrl(null);
    setRefImages([]);
    try {
      const response = await searchReferenceImages(query, controller.signal);
      if (refRequestId.current !== requestId) return;
      setRefImages(response.images.slice(0, 4));
      setRefOffline(Boolean(response.offline));
      setRefSearched(true);
    } catch (error) {
      if (refRequestId.current !== requestId) return;
      setRefError(error instanceof Error ? error.message : String(error));
    } finally {
      if (refRequestId.current === requestId) setRefLoading(false);
    }
  };

  const toggleReferencePanel = (): void => {
    if (refOpen) {
      closeReferencePanel();
      return;
    }
    refRequestId.current += 1;
    refAbortRef.current?.abort();
    refAbortRef.current = null;
    setRefOpen(true);
    setRefError(null);
    setRefOffline(false);
    setRefSearched(false);
    setRefTracingUrl(null);
    setRefImages([]);
    setRefThumbs({});
    const promptQuery = draft.trim().slice(0, 256);
    if (promptQuery.length > 0) {
      setRefQuery(promptQuery);
      void runReferenceSearch(promptQuery);
    } else {
      setRefQuery('');
    }
  };

  const traceReferenceImage = async (image: ReferenceImageRecord): Promise<void> => {
    if (refTracingUrl !== null) return;
    const requestId = refRequestId.current;
    const targetConversationId = conversationId;
    refTraceAbortRef.current?.abort();
    const controller = new AbortController();
    refTraceAbortRef.current = controller;
    setRefTracingUrl(image.thumb_url);
    setRefError(null);
    try {
      const blob = await fetchReferenceImageBlob(image.thumb_url, controller.signal);
      if (refRequestId.current !== requestId || controller.signal.aborted) return;
      const traced = await traceImageFile(blob, {
        filename: referenceImageFilename(image.title, blob.type),
        plane: silhouette?.plane ?? 'XZ',
        targetWidthMm: silhouette?.width_mm ?? 100,
      });
      if (refRequestId.current !== requestId || controller.signal.aborted) return;
      if (targetConversationId !== undefined) {
        onSetSilhouette?.(traced, targetConversationId);
      } else {
        onSetSilhouette?.(traced);
      }
      closeReferencePanel();
    } catch (error) {
      if (refRequestId.current !== requestId || controller.signal.aborted) return;
      setRefError(error instanceof Error ? error.message : String(error));
      setRefTracingUrl(null);
    } finally {
      if (refTraceAbortRef.current === controller) refTraceAbortRef.current = null;
    }
  };

  useEffect(() => {
    const area = textAreaRef.current;
    if (!area) return;
    area.style.height = 'auto';
    const next = Math.max(54, Math.min(220, area.scrollHeight || 54));
    area.style.height = `${next}px`;
  }, [draft]);

  // Publish how much room the composer occupies so floating chrome (toasts)
  // can stay clear of the send button at every width.
  useEffect(() => {
    const node = frameRef.current;
    if (!node || typeof window === 'undefined' || typeof document === 'undefined') return;
    const root = document.documentElement;
    const update = (): void => {
      const rect = node.getBoundingClientRect();
      const offset = Math.max(0, Math.round(window.innerHeight - rect.top));
      root.style.setProperty('--composer-offset', `${offset}px`);
    };
    update();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(node);
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
      root.style.removeProperty('--composer-offset');
    };
  }, []);

  const insertPlainText = (text: string): void => {
    const area = textAreaRef.current;
    if (!area) {
      onDraftChange(`${draft}${text}`.slice(0, MAX_PROMPT_LENGTH * 2));
      return;
    }
    const start = area.selectionStart ?? draft.length;
    const end = area.selectionEnd ?? start;
    const next = `${draft.slice(0, start)}${text}${draft.slice(end)}`.slice(
      0,
      MAX_PROMPT_LENGTH * 2,
    );
    onDraftChange(next);
    const caret = start + text.length;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        area.selectionStart = caret;
        area.selectionEnd = caret;
      });
    }
  };

  return (
    <div className="chat-composer-frame" ref={frameRef}>
      {banner}
      <div
        className="chat-composer"
        data-sending={sending ? 'true' : 'false'}
        data-has-revise={revise ? 'true' : 'false'}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          const mod = event.metaKey || event.ctrlKey;
          if (mod && !event.shiftKey && event.key === 'Enter') {
            event.preventDefault();
            if (canSend) onSend();
          }
          if (mod && event.key === '.') {
            event.preventDefault();
            if (sending) onStop();
          }
        }}
      >
        {revise ? (
          <div className="chat-revise">
            <div className="chat-revise__chip">
              <span>
                Revising <strong>{revise.label}</strong>{' '}
                <span className="mono">{revise.designId.slice(0, 8)}</span>
              </span>
              {onClearRevise ? (
                <button
                  type="button"
                  className="chat-revise__clear"
                  aria-label={`Stop revising ${revise.label}`}
                  onClick={onClearRevise}
                >
                  <X size={14} strokeWidth={1.5} aria-hidden="true" />
                </button>
              ) : null}
            </div>
            {reviseParts.length >= 2 ? (
              <div className="chat-revise__parts" role="group" aria-label="Parts to revise">
                <span className="chat-revise__label">
                  {selectedParts.length === 0
                    ? 'Parts to revise: none picked, the whole design is revised'
                    : `Parts to revise: ${selectedParts.length} of ${reviseParts.length}; the others stay as built`}
                </span>
                <div className="chat-revise__part-list">
                  {reviseParts.map((part) => {
                    const on = selectedParts.includes(part);
                    return (
                      <button
                        key={part}
                        type="button"
                        className="chat-revise__part"
                        aria-pressed={on}
                        onClick={() => onTogglePart?.(part)}
                      >
                        {on ? <Check size={12} aria-hidden="true" /> : null}
                        {part}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {onReviseFocusChange ? (
              <div className="chat-revise__focus">
                <label className="chat-revise__label" htmlFor={focusId}>
                  What should change? (optional)
                </label>
                <input
                  id={focusId}
                  className="input"
                  type="text"
                  value={reviseFocus}
                  maxLength={MAX_FOCUS_LENGTH}
                  aria-invalid={focusProblem ? true : undefined}
                  aria-describedby={focusProblem ? `${focusId}-error` : undefined}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    if (focusHasControlCharacters(value)) {
                      setFocusError('The focus cannot contain tabs or control characters.');
                      return;
                    }
                    setFocusError(null);
                    onReviseFocusChange(value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      onReviseFocusChange('');
                    }
                  }}
                />
                {focusProblem ? (
                  <p className="chat-field-error" id={`${focusId}-error`} role="alert">
                    {focusProblem}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {referenceStep ? (
          <div className="chat-ref-step">
            <Box size={14} strokeWidth={1.5} className="chat-ref-step__icon" aria-hidden="true" />
            <span className="chat-ref-step__label">Reference STEP</span>
            <strong className="chat-ref-step__name">{referenceStep.filename}</strong>
            <span className="chat-ref-step__dims">
              {referenceStep.size_mm[0].toFixed(1)} × {referenceStep.size_mm[1].toFixed(1)} ×{' '}
              {referenceStep.size_mm[2].toFixed(1)} mm
            </span>
            <span className="chat-ref-step__solids">
              {referenceStep.solids} {referenceStep.solids === 1 ? 'solid' : 'solids'}
            </span>
            {(() => {
              const cylinders = referenceStep.cylinders ?? [];
              const planes = referenceStep.planes ?? [];
              if (cylinders.length === 0 && planes.length === 0) return null;
              const holes = cylinders.filter((cylinder) => cylinder.is_hole).length;
              const bosses = cylinders.length - holes;
              const parts: string[] = [];
              if (holes > 0) parts.push(`${holes} ${holes === 1 ? 'bore' : 'bores'}`);
              if (bosses > 0) parts.push(`${bosses} ${bosses === 1 ? 'boss' : 'bosses'}`);
              if (planes.length > 0) {
                parts.push(`${planes.length} ${planes.length === 1 ? 'face' : 'faces'}`);
              }
              return (
                <span className="chat-ref-step__solids chat-ref-step__datums">
                  · {parts.join(', ')}
                </span>
              );
            })()}
            <button
              type="button"
              className="chat-ref-step__clear"
              aria-label="Remove reference STEP"
              onClick={onClearReferenceStep}
            >
              <X size={13} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {referenceStepError ? (
          <p className="chat-ref-step__error" role="alert">
            {referenceStepError}
          </p>
        ) : null}

        {datasheet ? (
          <div className="chat-datasheet">
            <FileText
              size={14}
              strokeWidth={1.5}
              className="chat-datasheet__icon"
              aria-hidden="true"
            />
            <span className="chat-datasheet__label">Datasheet</span>
            {' · '}
            <strong className="chat-datasheet__name">{datasheet.filename}</strong>
            {' · '}
            <span className="chat-datasheet__specs">
              {datasheet.specs.length} {datasheet.specs.length === 1 ? 'spec' : 'specs'}
            </span>
            {datasheet.page_count !== undefined && datasheet.page_count !== null ? (
              <>
                {' · '}
                <span className="chat-datasheet__pages">{datasheet.page_count} pp</span>
              </>
            ) : null}
            <button
              type="button"
              className="chat-datasheet__clear"
              aria-label="Remove PDF datasheet"
              onClick={onClearDatasheet}
            >
              <X size={13} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {datasheetError ? (
          <p className="chat-datasheet__error" role="alert">
            {datasheetError}
          </p>
        ) : null}

        {analysisContext ? (
          <div className="chat-fea-context">
            <span
              className="chat-fea-context__status"
              data-status={analysisContext.status}
            >
              {analysisContext.status === 'fail' ? 'FEA FAIL' : 'FEA PASS'}
            </span>
            <span className="chat-fea-context__material">{analysisContext.material}</span>
            <span className="chat-fea-context__metric">
              σ {analysisContext.max_von_mises_mpa.toFixed(1)} MPa
            </span>
            <span className="chat-fea-context__metric">
              δ {analysisContext.max_displacement_mm.toFixed(3)} mm
            </span>
            <span className="chat-fea-context__metric">
              SF {analysisContext.safety_factor.toFixed(2)} /{' '}
              {analysisContext.target_safety_factor.toFixed(1)}
            </span>
            <button
              type="button"
              className="chat-fea-context__clear"
              aria-label="Remove FEA analysis context"
              onClick={onClearAnalysisContext}
            >
              <X size={13} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {conceptMode ? (
          <div className="chat-concept-banner">
            <Compass size={13} strokeWidth={1.5} aria-hidden="true" />
            <span>
              Concept mode — uses public web reference dimensions when online and estimates
              unspecified sub-parts (verify before manufacture).
            </span>
            {onToggleConceptMode ? (
              <button
                type="button"
                className="chat-concept-banner__off"
                disabled={sending}
                onClick={onToggleConceptMode}
              >
                Turn off
              </button>
            ) : null}
          </div>
        ) : null}

        {silhouette ? (
          <div className="chat-silhouette">
            <svg
              className="chat-silhouette__preview"
              width="40"
              height="28"
              viewBox={`0 0 ${Math.max(silhouette.width_mm, 0.01)} ${Math.max(silhouette.height_mm, 0.01)}`}
              preserveAspectRatio="xMidYMid meet"
              role="img"
              aria-label={`Traced silhouette preview of ${silhouette.filename}`}
            >
              <polygon
                className="chat-silhouette__polygon"
                points={silhouette.points
                  .map(([x, v]) => `${x},${Math.max(silhouette.height_mm - v, 0)}`)
                  .join(' ')}
              />
            </svg>
            <span className="chat-silhouette__label">Silhouette</span>
            {' · '}
            <strong className="chat-silhouette__name">{silhouette.filename}</strong>
            {' · '}
            <span className="chat-silhouette__points">{silhouette.points.length} pts</span>
            <label className="chat-silhouette__width">
              <input
                type="number"
                className="chat-silhouette__width-input"
                aria-label="Silhouette width in mm"
                min={0.1}
                max={5000}
                step="any"
                value={silhouetteWidthText}
                onFocus={() => {
                  silhouetteWidthFocused.current = true;
                }}
                onChange={(event) => {
                  const raw = event.currentTarget.value;
                  setSilhouetteWidthText(raw);
                  if (raw.trim() === '' || raw.endsWith('.')) return;
                  const nextWidth = Number(raw);
                  if (Number.isFinite(nextWidth) && nextWidth > 0) {
                    onRescaleSilhouette?.(nextWidth);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }}
                onBlur={() => {
                  silhouetteWidthFocused.current = false;
                  const parsed = Number(silhouetteWidthText);
                  if (Number.isFinite(parsed) && parsed > 0) {
                    onRescaleSilhouette?.(parsed);
                  }
                  setSilhouetteWidthText(formatWidthInput(silhouette.width_mm));
                }}
              />
              <span className="chat-silhouette__unit">mm</span>
            </label>
            <select
              className="chat-silhouette__plane"
              aria-label="Silhouette plane"
              value={silhouette.plane}
              onChange={(event) =>
                onChangeSilhouettePlane?.(event.currentTarget.value as SketchPlane)
              }
            >
              <option value="XZ">XZ</option>
              <option value="XY">XY</option>
              <option value="YZ">YZ</option>
            </select>
            <button
              type="button"
              className="chat-silhouette__clear"
              aria-label="Remove traced silhouette"
              onClick={onClearSilhouette}
            >
              <X size={13} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {silhouetteError ? (
          <p className="chat-silhouette__error" role="alert">
            {silhouetteError}
          </p>
        ) : null}

        <label className="visually-hidden" htmlFor="composer-input">
          Message Dawn CAD
        </label>
        <textarea
          ref={textAreaRef}
          id="composer-input"
          data-composer-input="true"
          className="chat-composer__textarea"
          placeholder="Ask Dawn CAD to design or explain…"
          value={draft}
          rows={2}
          maxLength={MAX_PROMPT_LENGTH * 2}
          disabled={sending}
          aria-label="Message Dawn CAD"
          aria-describedby={`${helpId} ${counterId}`}
          aria-invalid={overLimit ? true : undefined}
          onChange={(event) => {
            recall.current = null;
            onDraftChange(event.currentTarget.value);
          }}
          onPaste={(event) => {
            const text = event.clipboardData.getData('text/plain');
            if (!text) return;
            event.preventDefault();
            insertPlainText(text);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const area = event.currentTarget;
            const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
            const caret = area.selectionStart === area.selectionEnd ? area.selectionStart : -1;
            // Up on the first line walks back through earlier prompts, down on
            // the last line walks forward and ends at the draft you had.
            if (plain && event.key === 'ArrowUp' && history.length > 0 && caret >= 0 && !area.value.slice(0, caret).includes('\n')) {
              const state = recall.current ?? { index: history.length, saved: area.value };
              if (state.index > 0) {
                event.preventDefault();
                state.index -= 1;
                recall.current = state;
                showRecalled(history[state.index]!);
              }
              return;
            }
            if (plain && event.key === 'ArrowDown' && recall.current && caret >= 0 && !area.value.slice(caret).includes('\n')) {
              event.preventDefault();
              const state = recall.current;
              state.index += 1;
              if (state.index >= history.length) {
                recall.current = null;
                showRecalled(state.saved);
              } else {
                showRecalled(history[state.index]!);
              }
              return;
            }
            if (sendShortcut === 'enter' && event.key === 'Enter' && !event.shiftKey && !(event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              recall.current = null;
              if (canSend) onSend();
            }
          }}
        />

        <div className="chat-composer__toolbar">
          <div className="chat-composer__left">
            <ProviderPicker
              providers={providers}
              providerId={providerId}
              onProviderChange={onProviderChange}
              models={models}
              modelId={modelId}
              onModelChange={onModelChange}
              modelsLoading={modelsLoading}
              modelsError={modelsError}
              onReloadModels={onReloadModels}
              consentRequired={consentRequired}
              consentGranted={consentGranted}
              onConsentChange={onConsentChange}
              offline={offline}
              disabled={sending}
              onOpenProviderSettings={onOpenProviderSettings}
            />
            <CadPicker
              cadProviders={cadProviders}
              cadProviderId={cadProviderId}
              onCadProviderChange={onCadProviderChange}
              loading={cadLoading}
              error={cadError}
              disabled={sending}
              openToken={cadPickerOpenToken}
            />
            {onAttachReferenceStep ? (
              <>
                <input
                  ref={stepInputRef}
                  type="file"
                  accept=".step,.stp"
                  className="visually-hidden"
                  aria-label="Choose a reference STEP file"
                  onChange={(event) => {
                    const input = event.currentTarget;
                    const file = input.files?.[0];
                    if (file) onAttachReferenceStep(file);
                    input.value = '';
                  }}
                />
                <button
                  type="button"
                  className="chat-attach-step"
                  disabled={sending || attachingStep || offline}
                  aria-busy={attachingStep || undefined}
                  title="Attach a reference STEP file to design around"
                  onClick={() => stepInputRef.current?.click()}
                >
                  <Paperclip size={13} strokeWidth={1.5} aria-hidden="true" />
                  Attach STEP
                </button>
              </>
            ) : null}
            {onAttachDatasheet ? (
              <>
                <input
                  ref={datasheetInputRef}
                  type="file"
                  accept=".pdf,application/pdf"
                  className="visually-hidden"
                  aria-label="Choose a PDF datasheet file"
                  onChange={(event) => {
                    const input = event.currentTarget;
                    const file = input.files?.[0];
                    if (file) onAttachDatasheet(file);
                    input.value = '';
                  }}
                />
                <button
                  type="button"
                  className="chat-attach-pdf"
                  disabled={sending || attachingDatasheet || offline}
                  aria-busy={attachingDatasheet || undefined}
                  title="Attach a local PDF datasheet to extract engineering specs"
                  onClick={() => datasheetInputRef.current?.click()}
                >
                  <FileText size={13} strokeWidth={1.5} aria-hidden="true" />
                  Attach PDF
                </button>
              </>
            ) : null}
            <input
              ref={imageInputRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml"
              className="visually-hidden"
              aria-label="Choose an image file"
              onChange={(event) => {
                const input = event.currentTarget;
                const file = input.files?.[0];
                if (file) onAttachSilhouette?.(file);
                input.value = '';
              }}
            />
            <button
              type="button"
              className="chat-attach-image"
              disabled={sending || attachingSilhouette}
              aria-busy={attachingSilhouette || undefined}
              title="Trace a blueprint, side view or photo into an exact polygon profile (local, free)"
              onClick={() => imageInputRef.current?.click()}
            >
              <ImageIcon size={13} strokeWidth={1.5} aria-hidden="true" />
              Attach Image
            </button>
            <button
              type="button"
              className="chat-attach-find"
              disabled={sending || refLoading}
              aria-expanded={refOpen}
              title="Find a free Wikimedia Commons reference image to trace"
              onClick={toggleReferencePanel}
            >
              <Search size={13} strokeWidth={1.5} aria-hidden="true" />
              Find Ref
            </button>
            {onToggleConceptMode ? (
              <button
                type="button"
                className="chat-concept-toggle"
                aria-pressed={Boolean(conceptMode)}
                data-active={conceptMode ? 'true' : 'false'}
                disabled={sending}
                title="Concept mode: look up public reference dimensions and estimate missing sub-part sizes for quick multi-part starting points (verify before manufacture)"
                onClick={onToggleConceptMode}
              >
                <Compass size={13} strokeWidth={1.5} aria-hidden="true" />
                Concept
              </button>
            ) : null}
          </div>
          <div className="chat-composer__right">
            <span
              id={counterId}
              className={Array.from(draft).length >= MAX_PROMPT_LENGTH - 296 ? 'chat-counter' : 'visually-hidden'}
              data-over={overLimit ? 'true' : 'false'}
              aria-live={Array.from(draft).length >= MAX_PROMPT_LENGTH - 296 ? 'polite' : 'off'}
            >
              {formatCount(Array.from(draft).length)} / {formatCount(MAX_PROMPT_LENGTH)}
              {overLimit ? ' · too long' : ''}
            </span>
            <span className="chat-composer__keyhint">
              <KeyHint keys={sendShortcut === 'enter' ? 'enter' : 'mod+enter'} />
            </span>
            {sending ? (
              <button
                type="button"
                className="chat-send chat-send--stop"
                aria-label="Stop"
                title="Stop this turn. The backend may still finish a build that has started."
                onClick={onStop}
              >
                <Square size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className="chat-send"
                aria-label="Send message"
                title="Send message"
                disabled={!canSend}
                onClick={onSend}
              >
                <ArrowUp size={16} strokeWidth={1.5} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {refOpen ? (
          <div className="chat-reference-panel" role="region" aria-label="Wikimedia reference images">
            <div className="chat-reference-panel__header">
              <span className="chat-reference-panel__title">Free Wikimedia reference images</span>
              <button
                type="button"
                className="chat-reference-panel__close"
                aria-label="Close reference images"
                onClick={closeReferencePanel}
              >
                <X size={13} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </div>
            {draft.trim().length === 0 ? (
              <form
                className="chat-reference-panel__form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void runReferenceSearch(refQuery);
                }}
              >
                <input
                  className="chat-reference-panel__query"
                  type="text"
                  aria-label="Reference image query"
                  placeholder="e.g. bicycle side view"
                  value={refQuery}
                  onChange={(event) => setRefQuery(event.currentTarget.value)}
                />
                <button type="submit" className="chat-reference-panel__search" disabled={refLoading}>
                  Search
                </button>
              </form>
            ) : null}
            {refLoading ? (
              <p className="chat-reference-panel__note" role="status">
                Searching Wikimedia Commons…
              </p>
            ) : null}
            {refOffline ? (
              <p className="chat-reference-panel__note" role="status">
                Reference image search is offline. Connect to the internet to search Wikimedia Commons.
              </p>
            ) : null}
            {refError ? (
              <p className="chat-reference-panel__error" role="alert">
                {refError}
              </p>
            ) : null}
            {!refLoading && !refOffline && !refError && refSearched && refImages.length === 0 ? (
              <p className="chat-reference-panel__note" role="status">
                No reference images found.
              </p>
            ) : null}
            {refImages.length > 0 ? (
              <ul className="chat-reference-panel__list">
                {refImages.map((image) => {
                  const thumbnail = refThumbs[image.thumb_url];
                  const tracing = refTracingUrl === image.thumb_url;
                  return (
                    <li key={image.thumb_url} className="chat-reference-panel__item">
                      <button
                        type="button"
                        className="chat-reference-result"
                        disabled={refTracingUrl !== null}
                        aria-busy={tracing || undefined}
                        onClick={() => void traceReferenceImage(image)}
                      >
                        {thumbnail ? (
                          <img
                            className="chat-reference-result__thumb"
                            src={thumbnail}
                            alt={image.title}
                            width={56}
                            height={40}
                          />
                        ) : (
                          <span
                            className="chat-reference-result__thumb chat-reference-result__thumb--placeholder"
                            aria-hidden="true"
                          >
                            <ImageIcon size={14} strokeWidth={1.5} />
                          </span>
                        )}
                        <span className="chat-reference-result__body">
                          <span className="chat-reference-result__title">{image.title}</span>
                          <span className="chat-reference-result__meta">
                            {image.width} × {image.height}
                          </span>
                        </span>
                        <span className="chat-reference-result__action">
                          {tracing ? 'Tracing…' : 'Trace'}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        ) : null}

        {consentRequired && !consentGranted ? (
          <div className="chat-composer__consent">
            <ConsentControl
              required={consentRequired}
              granted={consentGranted}
              providerId={providerId}
              onConsentChange={onConsentChange}
              disabled={sending}
            />
          </div>
        ) : null}

        {cadProviderId === null && providerId !== null && providerId !== 'local' && !sending ? (
          <p className="chat-no-cad" role="status">
            <Info size={13} strokeWidth={1.5} className="chat-no-cad__icon" aria-hidden="true" />
            <span>
              No CAD tool selected: Dawn will only chat and nothing is built. Choose one with the CAD
              button to build.
            </span>
          </p>
        ) : null}

        {blockedReason && !sending ? (
          <p
            className={
              trimmed.length === 0 && !overLimit ? 'chat-blocked chat-blocked--quiet' : 'chat-blocked'
            }
            role="status"
          >
            {blockedReason}
          </p>
        ) : null}

        <p className="visually-hidden" id={helpId}>
          {RECENT_CONTEXT_SUMMARY}
        </p>
      </div>
    </div>
  );
}
