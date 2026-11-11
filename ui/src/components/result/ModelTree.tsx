import { lazy, useEffect, useMemo, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { buildDesignPreview } from '../../api/design';
import type { DesignResult } from '../../api/types';
import { editWorkspaceFeature } from '../../api/workspace';
import { useSelection } from '../../state/selection';
import { useWorkspaces } from '../../state/workspaces';
import { useDesigns } from '../../state/designs';
import { describeFeature } from '../chat/WorkspaceControls';
import { Button } from '../shared/Button';
import { LazyBoundary } from '../shared/LazyBoundary';
const View3D = lazy(async () => ({ default: (await import('./View3D')).View3D }));
import '../../styles/model-tree.css';

type Node = { id: string; label: string; kind: 'assembly' | 'component' | 'feature'; children: Node[]; component?: number; step?: number; parameters?: Record<string, unknown> };
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export function modelNodes(script: Record<string, unknown>): Node {
  const components = Array.isArray(script.components) ? script.components : [];
  const parts: Node[] = components.map((item, ci) => {
    const part = object(item);
    const steps = Array.isArray(part.steps) ? part.steps : [];
    return { id: `component-${ci}`, kind: 'component', label: typeof part.name === 'string' ? part.name : `Part ${ci + 1}`, children: steps.map((item, si) => {
      const step = object(item); const operation = typeof step.op === 'string' ? step.op : 'Feature';
      return { id: `component-${ci}/step-${si}`, kind: 'feature', label: describeFeature(operation, step), component: ci, step: si, parameters: step, children: [] };
    }) };
  });
  const assembly = Array.isArray(script.assembly) ? script.assembly : [];
  assembly.forEach((item, index) => { const op = object(item); parts.push({ id: `assembly-${index}`, kind: 'feature', label: `${typeof op.op === 'string' ? op.op : 'Assembly operation'} ${typeof op.component === 'string' ? op.component : Array.isArray(op.components) ? op.components.join(', ') : ''}`, parameters: op, children: [] }); });
  return { id: 'assembly', label: 'Assembly', kind: 'assembly', children: parts };
}
export function parameterError(key: string, value: string): string | null {
  if (!value.trim() || !Number.isFinite(Number(value))) return 'Enter a finite number.';
  const n = Number(value);
  if (key === 'angle') return n >= 0.001 && n <= 360 ? null : 'Enter an angle from 0.001 to 360 degrees.';
  if (['x', 'y', 'z'].includes(key)) return Math.abs(n) <= 5000 ? null : 'Use a value between −5000 and 5000 mm.';
  return n >= 0.001 && n <= 5000 ? null : 'Use a value from 0.001 to 5000 mm.';
}
export function ModelTree({ design, workspaceId }: { design: DesignResult; workspaceId: string | null }) {
  const root = useMemo(() => modelNodes(design.script), [design.script]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['assembly', ...root.children.map((n) => n.id)]));
  const [query, setQuery] = useState('');
  const selection = useSelection((s) => s.selection);
  const select = useSelection((s) => s.select);
  const snapshot = useWorkspaces((s) => workspaceId ? s.byId[workspaceId] : undefined);
  const [values, setValues] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<DesignResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const all = [root, ...root.children.flatMap((part) => [part, ...part.children])];
  const selected = selection?.designId === design.design_id ? all.find((n) => n.id === selection.id) : undefined;
  useEffect(() => { setValues(Object.fromEntries(Object.entries(selected?.parameters ?? {}).filter(([, v]) => typeof v === 'number').map(([k, v]) => [k, String(v)]))); setPreview(null); setError(null); }, [selection?.id, design.design_id]);
  const term = query.trim().toLowerCase();
  const matches = (node: Node): boolean => node.label.toLowerCase().includes(term) || node.kind.includes(term) || node.children.some(matches);
  const visible: { node: Node; level: number }[] = [];
  const visit = (node: Node, level: number) => { if (term && !matches(node)) return; visible.push({ node, level }); if (term || expanded.has(node.id)) node.children.forEach((child) => visit(child, level + 1)); };
  visit(root, 1);
  function toggle(id: string) { setExpanded((old) => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next; }); }
  function onKey(event: KeyboardEvent<HTMLDivElement>, index: number, node: Node) {
    let next = index;
    if (event.key === 'ArrowDown') next = Math.min(index + 1, visible.length - 1);
    else if (event.key === 'ArrowUp') next = Math.max(index - 1, 0);
    else if (event.key === 'ArrowRight' && node.children.length) { if (!expanded.has(node.id)) toggle(node.id); else next = Math.min(index + 1, visible.length - 1); }
    else if (event.key === 'ArrowLeft') { if (expanded.has(node.id) && node.children.length) toggle(node.id); else { const level = visible[index]?.level ?? 1; for (let i = index - 1; i >= 0; i--) if ((visible[i]?.level ?? 0) < level) { next = i; break; } } }
    else if (event.key === 'Enter' || event.key === ' ') { select({ designId: design.design_id, id: node.id, kind: node.kind }); }
    else return;
    event.preventDefault(); (event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role=treeitem]')[next])?.focus();
  }
  const errors = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, parameterError(key, value)]));
  const valid = Object.keys(values).length > 0 && Object.values(errors).every((v) => v === null);
  const editable = selected?.component !== undefined && selected.step !== undefined;
  const pending = snapshot?.proposal?.status === 'pending';
  const canApply = editable && snapshot?.model.design_id === design.design_id && !pending;
  const dependents = editable ? root.children[selected.component!]?.children.slice(selected.step! + 1) ?? [] : [];
  async function build(stage: boolean) {
    if (!selected || !editable || !valid) return;
    setBusy(true); setError(null);
    try {
      const parameters = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Number(v)]));
      if (stage && snapshot && canApply) {
        const result = await editWorkspaceFeature(snapshot, design.provider, selected.component!, selected.step!, parameters);
        useWorkspaces.getState().put(result.workspace); useDesigns.getState().put(result.preview, workspaceId); setPreview(result.preview);
      } else {
        const script = structuredClone(design.script);
        const components = script.components as { steps: Record<string, unknown>[] }[];
        Object.assign(components[selected.component!]!.steps[selected.step!]!, parameters);
        setPreview(await buildDesignPreview(script, design.provider));
      }
    } catch (e) { setError(`${selected.label}: ${e instanceof Error ? e.message : 'Build failed.'}`); }
    finally { setBusy(false); }
  }
  return <div className="model-tree">
    <label>Search model <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name or type" /></label>
    {!design.verified && <p role="status">Design not verified{design.checks.some((c) => c.status === 'failed') ? ' · checks failed' : ''}. Feature-level status was not reported.</p>}
    <div role="tree" aria-label="Model tree">{visible.map(({ node, level }, index) => <div key={node.id} role="treeitem" aria-level={level} aria-expanded={node.children.length ? term ? true : expanded.has(node.id) : undefined} aria-selected={selected?.id === node.id} tabIndex={index === 0 ? 0 : -1} className="model-tree__item" style={{ paddingInlineStart: `calc(var(--space-3) * ${level - 1})` }} onKeyDown={(e) => onKey(e, index, node)} onClick={() => select({ designId: design.design_id, id: node.id, kind: node.kind })}>
      {node.children.length > 0 && <button type="button" tabIndex={-1} aria-label={`${expanded.has(node.id) ? 'Collapse' : 'Expand'} ${node.label}`} onClick={(e) => { e.stopPropagation(); toggle(node.id); }}>{term || expanded.has(node.id) ? '▾' : '▸'}</button>} {node.label}
    </div>)}</div>
    {selected?.kind === 'feature' && <section aria-label="Feature inspector"><h3>{selected.label}</h3>
      {Object.entries(selected.parameters ?? {}).filter(([k]) => k !== 'op').map(([key, value]) => typeof value === 'number' ? <label key={key}>{key} ({key === 'angle' ? 'degrees' : 'mm'}) <input type="number" value={values[key] ?? ''} onChange={(e) => { setValues({ ...values, [key]: e.target.value }); setPreview(null); setError(null); }} aria-invalid={!!errors[key]} aria-describedby={errors[key] ? `error-${key}` : undefined} />{errors[key] && <span id={`error-${key}`} role="alert">{errors[key]}</span>}</label> : <p key={key}>{key}: {typeof value === 'object' ? JSON.stringify(value) : String(value)}</p>)}
      {dependents.length > 0 && <p>Later features affected: {dependents.map((n) => n.label).join(', ')}.</p>}
      {editable && <div className="row"><Button size="sm" disabled={!valid || busy} onClick={() => void build(false)}>Preview</Button><Button size="sm" disabled={!valid || busy || !canApply} onClick={() => void build(true)}>Apply</Button><Button size="sm" disabled={busy} onClick={() => { setValues(Object.fromEntries(Object.entries(selected.parameters ?? {}).filter(([, v]) => typeof v === 'number').map(([k, v]) => [k, String(v)]))); setPreview(null); setError(null); }}>Cancel</Button></div>}
      {editable && !canApply && <p>{pending ? 'Resolve the pending proposal before applying another edit.' : 'Apply is available for the approved workspace model.'}</p>}
      {canApply && <p>Apply stages a proposal for approval; it does not change the committed model.</p>}
      {error && <p role="alert">{error}</p>}{preview && <><p role="status">Preview {preview.verified ? 'built and verified' : 'built; not verified'}.</p><LazyBoundary label="Preview viewer"><View3D design={preview} /></LazyBoundary></>}
    </section>}
  </div>;
}
