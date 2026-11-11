import { useCallback, useEffect, useId, useMemo, useState } from 'react';

import type { DesignResult, SectionResponse } from '../../api/types';
import { formatCount, formatDimension, formatNumber, formatPlane } from '../../lib/format';
import { SECTION_PLANES } from '../../lib/ids';
import type { SectionPlane } from '../../lib/ids';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import { Input } from '../shared/Input';
import { Toggle } from '../shared/Toggle';
import {
  SECTION_HATCH_PITCH,
  SECTION_HATCH_TILE,
  areaCaption,
  buildSectionLayout,
} from '../../viewer/section';
import { useSection } from './useSection';
import { SunMark } from '../shared/BrandMarks';

export interface SectionViewProps {
  design: DesignResult;
  plane: SectionPlane;
  onPlaneChange(plane: SectionPlane): void;
  midplane: boolean;
  onMidplaneChange(midplane: boolean): void;
  offsetMm: number;
  onOffsetChange(offsetMm: number): void;
  /** Reports a resolved response so the 3D and 2D views can share the cut. */
  onResolved(section: SectionResponse): void;
  onClose?(): void;
}

const MIN_OFFSET = -10_000;
const MAX_OFFSET = 10_000;
const FIELD_DEBOUNCE_MS = 300;

function parseOffset(text: string): number | null {
  if (text.trim().length === 0) return null;
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  if (value < MIN_OFFSET || value > MAX_OFFSET) return null;
  return value;
}

