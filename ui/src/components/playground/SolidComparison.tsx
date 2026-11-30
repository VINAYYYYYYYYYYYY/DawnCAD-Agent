import { useEffect, useRef, useState } from 'react';
import { getSolidComparison } from '../../api/design';
import type { SolidComparison as Result } from '../../api/design';

export function SolidComparison({ designId, baselineId, onResult }: { designId: string; baselineId: string; onResult(result: Result | null): void }) {
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); onResult(null); }, [onResult]);
  async function compare() {
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError(''); setResult(null); onResult(null);
    try {
      const next = await getSolidComparison(designId, baselineId, controller.signal, true);
      if (!controller.signal.aborted) { setResult(next); onResult(next); }
    } catch (reason) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Comparison failed.'); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <div><p className="engineering-note">Compare valid single solids in their stored coordinates. No automatic alignment is applied; moved geometry is counted as removed and added.</p>
    <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void compare()}>{busy ? 'Comparing solids…' : 'Compare solid volumes'}</button>
    {error && <p role="alert">{error}</p>}
    {result && <><dl className="engineering-facts engineering-result"><div><dt>Shared volume</dt><dd>{Number(result.common_volume_mm3.toPrecision(12))} mm³</dd></div><div><dt>Removed from baseline</dt><dd>{Number(result.removed_volume_mm3.toPrecision(12))} mm³</dd></div><div><dt>Added to current</dt><dd>{Number(result.added_volume_mm3.toPrecision(12))} mm³</dd></div></dl><p className="engineering-difference-legend"><span>● Added</span><span>● Removed</span></p><p className="engineering-note">OpenCascade boolean and volume calculation, subject to kernel tolerances. The colored display is a tessellation of the difference solids.</p></>}
  </div>;
}
