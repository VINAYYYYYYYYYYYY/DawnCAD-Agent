import { useEffect, useRef, useState } from 'react';
import { getManufacturingScreen } from '../../api/design';
import type { ManufacturingScreen } from '../../api/design';

export interface ManufacturingReview { result: ManufacturingScreen; maximum_size_mm: [number | null, number | null, number | null] }

export function ManufacturingAnalysis({ designId, onReview }: { designId: string; onReview(review: ManufacturingReview | null): void }) {
  const [diameter, setDiameter] = useState('');
  const [maxima, setMaxima] = useState<[string, string, string]>(['', '', '']);
  const [result, setResult] = useState<ManufacturingReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => { onReview(null); return () => request.current?.abort(); }, [onReview]);
  const parse = (value: string): number | null => value.trim() ? Number(value) : null;
  const threshold = parse(diameter);
  const bounds = maxima.map(parse) as [number | null, number | null, number | null];
  const valid = (threshold === null || (Number.isFinite(threshold) && threshold > 0 && threshold <= 10_000_000)) && bounds.every((v) => v === null || (Number.isFinite(v) && v > 0 && v <= 10_000_000));
  function clear() { setResult(null); onReview(null); setError(''); }
  async function run() {
    if (!valid || busy) return;
    const controller = new AbortController(); request.current = controller;
    clear(); setBusy(true);
    try {
      const screened = await getManufacturingScreen(designId, threshold ?? 0, controller.signal);
      if (!controller.signal.aborted) { const review = { result: screened, maximum_size_mm: bounds }; setResult(review); onReview(review); }
    } catch (reason) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Screening failed.'); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <div className="engineering-screening"><h3>Geometry screening</h3><p className="engineering-note">Check measured bounding dimensions and analytic cylindrical faces against your limits. Cylinders include both internal and external surfaces and may be split into several faces.</p>
    <label>Flag cylindrical faces smaller than (mm)<input inputMode="decimal" value={diameter} disabled={busy} onChange={(event) => { setDiameter(event.target.value); clear(); }} /></label>
    <div className="engineering-screening__bounds">{(['X', 'Y', 'Z'] as const).map((axis, index) => <label key={axis}>Max {axis} (mm)<input inputMode="decimal" value={maxima[index]} disabled={busy} onChange={(event) => { const next: [string, string, string] = [...maxima]; next[index] = event.target.value; setMaxima(next); clear(); }} /></label>)}</div>
    {!valid && <p>Use positive, finite limits no greater than 10,000,000 mm, or leave them blank.</p>}
    <button type="button" className="btn btn--secondary btn--sm" disabled={!valid || busy} onClick={() => void run()}>{busy ? 'Screening…' : 'Screen model'}</button>
    {error && <p role="alert">{error}</p>}
    {result && <div role="status"><dl className="engineering-facts engineering-result">{(['X', 'Y', 'Z'] as const).map((axis, index) => <div key={axis}><dt>Model {axis}</dt><dd>{Number(result.result.size_mm[index]!.toPrecision(10))} mm{result.maximum_size_mm[index] !== null ? result.result.size_mm[index]! > result.maximum_size_mm[index]! ? ' · exceeds limit' : ' · within limit' : ''}</dd></div>)}<div><dt>Cylindrical faces</dt><dd>{result.result.cylindrical_faces}</dd></div><div><dt>Smallest diameter</dt><dd>{result.result.smallest_cylinder_diameter_mm === null ? 'None reported' : `${Number(result.result.smallest_cylinder_diameter_mm.toPrecision(10))} mm`}</dd></div>{result.result.diameter_threshold_mm > 0 && <div><dt>Below entered diameter</dt><dd>{result.result.faces_below_threshold} {result.result.faces_below_threshold === 1 ? 'face' : 'faces'}</dd></div>}</dl><p className="engineering-note">This is a limited geometric screen, not an automatic manufacturing approval. It does not assess wall thickness, tool access, setups, overhangs, tolerances or actual hole sizes. Envelope checks use the stored XYZ orientation.</p></div>}
  </div>;
}
