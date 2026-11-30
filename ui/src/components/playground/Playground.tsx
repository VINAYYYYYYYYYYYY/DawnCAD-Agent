import {
  Box,
  Circle,
  Cylinder,
  FileUp,
  Maximize2,
  RotateCcw,
  TriangleAlert,
  Upload,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

import { formatApiError } from '../../api/errors';
import { exportPrimitive } from '../../api/export';
import type {
  DesignResult,
  CadProviderRecord,
  HealthResponse,
  ImportResponse,
  PreviewResponse,
} from '../../api/types';
import { verifyBytesDigest } from '../../lib/artifact-integrity';
import { downloadBytes, downloadText } from '../../lib/download';
import {
  boundsSize,
  formatBytes,
  formatCount,
  formatDigest,
  formatDimensions,
} from '../../lib/format';
import type { ExportFormat } from '../../lib/ids';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { CopyButton } from '../shared/CopyButton';
import { EmptyState } from '../shared/EmptyState';
import { toastError, toastSuccess } from '../shared/Toast';
import {
  PREVIEW_DEBOUNCE_MS,
  PRIMITIVE_FIELDS,
  PRIMITIVE_KINDS,
  PRIMITIVE_LABELS,
  allDefaultDrafts,
  defaultDrafts,
  sliderValue,
  validateDrafts,
} from './primitive';
import type { PrimitiveKind, PrimitiveSurface } from './primitive';
import { PlaygroundScene } from './PlaygroundScene';
import type { PlaygroundSceneHandle } from './PlaygroundScene';
import '../../styles/playground.css';
import { EngineeringWorkbench } from './EngineeringWorkbench';

export type { PrimitiveKind };

export interface PlaygroundProps {
  health: HealthResponse | null;
  designs?: readonly DesignResult[];
  onOpenDesign?(designId: string): void;
  cadProviders: readonly CadProviderRecord[];
  cadLoading: boolean;
  cadError: string | null;
  preview: PreviewResponse | null;
  previewing: boolean;
  previewError: string | null;
  onPreview(kind: PrimitiveKind, parameters: Record<string, number>): void;
  imported: ImportResponse | null;
  importing: boolean;
  importError: string | null;
  onImportStep(file: File): void;
  stepAvailable: boolean;

  /* Additive, optional integration props. */
  /**
   * Show the in-place STEP picker. The SPEC §5.9 home for the import action is
   * the composer; this stays off unless integration opts in.
   */
  showImportPicker?: boolean | undefined;
  onClearImport?: (() => void) | undefined;
  /** Route the export to the app's Export dialog instead of downloading here. */
  onExport?:
    | ((
        kind: PrimitiveKind,
        parameters: Record<string, number>,
        format: ExportFormat,
      ) => void | Promise<void>)
    | undefined;
  /** Open the app's Export dialog with the primitive section focused. */
  onOpenHandoff?:
    | ((kind: PrimitiveKind, parameters: Record<string, number>) => void)
    | undefined;
}

const KIND_ICONS = {
  box: Box,
  cylinder: Cylinder,
  sphere: Circle,
} as const;

const SURFACES: readonly { value: PrimitiveSurface; label: string }[] = [
  { value: 'shaded', label: 'Shaded' },
  { value: 'flat', label: 'Flat' },
  { value: 'wireframe', label: 'Wire' },
];

interface SegmentedProps<T extends string> {
  label: string;
  value: T;
  options: readonly { value: T; label: string; icon?: typeof Box }[];
  onChange(value: T): void;
  disabled?: boolean;
}

/** A keyboard-complete pressed-button segmented control. */
function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: SegmentedProps<T>) {
  const refs = useRef(new Map<T, HTMLButtonElement>());
  const move = (direction: 1 | -1, current: T): void => {
    if (options.length === 0) return;
    const index = options.findIndex((option) => option.value === current);
    const next = options[(index + direction + options.length) % options.length];
    if (!next) return;
    onChange(next.value);
    refs.current.get(next.value)?.focus();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, current: T): void => {
    if (disabled) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      move(1, current);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      move(-1, current);
    } else if (event.key === 'Home') {
      event.preventDefault();
      const first = options[0];
      if (first) {
        onChange(first.value);
        refs.current.get(first.value)?.focus();
      }
    } else if (event.key === 'End') {
      event.preventDefault();
      const last = options[options.length - 1];
      if (last) {
        onChange(last.value);
        refs.current.get(last.value)?.focus();
      }
    }
  };

  return (
    <div className="playground-segmented" role="group" aria-label={label}>
      {options.map((option) => {
        const Icon = option.icon;
        const pressed = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              if (node) refs.current.set(option.value, node);
              else refs.current.delete(option.value);
            }}
            type="button"
            className="playground-segmented__option"
            aria-pressed={pressed}
            data-active={pressed ? 'true' : 'false'}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, option.value)}
          >
            {Icon ? <Icon size={14} strokeWidth={1.5} aria-hidden="true" /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function ParameterField({
  field,
  raw,
  error,
  disabled,
  onChange,
}: {
  field: (typeof PRIMITIVE_FIELDS)[PrimitiveKind][number];
  raw: string;
  error: string | undefined;
  disabled: boolean;
  onChange(value: string): void;
}) {
  const id = useId();
  const describedBy = error ? `${id}-error` : undefined;
  return (
    <div className="playground-field" data-field={field.key}>
      <div className="playground-field__head">
        <label className="playground-field__label" htmlFor={id}>
          {field.label}
        </label>
        {field.unit ? <span className="playground-field__unit">{field.unit}</span> : null}
      </div>
      <div className="playground-field__row">
        <input
          id={id}
          className="input playground-field__input"
          type="number"
          inputMode={field.integer ? 'numeric' : 'decimal'}
          min={field.min}
          max={field.max}
          step={field.step}
          value={raw}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value)}
        />
        <span className="playground-field__range">
          {field.min}–{field.max}
        </span>
      </div>
      <input
        className="playground-field__slider"
        type="range"
        min={field.min}
        max={field.max}
        step={field.step}
        value={sliderValue(field, raw)}
        disabled={disabled}
        aria-label={`${field.label} slider`}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? (
        <p className="playground-field__error" id={describedBy} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function Playground({
  health,
  designs = [],
  onOpenDesign,
  cadProviders,
  cadLoading,
  cadError,
  preview,
  previewing,
  previewError,
  onPreview,
  imported,
  importing,
  importError,
  onImportStep,
  stepAvailable,
  showImportPicker = false,
  onClearImport,
  onExport,
  onOpenHandoff,
}: PlaygroundProps) {
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [kind, setKind] = useState<PrimitiveKind>('box');
  const [drafts, setDrafts] = useState(() => allDefaultDrafts());
  const [surface, setSurface] = useState<PrimitiveSurface>('shaded');
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{
    filename: string;
    bytes: number;
    digest: string | null;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const sceneRef = useRef<PlaygroundSceneHandle | null>(null);
  const onPreviewRef = useRef(onPreview);
  onPreviewRef.current = onPreview;

  const currentDrafts = drafts[kind];
  const validation = useMemo(
    () => validateDrafts(kind, currentDrafts),
    [kind, currentDrafts],
  );
  const signature = useMemo(
    () => PRIMITIVE_FIELDS[kind].map((field) => currentDrafts[field.key] ?? '').join('|'),
    [kind, currentDrafts],
  );
  const parameters = validation.parameters;
  const importShown = imported !== null;
  const controlsDisabled = importShown;
  const hasErrors = Object.keys(validation.errors).length > 0;

  useEffect(() => {
    if (importShown) return undefined;
    if (!parameters) return undefined;
    const next = parameters;
    const timer = window.setTimeout(() => {
      onPreviewRef.current(kind, next);
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [importShown, kind, parameters, signature]);

  const activeView = imported ? imported.view : preview;
  const mesh = useMemo(
    () =>
      activeView
        ? {
            positions: activeView.positions,
            normals: activeView.normals,
            indices: activeView.indices,
            bounds: activeView.bounds,
          }
        : null,
    [activeView],
  );
  const hasMesh =
    mesh !== null && mesh.positions.length >= 3 && mesh.indices.length >= 3;
  const triangles = mesh ? Math.floor(mesh.indices.length / 3) : null;
  const bounds = activeView ? boundsSize(activeView.bounds) : null;
  const warnings = imported ? imported.warnings : (preview?.warnings ?? []);
  const availableCad = cadProviders.filter((provider) => provider.available).length;

  const updateField = (key: string, value: string): void => {
    setDrafts((current) => ({
      ...current,
      [kind]: { ...current[kind], [key]: value },
    }));
    setReceipt(null);
  };

  const resetKind = (): void => {
    setDrafts((current) => ({ ...current, [kind]: defaultDrafts(kind) }));
    setExportError(null);
    setReceipt(null);
  };

  const chooseFile = (): void => {
    fileRef.current?.click();
  };

  const runExport = async (format: ExportFormat): Promise<void> => {
    if (!parameters) return;
    setExporting(format);
    setExportError(null);
    try {
      if (onExport) {
        await onExport(kind, parameters, format);
        return;
      }
      const response = await exportPrimitive({ kind, parameters }, format);
      verifyBytesDigest({
        bytes: response.bytes,
        headerDigest: response.digest,
        expectedDigest: null,
        label: `primitive ${format} export`,
      });
      const fallback = `dawn-cad-playground-${kind}.${format}`;
      const filename = response.filename || fallback;
      downloadBytes(
        response.bytes,
        filename,
        response.contentType ?? 'application/octet-stream',
      );
      setReceipt({
        filename,
        bytes: response.bytes.length,
        digest: response.digest,
      });
      toastSuccess(`Saved ${filename} · ${formatBytes(response.bytes.length)}`);
    } catch (error) {
      const message = formatApiError(error);
      setExportError(message);
      toastError(`Export failed: ${message}`);
    } finally {
      setExporting(null);
    }
  };

  const ariaLabel = hasMesh
    ? `${importShown ? 'View-only STEP import' : 'Primitive preview'}: ${formatCount(
        triangles,
      )} triangles. Drag to orbit, wheel to zoom, arrow keys orbit 15 degrees, plus and minus zoom, and 0 or F fits the model.`
    : 'Playground viewport: no mesh loaded yet.';

  if (workbenchOpen) return <EngineeringWorkbench designs={designs} onClose={() => setWorkbenchOpen(false)} onOpenDesign={(id) => onOpenDesign?.(id)} />;

  return (
    <div className="screen playground">
      <header className="screen__header">
        <div className="screen__heading">
          <h1 className="screen__title">Playground</h1>
          <div className="screen__subline">
            Primitive preview and a view-only STEP import. Nothing here is a saved design.
            {health ? <span>· backend v{health.version}</span> : null}
          </div>
        </div>
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => setWorkbenchOpen(true)}>Inspect a design</button>
        {previewing && !importShown ? (
          <Badge tone="info">Previewing…</Badge>
        ) : null}
        {importing ? <Badge tone="info">Importing…</Badge> : null}
      </header>

      <div className="playground__body">
        <section className="playground__viewport" aria-label="Preview viewport">
          <div className="playground-viewport__bar">
            <div className="playground-viewport__title">
              {importShown ? 'STEP import' : 'Primitive'}
              {triangles !== null ? (
                <span className="playground-viewport__meta">
                  {formatCount(triangles)} triangles
                </span>
              ) : null}
            </div>
            <div className="playground-viewport__tools">
              {hasMesh ? (
                <Button
                  size="sm"
                  variant="ghost"
                  leadingIcon={<Maximize2 size={14} strokeWidth={1.5} />}
                  onClick={() => sceneRef.current?.fit()}
                >
                  Fit
                </Button>
              ) : null}
            </div>
          </div>

          {importShown && imported ? (
            <div className="playground-import" role="status">
              <div className="playground-import__head">
                <Badge tone="warning">View only</Badge>
                <strong>View-only import — this is not a measured design</strong>
              </div>
              <div className="playground-import__facts">
                <span>
                  Digest{' '}
                  <span className="playground-mono" title={imported.step_sha256}>
                    {formatDigest(imported.step_sha256)}
                  </span>
                </span>
                <span>·</span>
                <span>
                  {formatCount(imported.solids)}{' '}
                  {imported.solids === 1 ? 'solid' : 'solids'}
                </span>
                <CopyButton
                  value={imported.step_sha256}
                  label="STEP digest"
                  toastMessage="Copied STEP digest"
                />
                {onClearImport ? (
                  <Button size="sm" variant="ghost" onClick={onClearImport}>
                    Clear import
                  </Button>
                ) : (
                  <span className="playground-import__hint">
                    Clear the import in the composer to return to the primitive.
                  </span>
                )}
              </div>
              {imported.warnings.length > 0 ? (
                <ul className="playground-warnings">
                  {imported.warnings.map((warning, index) => (
                    <li key={`${warning}-${index}`}>{warning}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {previewError ? (
            <div className="notice notice--warning playground-notice" role="status">
              <TriangleAlert size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>{previewError}. The last good mesh stays on screen.</span>
            </div>
          ) : null}
          {importError ? (
            <div className="notice notice--error playground-notice" role="alert">
              <TriangleAlert size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>{importError}</span>
            </div>
          ) : null}

          <div className="playground-viewport__stage">
            {hasMesh && mesh ? (
              <PlaygroundScene
                ref={sceneRef}
                mesh={mesh}
                surface={surface}
                ariaLabel={ariaLabel}
              />
            ) : (
              <EmptyState
                icon={Box}
                title={importShown ? 'No import mesh' : 'No preview yet'}
                description={
                  importShown
                    ? 'The import response did not contain triangles.'
                    : 'Change a parameter or choose a kind; the backend’s mesh appears here.'
                }
              />
            )}
            {previewing && !importShown ? (
              <div className="playground-viewport__status" role="status">
                Previewing the primitive…
              </div>
            ) : null}
            {importing ? (
              <div className="playground-viewport__status" role="status">
                Importing the STEP file…
              </div>
            ) : null}
            {hasMesh && !importShown ? (
              <div className="playground-viewport__caption">
                The mesh is exactly the backend&apos;s display triangulation. It is not a measured
                design.
              </div>
            ) : null}
          </div>
        </section>

        <aside className="playground__panel" aria-label="Primitive parameters">
          <div className="playground-panel__section">
            <h2 className="playground-panel__title">Primitive</h2>
            <Segmented<PrimitiveKind>
              label="Primitive kind"
              value={kind}
              onChange={setKind}
              disabled={controlsDisabled}
              options={PRIMITIVE_KINDS.map((value) => ({
                value,
                label: PRIMITIVE_LABELS[value],
                icon: KIND_ICONS[value],
              }))}
            />
            {importShown ? (
              <p className="playground-panel__hint">
                Parameters are disabled while a view-only STEP import is shown.
              </p>
            ) : null}
            <div className="playground-fields">
              {PRIMITIVE_FIELDS[kind].map((field) => (
                <ParameterField
                  key={`${kind}-${field.key}`}
                  field={field}
                  raw={currentDrafts[field.key] ?? ''}
                  error={validation.errors[field.key]}
                  disabled={controlsDisabled}
                  onChange={(value) => updateField(field.key, value)}
                />
              ))}
            </div>
            {hasErrors ? (
              <p className="playground-panel__hint" role="status">
                Invalid parameters are refused before the request. The last good mesh stays on
                screen.
              </p>
            ) : null}
          </div>

          <div className="playground-panel__section">
            <h2 className="playground-panel__title">Surface</h2>
            <Segmented<PrimitiveSurface>
              label="Surface rendering"
              value={surface}
              onChange={setSurface}
              options={SURFACES}
            />
            <p className="playground-panel__hint">
              A render choice only; it sends no field to the backend.
            </p>
          </div>

          <div className="playground-panel__section">
            <h2 className="playground-panel__title">Readout</h2>
            <dl className="playground-readout">
              <div>
                <dt>Bounds</dt>
                <dd className="playground-mono">{formatDimensions(bounds)}</dd>
              </div>
              <div>
                <dt>Engine</dt>
                <dd className="playground-mono">
                  {importShown ? 'view-only STEP import' : (preview?.engine ?? '—')}
                </dd>
              </div>
              {imported ? <>
                <div><dt>Solids</dt><dd className="playground-mono">{formatCount(imported.solids)}</dd></div>
                <div><dt>Kernel validity</dt><dd>{imported.valid == null ? 'Not reported' : imported.valid ? 'Valid' : 'Invalid'}</dd></div>
                <div><dt>Volume</dt><dd className="playground-mono">{imported.volume_mm3 == null ? 'Not reported' : `${imported.volume_mm3} mm³`}</dd></div>
                <div><dt>Surface area</dt><dd className="playground-mono">{imported.surface_area_mm2 == null ? 'Not reported' : `${imported.surface_area_mm2} mm²`}</dd></div>
                <div><dt>Centroid</dt><dd className="playground-mono">{imported.centroid_mm == null ? 'Not reported' : `${imported.centroid_mm.join(', ')} mm`}</dd></div>
              </> : null}
              <div>
                <dt>Triangles</dt>
                <dd className="playground-mono">{formatCount(triangles)}</dd>
              </div>
            </dl>
            {!importShown && warnings.length > 0 ? (
              <ul className="playground-warnings">
                {warnings.map((warning, index) => (
                  <li key={`${warning}-${index}`}>{warning}</li>
                ))}
              </ul>
            ) : null}
            <p className="playground-panel__hint">
              {importShown
                ? 'Export is disabled while a view-only import is shown. Clear the import to return to the primitive.'
                : 'The preview endpoint reports no volume or surface area, so neither is shown.'}
            </p>
          </div>

          <div className="playground-panel__section">
            <h2 className="playground-panel__title">Actions</h2>
            <div className="playground-actions">
              {imported ? <button type="button" className="btn btn--secondary btn--sm" onClick={() => {
                const report = { format: 'dawn-cad-step-inspection-v1', created_at: new Date().toISOString(),
                  step_sha256: imported.step_sha256, solids: imported.solids, bounds_mm: imported.view.bounds,
                  valid: imported.valid ?? null, volume_mm3: imported.volume_mm3 ?? null,
                  surface_area_mm2: imported.surface_area_mm2 ?? null, centroid_mm: imported.centroid_mm ?? null,
                  measured_by: imported.volume_mm3 != null ? 'OpenCascade' : null, warnings: imported.warnings,
                  limitations: ['Imported STEP is not editable as a saved design.', 'Point measurements from the display mesh are approximate.', 'This report does not constitute an approval.'] };
                downloadText(JSON.stringify(report, null, 2), `dawn-step-inspection-${imported.step_sha256.slice(0, 8)}.json`, 'application/json');
              }}>Export inspection</button> : null}
              <Button
                variant="primary"
                size="sm"
                leadingIcon={<Upload size={14} strokeWidth={1.5} />}
                disabled={!parameters || importShown || exporting !== null || !stepAvailable}
                loading={exporting === 'step'}
                onClick={() => void runExport('step')}
              >
                Export STEP
              </Button>
              <Button
                size="sm"
                disabled={!parameters || importShown || exporting !== null}
                loading={exporting === 'stl'}
                onClick={() => void runExport('stl')}
              >
                Export STL
              </Button>
              <Button
                size="sm"
                variant="ghost"
                leadingIcon={<Maximize2 size={14} strokeWidth={1.5} />}
                disabled={!parameters || importShown || onOpenHandoff === undefined}
                title={
                  onOpenHandoff === undefined
                    ? 'Hand-off is not wired into this screen.'
                    : undefined
                }
                onClick={() => {
                  if (parameters) onOpenHandoff?.(kind, parameters);
                }}
              >
                Hand off
              </Button>
            </div>
            {!stepAvailable ? (
              <p className="playground-panel__hint">
                STEP export is not reported as available by the backend. STL export is a separate
                format.
              </p>
            ) : null}
            {receipt ? (
              <p className="playground-panel__hint" role="status">
                Saved {receipt.filename} · {formatBytes(receipt.bytes)}
                {receipt.digest ? ` · digest ${formatDigest(receipt.digest)}` : ''}
              </p>
            ) : null}
            {exportError ? (
              <p className="playground-panel__error" role="alert">
                {exportError}
              </p>
            ) : null}
            {showImportPicker ? (
              <>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".step,.stp,.STEP,.STP"
                  className="visually-hidden"
                  aria-label="Choose a STEP file"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) onImportStep(file);
                    event.target.value = '';
                  }}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  leadingIcon={<FileUp size={14} strokeWidth={1.5} />}
                  loading={importing}
                  onClick={chooseFile}
                >
                  Import STEP
                </Button>
              </>
            ) : null}
          </div>

          <div className="playground-panel__section playground-panel__section--backend">
            <h2 className="playground-panel__title">Backend</h2>
            <dl className="playground-readout">
              <div>
                <dt>Version</dt>
                <dd className="playground-mono">{health?.version ?? '—'}</dd>
              </div>
              <div>
                <dt>Worker</dt>
                <dd className="playground-mono">
                  {health?.geometry_worker?.state ?? '—'}
                </dd>
              </div>
              <div>
                <dt>CAD targets</dt>
                <dd className="playground-mono">
                  {cadLoading
                    ? 'probing…'
                    : cadError
                      ? 'probe failed'
                      : `${availableCad} of ${cadProviders.length} available`}
                </dd>
              </div>
              <div>
                <dt>STEP export</dt>
                <dd className="playground-mono">
                  {stepAvailable ? 'reported available' : 'not reported as available'}
                </dd>
              </div>
            </dl>
            {cadError ? (
              <p className="playground-panel__error" role="status">
                {cadError}
              </p>
            ) : null}
            <p className="playground-panel__hint">
              Primitive previews use the backend geometry worker. A CAD target is not needed for
              this screen.
            </p>
          </div>

          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<RotateCcw size={14} strokeWidth={1.5} />}
            disabled={controlsDisabled}
            onClick={resetKind}
          >
            Reset
          </Button>
        </aside>
      </div>
    </div>
  );
}
