import { useEffect, useRef, useState } from 'react';
import { getSolidComparison } from '../../api/design';
import type { SolidComparison } from '../../api/design';

export type FitReview = { result: SolidComparison; required_clearance_mm: number | null };
export function FitCheck({ designId, otherId, onReview }: { designId: string; otherId: string; onReview?(review: FitReview | null): void }) {
  const [result, setResult] = useState<SolidComparison | null>(null);
  const [required, setRequired] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => { onReview?.(null); return () => request.current?.abort(); }, [onReview]);
  const threshold = required.trim() === '' ? null : Number(required);
  async function check() {
    const controller = new AbortController(); request.current = controller;
    setResult(null); onReview?.(null); setError(''); setBusy(true);
    try {
      const next = await getSolidComparison(designId, otherId, controller.signal);
      if (!controller.signal.aborted) { setResult(next); onReview?.({ result: next, required_clearance_mm: threshold !== null && Number.isFinite(threshold) && threshold >= 0 ? threshold : null }); }
    } catch (reason) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Fit check failed.'); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <div><p className="engineering-note">Compare two valid single-solid saved designs in their stored coordinates. This is a static check; it does not simulate motion, apply tolerances or align parts.</p>
    <label>Required minimum clearance (mm), optional<input inputMode="decimal" value={required} onChange={(event) => { const input = event.target.value; setRequired(input); const numeric = input.trim() === '' ? null : Number(input); if (result) onReview?.({ result, required_clearance_mm: numeric !== null && Number.isFinite(numeric) && numeric >= 0 ? numeric : null }); }} /></label>
    {threshold !== null && (!Number.isFinite(threshold) || threshold < 0) && <p>Enter a nonnegative finite clearance.</p>}
    <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void check()}>{busy ? 'Checking…' : 'Check static fit'}</button>
    {error && <p role="alert">{error}</p>}
    {result && <div role="status">{result.common_volume_mm3 > 0 ? <p>Material overlap: {Number(result.common_volume_mm3.toPrecision(12))} mm³. Clearance is not reported for overlapping solids.</p> : result.minimum_distance_mm == null ? <p>No overlap volume was found; minimum distance was not reported.</p> : <><p>Minimum distance: {Number(result.minimum_distance_mm.toPrecision(12))} mm.</p>{threshold !== null && Number.isFinite(threshold) && threshold >= 0 && <p>{result.minimum_distance_mm >= threshold ? 'Meets the entered minimum distance.' : 'Below the entered minimum distance.'}</p>}</>}<p className="engineering-note">OpenCascade result subject to kernel tolerances. Zero overlap does not establish a valid fit or tolerance compliance.</p></div>}
  </div>;
}
