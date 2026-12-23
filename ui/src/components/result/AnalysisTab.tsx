import { AlertTriangle, CheckCircle2, LoaderCircle, ShieldAlert, Wrench } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';

import type { AnalysisFeedbackContext, DesignResult } from '../../api/types';
import { listAnalysisSolvers, runAnalysis } from '../../api/analysis';
import type {
  AnalysisRunResult,
  AnalysisRunStatus,
  AnalysisSolverRecord,
  BoundaryFace,
} from '../../api/analysis';
import { formatApiError } from '../../api/errors';
import { EM_DASH, formatCount, formatDuration, formatNumber } from '../../lib/format';
import { useConversations } from '../../state/conversations';
import { usePreferences } from '../../state/preferences';
import { useRouting } from '../../state/routing';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { Input } from '../shared/Input';
import { toastSuccess } from '../shared/Toast';

const MATERIALS = [
  '6061-T6',
  '7075-T6',
  '4140',
  '1018',
  '304',
  '316L',
  'C93200',
  'Ti-6Al-4V',
  'PLA',
  'PETG',
  'ABS',
  'PA12',
  'POM',
] as const;

const FACE_OPTIONS: readonly { value: BoundaryFace; label: string }[] = [
  { value: 'min_z', label: 'Bottom (-Z)' },
  { value: 'max_z', label: 'Top (+Z)' },
  { value: 'min_x', label: 'Left (-X)' },
  { value: 'max_x', label: 'Right (+X)' },
  { value: 'min_y', label: 'Front (-Y)' },
  { value: 'max_y', label: 'Back (+Y)' },
];

type DirectionValue = '-Z' | '+Z' | '-Y' | '+Y' | '-X' | '+X';

const DIRECTIONS: readonly {
  value: DirectionValue;
  label: string;
  vector: [number, number, number];
}[] = [
  { value: '-Z', label: '-Z Down', vector: [0, 0, -1] },
  { value: '+Z', label: '+Z Up', vector: [0, 0, 1] },
  { value: '-Y', label: '-Y', vector: [0, -1, 0] },
  { value: '+Y', label: '+Y', vector: [0, 1, 0] },
  { value: '-X', label: '-X', vector: [-1, 0, 0] },
  { value: '+X', label: '+X', vector: [1, 0, 0] },
];

const STATUS_LABEL: Record<AnalysisRunStatus, string> = {
  pass: 'PASS',
  fail: 'FAIL',
  solver_unavailable: 'SOLVER UNAVAILABLE',
  error: 'ERROR',
};

function statusTone(status: AnalysisRunStatus): 'success' | 'danger' | 'warning' {
  if (status === 'pass') return 'success';
  if (status === 'solver_unavailable') return 'warning';
  return 'danger';
}

function defaultMaterial(
  material: string | null | undefined,
  preferredDefault = '6061-T6',
): string {
  const fallback =
    MATERIALS.find((option) => option.toLowerCase() === preferredDefault.trim().toLowerCase()) ??
    '6061-T6';
  if (!material) return fallback;
  const normalized = material.trim().toLowerCase();
  const exact = MATERIALS.find((option) => option.toLowerCase() === normalized);
  if (exact) return exact;
  const ordered = [...MATERIALS].sort((left, right) => right.length - left.length);
  return ordered.find((option) => normalized.includes(option.toLowerCase())) ?? fallback;
}

function parseLoad(text: string): number | null {
  if (text.trim().length === 0) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0 || value > 10_000_000) return null;
  return value;
}

function parseTargetSf(text: string): number | null {
  if (text.trim().length === 0) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0.5 || value > 20) return null;
  return value;
}

type SolvedAnalysisResult = AnalysisRunResult & {
  status: 'pass' | 'fail';
  max_von_mises_mpa: number;
  max_displacement_mm: number;
  safety_factor: number;
  yield_strength_mpa: number;
};

function isSolvedResult(result: AnalysisRunResult): result is SolvedAnalysisResult {
  return (
    (result.status === 'pass' || result.status === 'fail') &&
    result.max_von_mises_mpa !== null &&
    result.max_displacement_mm !== null &&
    result.safety_factor !== null &&
    result.yield_strength_mpa !== null
  );
}

