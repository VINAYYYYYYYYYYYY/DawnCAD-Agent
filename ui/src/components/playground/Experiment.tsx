import { useEffect, useMemo, useRef, useState } from 'react';
import { buildDesignPreview } from '../../api/design';
import type { DesignResult } from '../../api/types';
import { parameterError } from '../result/ModelTree';
import { compareDesigns } from './engineering';

type Parameter = { component: number; step: number; key: string; value: number; label: string };
const fields: Record<string, string[]> = {
  sketch: ['width', 'height', 'diameter', 'x', 'y'], extrude: ['length'],
  pocket: ['length'], revolve: ['angle'], helix: ['diameter', 'pitch', 'length'],
  coil: ['diameter', 'width', 'pitch', 'length'],
};

function parameters(script: Record<string, unknown>): Parameter[] {
  if (!Array.isArray(script.components)) return [];
  return script.components.flatMap((part: unknown, component: number) => {
    if (!part || typeof part !== 'object') return [];
    const record = part as Record<string, unknown>;
    if (!Array.isArray(record.steps)) return [];
    const name = typeof record.name === 'string' ? record.name : `Part ${component + 1}`;
    return record.steps.flatMap((raw: unknown, step: number) => {
      if (!raw || typeof raw !== 'object') return [];
      const operation = raw as Record<string, unknown>;
      const op = typeof operation.op === 'string' ? operation.op : '';
      return (fields[op] ?? []).flatMap((key) => {
        const value = operation[key];
        return typeof value === 'number' && Number.isFinite(value)
          ? [{ component, step, key, value, label: `${name} · ${op} ${step + 1} · ${key}` }]
          : [];
      });
    });
  });
}

/** Builds an independent design artifact; it never stages a workspace proposal. */
export function Experiment({ design, onPreview }: { design: DesignResult; onPreview(value: DesignResult | null): void }) {
  const options = useMemo(() => parameters(design.script), [design.script]);
  const [index, setIndex] = useState('0');
  const [value, setValue] = useState(() => options[0] ? String(options[0].value) : '');
  const [preview, setPreview] = useState<DesignResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; onPreview(null); }; }, [onPreview]);
  const selected = options[Number(index)];
  const invalid = selected ? parameterError(selected.key, value) : 'No editable numeric parameters are available.';

  async function run() {
    if (!selected || invalid || busy) return;
    setBusy(true); setError(''); setPreview(null); onPreview(null);
    try {
      const script = structuredClone(design.script);
      const components = script.components as { steps: Record<string, unknown>[] }[];
      components[selected.component]!.steps[selected.step]![selected.key] = Number(value);
      const result = await buildDesignPreview(script, design.provider);
      if (alive.current) { setPreview(result); onPreview(result); }
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : 'The preview could not be built.');
    } finally { if (alive.current) setBusy(false); }
  }

  return <section><h2>Parameter experiment</h2>
    <p className="engineering-note">Build a separate preview from one changed parameter. The active workspace and its approval state stay unchanged. The preview is stored as a separate design artifact.</p>
    {options.length ? <>
      <label>Parameter<select value={index} disabled={busy} onChange={(event) => { const next = event.target.value; setIndex(next); setValue(String(options[Number(next)]!.value)); setPreview(null); onPreview(null); setError(''); }}>{options.map((option, i) => <option value={i} key={`${option.component}-${option.step}-${option.key}`}>{option.label}</option>)}</select></label>
      <label>Trial value ({selected?.key === 'angle' ? '°' : 'mm'})<input inputMode="decimal" value={value} disabled={busy} onChange={(event) => { setValue(event.target.value); setPreview(null); onPreview(null); setError(''); }} /></label>
      <p className="engineering-note">Original: {selected?.value} {selected?.key === 'angle' ? '°' : 'mm'}{invalid ? ` · ${invalid}` : ''}</p>
      <button type="button" className="btn btn--secondary btn--sm" disabled={Boolean(invalid) || busy} onClick={() => void run()}>{busy ? 'Building preview…' : 'Build preview'}</button>
      {error && <p role="alert">{error}</p>}
      {preview && <><p role="status">Preview built. The viewport shows the experiment; the original design is unchanged.</p><div className="engineering-table-wrap"><table><thead><tr><th>Property</th><th>Original</th><th>Preview</th><th>Change</th></tr></thead><tbody>{compareDesigns(design, preview).map((row) => <tr key={row.label}><th>{row.label}{row.unit ? ` (${row.unit})` : ''}</th><td>{row.before ?? 'Not reported'}</td><td>{row.after ?? 'Not reported'}</td><td>{row.before === null || row.after === null ? 'Not reported' : Number((row.after - row.before).toPrecision(12))}</td></tr>)}</tbody></table></div><p className="engineering-note">Reported properties only; this is not a geometric difference or a manufacturing approval.</p></>}
    </> : <p>No supported numeric feature parameters are available in this design.</p>}
  </section>;
}