/** The section plane control and drawing (SPEC §5.5.3). */
export function SectionView({
  design,
  plane,
  onPlaneChange,
  midplane,
  onMidplaneChange,
  offsetMm,
  onOffsetChange,
  onResolved,
  onClose,
}: SectionViewProps) {
  const [flipped, setFlipped] = useState(false);
  const [draft, setDraft] = useState(String(offsetMm));
  const [fieldTouched, setFieldTouched] = useState(false);
  const parsed = parseOffset(draft);
  const fieldValid = parsed !== null;

  useEffect(() => {
    setDraft(String(offsetMm));
    setFieldTouched(false);
  }, [offsetMm]);

  const section = useSection(
    design.design_id,
    plane,
    midplane ? null : offsetMm,
    midplane || fieldValid,
  );

  const reportResolved = useCallback(
    (response: SectionResponse) => {
      onResolved(response);
    },
    [onResolved],
  );

  useEffect(() => {
    if (section.data) reportResolved(section.data);
  }, [section.data, reportResolved]);

  useEffect(() => {
    if (midplane || !fieldValid || parsed === null) return;
    if (parsed === offsetMm) return;
    const timer = window.setTimeout(() => onOffsetChange(parsed), FIELD_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [draft, midplane, fieldValid, parsed, offsetMm, onOffsetChange]);

  const hatchSeed = useId();
  const patternId = `section-hatch-${hatchSeed.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const layout = useMemo(
    () => (section.data ? buildSectionLayout(section.data.loops) : null),
    [section.data],
  );

  function runNow(): void {
    if (!midplane) {
      if (parsed === null) return;
      if (parsed !== offsetMm) onOffsetChange(parsed);
      setFieldTouched(false);
    }
    section.reload();
  }

  const showInvalidField = !midplane && fieldTouched && !fieldValid;
  const waitingForField = !midplane && !fieldValid;

  return (
    <div className="section-view">
      <div className="section-view__controls" role="group" aria-label="Section controls">
        <div className="result-segmented" role="radiogroup" aria-label="Section plane">
          {SECTION_PLANES.map((entry) => (
            <button
              key={entry}
              type="button"
              role="radio"
              aria-checked={plane === entry}
              className="result-segmented__option"
              data-active={plane === entry ? 'true' : 'false'}
              onClick={() => onPlaneChange(entry)}
            >
              {entry}
            </button>
          ))}
        </div>
        <Input
          label="Offset (mm)"
          type="number"
          inputMode="decimal"
          step={0.5}
          min={MIN_OFFSET}
          max={MAX_OFFSET}
          value={draft}
          mono
          disabled={midplane}
          className="section-view__offset"
          error={
            showInvalidField
              ? 'Use a finite offset between -10,000 and 10,000 mm.'
              : null
          }
          onChange={(event) => {
            setDraft(event.target.value);
            setFieldTouched(true);
          }}
        />
        <label>Offset slider (mm)
          <input type="range" aria-label="Offset slider (mm)" min={design.view.bounds.min[plane === 'XY' ? 2 : plane === 'XZ' ? 1 : 0]} max={design.view.bounds.max[plane === 'XY' ? 2 : plane === 'XZ' ? 1 : 0]} step="any" value={midplane ? (section.data?.offset_mm ?? offsetMm) : offsetMm} onChange={(event) => { onMidplaneChange(false); onOffsetChange(Number(event.target.value)); }} />
        </label>
        <Toggle label="Flip section view" checked={flipped} onCheckedChange={setFlipped} />
        {onClose ? <Button size="sm" variant="ghost" onClick={onClose}>Close section</Button> : null}
        <Toggle
          label="Mid-plane"
          checked={midplane}
          onCheckedChange={onMidplaneChange}
          description="Omit the offset; the backend resolves its own mid-plane."
        />
        <Button size="sm" onClick={runNow} disabled={waitingForField || section.loading}>
          Run
        </Button>
      </div>

      <div className="section-view__body">
        <div className="visually-hidden" role="status" aria-live="polite">
          {waitingForField
            ? 'Enter a finite offset to cut the design.'
            : section.loading
              ? 'Loading section.'
              : section.error
                ? 'The section could not be loaded.'
                : section.data
                  ? `Section ${formatPlane(section.data.plane)} at ${formatDimension(section.data.offset_mm)} loaded.`
                  : ''}
        </div>
        {waitingForField ? (
          <div className="notice notice--warning section-view__notice" role="alert">
            <span>Enter a finite offset between -10,000 and 10,000 mm to cut the design.</span>
          </div>
        ) : null}

        {!waitingForField && section.loading && !section.data ? (
          <div className="section-view__placeholder">
            <SunMark size={48} animation="cycle" />
            <p>Loading section…</p>
          </div>
        ) : null}

        {!waitingForField && section.error ? (
          <div className="section-view__error" role="alert">
            <div className="section-view__error-title">The section could not be loaded</div>
            <p className="section-view__error-message">{section.error}</p>
            <Button size="sm" onClick={section.reload}>
              Retry
            </Button>
          </div>
        ) : null}

        {!waitingForField && section.data && section.data.loops.length === 0 ? (
          <EmptyState
            title="No closed loops"
            description="The section returned no closed loops for this plane."
            action={
              <Button size="sm" onClick={section.reload}>
                Retry
              </Button>
            }
          />
        ) : null}

        {!waitingForField && section.data && layout ? (
          <svg
            className="section-view__sheet"
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            role="img"
            aria-label={`Section ${formatPlane(section.data.plane)} at ${formatDimension(section.data.offset_mm)}. ${areaCaption(section.data.area_exact)} ${formatNumber(section.data.area_mm2)} mm², ${formatCount(section.data.outer_loop_count)} outer and ${formatCount(section.data.inner_loop_count)} inner loops.`}
          >
            <defs>
              <pattern
                id={patternId}
                width={SECTION_HATCH_TILE}
                height={SECTION_HATCH_TILE}
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <line
                  className="section-hatch-line"
                  x1={SECTION_HATCH_TILE / 2}
                  y1={0}
                  x2={SECTION_HATCH_TILE / 2}
                  y2={SECTION_HATCH_TILE}
                  strokeWidth={0.8}
                />
              </pattern>
            </defs>
            <g transform={flipped ? `translate(${layout.width} 0) scale(-1 1)` : undefined}>
            <path
              className="section-view__tint"
              d={layout.path}
              fillRule="evenodd"
            />
            <path
              className="section-view__fill"
              d={layout.path}
              fill={`url(#${patternId})`}
              fillRule="evenodd"
            />
            <path className="section-view__boundary" d={layout.path} fillRule="evenodd" />
            </g>
          </svg>
        ) : null}
      </div>

      {section.data ? (
        <div className="section-view__readouts">
          <div className="section-view__readout">
            <span className="section-view__readout-label">
              {areaCaption(section.data.area_exact)}
            </span>
            <span className="mono">{formatNumber(section.data.area_mm2)} mm²</span>
          </div>
          <div className="section-view__readout">
            <span className="section-view__readout-label">Resolved offset</span>
            <span className="mono">{formatDimension(section.data.offset_mm)}</span>
          </div>
          <div className="section-view__readout">
            <span className="section-view__readout-label">Loops</span>
            <span className="mono">
              {formatCount(section.data.outer_loop_count)} outer ·{' '}
              {formatCount(section.data.inner_loop_count)} inner
            </span>
          </div>
          <div className="section-view__readout">
            <span className="section-view__readout-label">Chord tolerance</span>
            <span className="mono">{formatDimension(section.data.chord_tolerance_mm)}</span>
          </div>
          {section.data.truncated ? (
            <span className="badge badge--warning">Truncated</span>
          ) : null}
          <span className="section-view__hatch-pitch mono-small">
            hatch {SECTION_HATCH_PITCH} px pitch · plane {formatPlane(section.data.plane)}
          </span>
        </div>
      ) : null}
    </div>
  );
}