interface AnalysisBoundaryInputs {
  fixedFace: BoundaryFace;
  loadFace: BoundaryFace;
  loadN: number;
  loadDirection: [number, number, number];
}

function toAnalysisFeedbackContext(
  result: AnalysisRunResult,
  inputs: AnalysisBoundaryInputs,
): AnalysisFeedbackContext | null {
  if (!isSolvedResult(result)) return null;
  if (!Number.isFinite(inputs.loadN) || inputs.loadN <= 0) return null;
  const warnings = result.warnings
    .map((entry) =>
      entry
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .trim()
        .slice(0, 256),
    )
    .filter((entry) => entry.length > 0)
    .slice(0, 8);
  return {
    design_id: result.design_id,
    solver: result.solver,
    material: result.material,
    fixed_face: inputs.fixedFace,
    load_face: inputs.loadFace,
    load_n: inputs.loadN,
    load_direction: [
      inputs.loadDirection[0],
      inputs.loadDirection[1],
      inputs.loadDirection[2],
    ],
    target_safety_factor: result.target_safety_factor,
    status: result.status,
    max_von_mises_mpa: result.max_von_mises_mpa,
    max_displacement_mm: result.max_displacement_mm,
    safety_factor: result.safety_factor,
    yield_strength_mpa: result.yield_strength_mpa,
    ...(result.node_count !== null ? { node_count: result.node_count } : {}),
    ...(result.element_count !== null ? { element_count: result.element_count } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

function passRevisionPrompt(
  result: AnalysisRunResult,
  loadN: number,
  loadFace: BoundaryFace,
): string | null {
  if (!isSolvedResult(result) || result.status !== 'pass') return null;
  const target = result.target_safety_factor.toFixed(1);
  return `CalculiX FEA passed (peak Von Mises ${result.max_von_mises_mpa.toFixed(1)} MPa, max displacement ${result.max_displacement_mm.toFixed(3)} mm, SF ${result.safety_factor.toFixed(2)} vs target ${target} under ${loadN} N on ${loadFace}). Optimize this design (for example reduce mass or refine features) while keeping SF >= ${target}.`;
}

type SolverProbe =
  | { status: 'loading' }
  | { status: 'ready'; solvers: AnalysisSolverRecord[] }
  | { status: 'error'; message: string };

export interface AnalysisTabProps {
  design: DesignResult;
  /**
   * Optional hook for the surrounding workspace. The tab itself seeds the
   * routing edit base and the active conversation draft; this only lets the
   * workspace open or focus the composer, so the engineer reviews before a
   * turn is ever spent.
   */
  onSendRevisionPrompt?: ((prompt: string) => void) | undefined;
}

/** Live local FEA: CalculiX + Gmsh static structural analysis. */
export function AnalysisTab({ design, onSendRevisionPrompt }: AnalysisTabProps) {
  const baseId = useId();
  const preferredMaterial = usePreferences((state) => state.defaultAnalysisMaterial);
  const preferredSf = usePreferences((state) => state.defaultSafetyFactor);
  const [probe, setProbe] = useState<SolverProbe>({ status: 'loading' });
  const [material, setMaterial] = useState<string>(() =>
    defaultMaterial(design.material, preferredMaterial),
  );
  const [fixedFace, setFixedFace] = useState<BoundaryFace>('min_z');
  const [loadFace, setLoadFace] = useState<BoundaryFace>('max_z');
  const [loadText, setLoadText] = useState('200');
  const [direction, setDirection] = useState<DirectionValue>('-Z');
  const [targetSfText, setTargetSfText] = useState(() => preferredSf.toFixed(1));
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<AnalysisRunResult | null>(null);
  const [lastRunInputs, setLastRunInputs] = useState<AnalysisBoundaryInputs | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const runAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setProbe({ status: 'loading' });
    listAnalysisSolvers(controller.signal)
      .then((solvers) => {
        if (alive) setProbe({ status: 'ready', solvers });
      })
      .catch((error: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setProbe({ status: 'error', message: formatApiError(error) });
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    setRunning(false);
    setMaterial(defaultMaterial(design.material, preferredMaterial));
    setTargetSfText(preferredSf.toFixed(1));
    setResult(null);
    setLastRunInputs(null);
    setRunError(null);
  }, [design.design_id, design.material, preferredMaterial, preferredSf]);

  useEffect(
    () => () => {
      runAbortRef.current?.abort();
    },
    [],
  );

  const solver =
    probe.status === 'ready'
      ? (probe.solvers.find((entry) => entry.id === 'calculix') ?? probe.solvers[0] ?? null)
      : null;

  const loadN = parseLoad(loadText);
  const targetSf = parseTargetSf(targetSfText);
  const facesCollide = fixedFace === loadFace;
  const inputsValid = loadN !== null && targetSf !== null;
  const canRun = !running && !facesCollide && inputsValid;
  const directionVector =
    DIRECTIONS.find((entry) => entry.value === direction)?.vector ?? [0, 0, -1];

  const revisionPrompt =
    result !== null &&
    result.status === 'fail' &&
    typeof result.revision_prompt === 'string' &&
    result.revision_prompt.trim().length > 0
      ? result.revision_prompt
      : null;

  async function runAnalysisNow(): Promise<void> {
    if (running) return;
    if (facesCollide) {
      setRunError('Fixed face and load face must differ.');
      return;
    }
    if (loadN === null) {
      setRunError('Load magnitude must be a positive number up to 10,000,000 N.');
      return;
    }
    if (targetSf === null) {
      setRunError('Target safety factor must be between 0.5 and 20.0.');
      return;
    }
    const controller = new AbortController();
    runAbortRef.current?.abort();
    runAbortRef.current = controller;
    const targetConversationId = useConversations.getState().activeId;
    const runInputs: AnalysisBoundaryInputs = {
      fixedFace,
      loadFace,
      loadN,
      loadDirection: [directionVector[0], directionVector[1], directionVector[2]],
    };
    setRunning(true);
    setRunError(null);
    setResult(null);
    setLastRunInputs(null);
    try {
      const response = await runAnalysis(
        {
          design_id: design.design_id,
          material,
          fixed_face: runInputs.fixedFace,
          load_face: runInputs.loadFace,
          load_n: runInputs.loadN,
          load_direction: runInputs.loadDirection,
          target_safety_factor: targetSf,
        },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setResult(response);
        setLastRunInputs(runInputs);
        const ctx = toAnalysisFeedbackContext(response, runInputs);
        if (ctx && targetConversationId && usePreferences.getState().analysisAutoFeedback) {
          useRouting.getState().setAnalysisContext(targetConversationId, ctx);
        }
      }
    } catch (error: unknown) {
      if (!controller.signal.aborted) setRunError(formatApiError(error));
    } finally {
      if (runAbortRef.current === controller) {
        runAbortRef.current = null;
        if (!controller.signal.aborted) setRunning(false);
      }
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void runAnalysisNow();
  }

  function currentFeedbackContext(): AnalysisFeedbackContext | null {
    if (result === null || lastRunInputs === null) return null;
    return toAnalysisFeedbackContext(result, lastRunInputs);
  }

  function proposeFix(prompt: string): void {
    const conversations = useConversations.getState();
    const conversationId = conversations.activeId ?? conversations.create().id;
    const ctx = currentFeedbackContext();
    if (ctx) useRouting.getState().setAnalysisContext(conversationId, ctx);
    const routing = useRouting.getState();
    routing.beginEdit(design.design_id);
    useConversations.getState().setDraft(conversationId, prompt);
    toastSuccess(
      'CAD fix draft ready',
      'Review the prompt in the chat composer before sending.',
    );
    onSendRevisionPrompt?.(prompt);
  }

  function useFeaDataInChat(): void {
    if (result === null || result.status !== 'pass' || lastRunInputs === null) return;
    const prompt = passRevisionPrompt(result, lastRunInputs.loadN, lastRunInputs.loadFace);
    if (prompt === null) return;
    const conversations = useConversations.getState();
    const conversationId = conversations.activeId ?? conversations.create().id;
    const ctx = currentFeedbackContext();
    if (ctx) useRouting.getState().setAnalysisContext(conversationId, ctx);
    const routing = useRouting.getState();
    routing.beginEdit(design.design_id);
    const conversation = useConversations
      .getState()
      .items.find((item) => item.id === conversationId);
    if (conversation && conversation.draft.trim().length === 0) {
      useConversations.getState().setDraft(conversationId, prompt);
    }
    toastSuccess(
      'FEA data attached',
      'Review the prompt in the chat composer before sending.',
    );
    onSendRevisionPrompt?.(prompt);
  }

  const meshValue =
    result !== null && result.node_count === null && result.element_count === null
      ? EM_DASH
      : `${formatCount(result?.node_count)} / ${formatCount(result?.element_count)}`;

  return (
    <div className="result-scroll result-analysis">
      <div
        className="analysis-readiness"
        data-state={
          probe.status === 'loading'
            ? 'loading'
            : probe.status === 'error'
              ? 'unavailable'
              : solver?.available
                ? 'ready'
                : 'unavailable'
        }
        role="status"
        aria-label="Analysis solver readiness"
      >
        {probe.status === 'loading' ? (
          <LoaderCircle
            className="analysis-readiness__icon analysis-readiness__spinner"
            size={15}
            strokeWidth={1.5}
            aria-hidden="true"
          />
        ) : probe.status === 'error' || !solver?.available ? (
          <ShieldAlert
            className="analysis-readiness__icon"
            size={15}
            strokeWidth={1.5}
            aria-hidden="true"
          />
        ) : (
          <CheckCircle2
            className="analysis-readiness__icon"
            size={15}
            strokeWidth={1.5}
            aria-hidden="true"
          />
        )}
        <div className="analysis-readiness__copy">
          {probe.status === 'loading' ? (
            <span className="analysis-readiness__title">Probing local analysis solver…</span>
          ) : probe.status === 'error' ? (
            <>
              <span className="analysis-readiness__title">Solver unavailable</span>
              <span className="analysis-readiness__reason">{probe.message}</span>
            </>
          ) : solver === null ? (
            <>
              <span className="analysis-readiness__title">Solver unavailable</span>
              <span className="analysis-readiness__reason">
                No analysis solver was reported by the backend.
              </span>
            </>
          ) : solver.available ? (
            <>
              <span className="analysis-readiness__title">CalculiX + Gmsh ready</span>
              {solver.version ? (
                <span className="analysis-readiness__version">version {solver.version}</span>
              ) : null}
            </>
          ) : (
            <>
              <span className="analysis-readiness__title">Solver unavailable</span>
              <span className="analysis-readiness__reason">
                {solver.reason && solver.reason.trim().length > 0
                  ? solver.reason
                  : 'No reason was reported by the backend.'}
              </span>
            </>
          )}
        </div>
      </div>

      <form
        className="analysis-form"
        aria-label="Static structural FEA"
        onSubmit={handleSubmit}
      >
        <div className="analysis-form__grid">
          <div className="field analysis-form__span">
            <label className="field__label" htmlFor={`${baseId}-material`}>
              Material
            </label>
            <select
              id={`${baseId}-material`}
              className="input analysis-form__select"
              value={material}
              onChange={(event) => setMaterial(event.target.value)}
            >
              {MATERIALS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label className="field__label" htmlFor={`${baseId}-fixed-face`}>
              Fixed face
            </label>
            <select
              id={`${baseId}-fixed-face`}
              className="input analysis-form__select"
              value={fixedFace}
              onChange={(event) => setFixedFace(event.target.value as BoundaryFace)}
            >
              {FACE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label className="field__label" htmlFor={`${baseId}-load-face`}>
              Load face
            </label>
            <select
              id={`${baseId}-load-face`}
              className="input analysis-form__select"
              value={loadFace}
              onChange={(event) => setLoadFace(event.target.value as BoundaryFace)}
            >
              {FACE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <Input
            label="Load magnitude (N)"
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            mono
            value={loadText}
            onChange={(event) => setLoadText(event.target.value)}
          />

          <div className="field">
            <label className="field__label" htmlFor={`${baseId}-direction`}>
              Load direction
            </label>
            <select
              id={`${baseId}-direction`}
              className="input analysis-form__select"
              value={direction}
              onChange={(event) => setDirection(event.target.value as DirectionValue)}
            >
              {DIRECTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <Input
            label="Target safety factor"
            type="number"
            inputMode="decimal"
            min={0.5}
            max={20}
            step={0.1}
            mono
            value={targetSfText}
            onChange={(event) => setTargetSfText(event.target.value)}
          />
        </div>

        {facesCollide ? (
          <p className="analysis-form__hint">Fixed face and load face must differ.</p>
        ) : null}
        {loadN === null ? (
          <p className="analysis-form__hint">Load must be a positive number up to 10,000,000 N.</p>
        ) : null}
        {targetSf === null ? (
          <p className="analysis-form__hint">Target safety factor must be between 0.5 and 20.0.</p>
        ) : null}

        <div className="analysis-form__actions">
          <Button
            type="button"
            variant="primary"
            loading={running}
            disabled={!canRun}
            onClick={() => {
              void runAnalysisNow();
            }}
          >
            Run FEA
          </Button>
          {running ? (
            <span className="analysis-form__running mono-small" role="status">
              Solving with CalculiX + Gmsh…
            </span>
          ) : null}
        </div>
      </form>

      {runError ? (
        <div className="notice notice--error analysis-run-error" role="alert">
          <span>{runError}</span>
        </div>
      ) : null}

      {result !== null ? (
        <section className="analysis-result" aria-label="Analysis result">
          <div className="analysis-result__head">
            <Badge tone={statusTone(result.status)}>{STATUS_LABEL[result.status]}</Badge>
            <span className="analysis-result__meta mono-small">
              {result.solver}
              {result.solver_version ? ` ${result.solver_version}` : ''} ·{' '}
              {formatDuration(result.elapsed_ms)}
            </span>
          </div>

          <div className="analysis-kpis" aria-label="FEA results">
            <div className="analysis-kpi">
              <span className="analysis-kpi__label">Peak Von Mises</span>
              <span className="analysis-kpi__value mono">
                {result.max_von_mises_mpa === null
                  ? EM_DASH
                  : `${formatNumber(result.max_von_mises_mpa)} MPa`}
              </span>
            </div>
            <div className="analysis-kpi">
              <span className="analysis-kpi__label">Max Displacement</span>
              <span className="analysis-kpi__value mono">
                {result.max_displacement_mm === null
                  ? EM_DASH
                  : `${formatNumber(result.max_displacement_mm)} mm`}
              </span>
            </div>
            <div className="analysis-kpi">
              <span className="analysis-kpi__label">Safety Factor</span>
              <span className="analysis-kpi__value mono">
                {result.safety_factor === null ? EM_DASH : formatNumber(result.safety_factor)}
              </span>
              <span className="analysis-kpi__meta mono-small">
                vs target {formatNumber(result.target_safety_factor)}
              </span>
            </div>
            <div className="analysis-kpi">
              <span className="analysis-kpi__label">Mesh</span>
              <span className="analysis-kpi__value mono">{meshValue}</span>
            </div>
          </div>

          <p className="analysis-result__summary">{result.summary}</p>

          <div className="analysis-result__block">
            <div className="panel-section-title">Warnings</div>
            {result.warnings.length === 0 ? (
              <p className="analysis-result__muted">No warnings reported.</p>
            ) : (
              <ul className="analysis-warnings">
                {result.warnings.map((warning, index) => (
                  <li key={`${warning}-${index}`}>
                    <AlertTriangle size={13} strokeWidth={1.5} aria-hidden="true" />
                    <span>{warning}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {revisionPrompt !== null && onSendRevisionPrompt ? (
            <div className="analysis-result__fix">
              <Button
                variant="primary"
                leadingIcon={<Wrench size={13} strokeWidth={1.5} aria-hidden="true" />}
                onClick={() => proposeFix(revisionPrompt)}
              >
                Propose CAD Fix in Chat
              </Button>
              <p className="analysis-result__fix-note">
                Fills the chat draft with the FEA revision prompt and selects this design as the
                edit base. Review the prompt before sending.
              </p>
            </div>
          ) : null}

          {result.status === 'pass' && isSolvedResult(result) ? (
            <div className="analysis-result__fix">
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<CheckCircle2 size={13} strokeWidth={1.5} aria-hidden="true" />}
                onClick={useFeaDataInChat}
              >
                Use FEA Data in Chat
              </Button>
              <p className="analysis-result__fix-note">
                Attaches the measured FEA context to the chat draft so the next revision keeps the
                same material, boundary conditions and safety factor target.
              </p>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
