import { useEffect, useState } from 'react';
import { getFeatureMeasurement } from '../../api/design';
import type { FeatureMeasurement } from '../../api/design';

const number = (value: number): string => String(Number(value.toPrecision(10)));
const distance = (value: number): string => value > 0 && value < 1e-9 ? '< 1e-9' : number(value);

export function FeatureInspector({ designId, point, onResult, onPoint }: { designId: string; point: [number, number, number] | null; onResult(result: FeatureMeasurement | null): void; onPoint(point: [number, number, number]): void }) {
  const [result, setResult] = useState<FeatureMeasurement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [coordinates, setCoordinates] = useState<[string, string, string]>(['', '', '']);
  const coordinatesValid = coordinates.every((value) => value.trim() !== '' && Number.isFinite(Number(value)) && Math.abs(Number(value)) <= 10_000_000);
  useEffect(() => {
    setResult(null); setError(''); onResult(null);
    if (!point) { setBusy(false); return; }
    const controller = new AbortController();
    setBusy(true);
    getFeatureMeasurement(designId, point, controller.signal).then((value) => {
      if (!controller.signal.aborted) { setResult(value); onResult(value); }
    }).catch((reason: unknown) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Feature measurement failed.'); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [designId, point, onResult]);
  return <section><h2>Face and edge</h2><p className="engineering-note">Click a surface or enter coordinates. OpenCascade finds the closest exact face and edge, then measures them. A viewport click uses the display mesh; near shared boundaries, several features may be equally close.</p>
    <details><summary>Enter coordinates</summary><div className="engineering-screening__bounds">{(['X', 'Y', 'Z'] as const).map((axis, index) => <label key={axis}>Point {axis} (mm)<input inputMode="decimal" value={coordinates[index]} onChange={(event) => { const next: [string, string, string] = [...coordinates]; next[index] = event.target.value; setCoordinates(next); }} /></label>)}</div><button type="button" className="btn btn--secondary btn--sm" disabled={!coordinatesValid} onClick={() => onPoint(coordinates.map(Number) as [number, number, number])}>Find nearest features</button></details>
    {!point && <p>Click the model to inspect its nearest face and edge.</p>}
    {busy && <p role="status">Measuring solid geometry…</p>}
    {error && <p role="alert">{error}</p>}
    {result && <><h3>Nearest face · {result.face.kind}</h3><dl className="engineering-facts"><div><dt>Area</dt><dd>{number(result.face.area_mm2)} mm²</dd></div><div><dt>Distance from point</dt><dd>{distance(result.face.distance_mm)} mm</dd></div>{result.face.radius_mm !== null && <div><dt>Radius</dt><dd>{number(result.face.radius_mm)} mm</dd></div>}</dl>
      <h3>Nearest edge · {result.edge.kind}</h3><dl className="engineering-facts"><div><dt>Length</dt><dd>{number(result.edge.length_mm)} mm</dd></div><div><dt>Distance from point</dt><dd>{distance(result.edge.distance_mm)} mm</dd></div>{result.edge.radius_mm !== null && <div><dt>Radius</dt><dd>{number(result.edge.radius_mm)} mm</dd></div>}</dl><p className="engineering-note">OpenCascade B-rep properties are subject to kernel tolerances. Viewport picks use approximate mesh positions; the nearest edge can be distant or a surface seam.</p></>}
  </section>;
}
