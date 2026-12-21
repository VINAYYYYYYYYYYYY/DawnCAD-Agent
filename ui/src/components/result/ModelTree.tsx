import { lazy, useEffect, useMemo, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { buildDesignPreview } from '../../api/design';
import type { DesignResult } from '../../api/types';
import { editWorkspaceFeature } from '../../api/workspace';
import { useSelection } from '../../state/selection';
import { useWorkspaces } from '../../state/workspaces';
import { useDesigns } from '../../state/designs';
import { describeFeature } from '../chat/WorkspaceControls';
import { ArrowUpFromLine, Box, Boxes, ChevronRight, CircleDot, Combine, Move, PenLine, RectangleHorizontal, RotateCw, Search, Spline, Square } from 'lucide-react';
import { Button } from '../shared/Button';
import { Input } from '../shared/Input';
import { LazyBoundary } from '../shared/LazyBoundary';
import { BomPanel } from './BomPanel';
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
  assembly.forEach((item, index) => { const op = object(item); parts.push({ id: `assembly-${index}`, kind: 'feature', label: assemblyLabel(op), parameters: op, children: [] }); });
  return { id: 'assembly', label: 'Assembly', kind: 'assembly', children: parts };
}
/** "Place base at (0, 0, 10 mm)" or "Fuse body, nut": the assembly step in words. */
function assemblyLabel(op: Record<string, unknown>): string {
  const coordinate = (key: string): string => (typeof op[key] === 'number' ? String(op[key]) : '0');
  if (op.op === 'place' && typeof op.component === 'string') {
    const turns = (['rx', 'ry', 'rz'] as const)
      .filter((key) => typeof op[key] === 'number' && op[key] !== 0)
      .map((key) => `${op[key] as number}° about ${key[1]!.toUpperCase()}`);
    const turned = turns.length ? `, turned ${turns.join(' then ')}` : '';
    return `Place ${op.component} at (${coordinate('x')}, ${coordinate('y')}, ${coordinate('z')} mm)${turned}`;
  }
  const names = Array.isArray(op.components) ? op.components.filter((name) => typeof name === 'string').join(', ') : '';
  if (op.op === 'fuse') return `Fuse ${names}`;
  if (op.op === 'compound') return `Group ${names}`;
  return typeof op.op === 'string' ? op.op : 'Assembly step';
}

const PARAMETER_LABELS: Record<string, string> = {
  diameter: 'Diameter', width: 'Width', height: 'Height', length: 'Length', angle: 'Angle',
  pitch: 'Pitch', x: 'X', y: 'Y', z: 'Z', rx: 'Turn about X', ry: 'Turn about Y', rz: 'Turn about Z',
};
const DEGREE_KEYS = new Set(['angle', 'rx', 'ry', 'rz']);

/** The fields an operation actually uses; the normalised script carries the rest as defaults. */
const OPERATION_FIELDS: Record<string, readonly string[]> = {
  sketch: ['profile', 'plane', 'width', 'height', 'diameter', 'x', 'y', 'points'],
  extrude: ['length', 'reversed'],
  pocket: ['length'],
  revolve: ['angle'],
  helix: ['diameter', 'pitch', 'length'],
  coil: ['diameter', 'width', 'pitch', 'length'],
  fillet: ['length'],
  chamfer: ['length'],
  counterbore: ['plane', 'diameter', 'width', 'height', 'length', 'x', 'y'],
  slot: ['plane', 'width', 'length', 'height', 'angle', 'x', 'y'],
  place: ['component', 'x', 'y', 'z', 'rx', 'ry', 'rz'],
  fuse: ['components'],
  compound: ['components'],
};

function relevantParameter(op: unknown, key: string, value: unknown): boolean {
  if (key === 'op' || value === null || value === undefined) return false;
  if (key === 'reversed' && value === false) return false;
  const fields = typeof op === 'string' ? OPERATION_FIELDS[op] : undefined;
  return fields ? fields.includes(key) : true;
}

function iconFor(node: Node) {
  if (node.kind === 'assembly') return Boxes;
  if (node.kind === 'component') return Box;
  const op = typeof node.parameters?.op === 'string' ? node.parameters.op : '';
  return { sketch: PenLine, extrude: ArrowUpFromLine, pocket: CircleDot, revolve: RotateCw, helix: Spline, coil: Spline, fillet: Spline, chamfer: Square, counterbore: CircleDot, slot: RectangleHorizontal, place: Move, fuse: Combine }[op] ?? Square;
}

export function parameterError(key: string, value: string): string | null {
  if (!value.trim() || !Number.isFinite(Number(value))) return 'Enter a finite number.';
  const n = Number(value);
  if (key === 'angle') return n >= 0.001 && n <= 360 ? null : 'Enter an angle from 0.001 to 360 degrees.';
  if (['rx', 'ry', 'rz'].includes(key)) return Math.abs(n) <= 360 ? null : 'Enter an angle from −360 to 360 degrees.';
  if (['x', 'y', 'z'].includes(key)) return Math.abs(n) <= 5000 ? null : 'Use a value between −5000 and 5000 mm.';
  return n >= 0.001 && n <= 5000 ? null : 'Use a value from 0.001 to 5000 mm.';
}
export function ModelTree({ design, workspaceId, onRevisePart }: { design: DesignResult; workspaceId: string | null; onRevisePart?(part: string): void }) {
  const root = useMemo(() => modelNodes(design.script), [design.script]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['assembly', ...root.children.map((n) => n.id)]));
  const [query, setQuery] = useState('');
  const selection = useSelection((s) => s.selection);
  const select = useSelection((s) => s.select);
  const snapshot = useWorkspaces((s) => workspaceId ? s.byId[workspaceId] : undefined);
  const componentNames = root.children.filter((n) => n.kind === 'component').map((n) => n.label);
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
  const resetValues = () => {
    setValues(Object.fromEntries(Object.entries(selected?.parameters ?? {}).filter(([, v]) => typeof v === 'number').map(([k, v]) => [k, String(v)])));
    setPreview(null);
    setError(null);
  };
  return <div className="model-tree">
    <BomPanel snapshot={snapshot} designId={design.design_id} components={componentNames} onRevisePart={onRevisePart} />
    <div className="model-tree__search">
      <Search size={14} strokeWidth={1.5} aria-hidden="true" />
      <Input type="search" aria-label="Search model" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search parts and features" />
    </div>
    {!design.verified && <p className="model-tree__notice" role="status">Design not verified{design.checks.some((c) => c.status === 'failed') ? ' · checks failed' : ''}. The engine does not report which feature failed.</p>}
    <div className="model-tree__list" role="tree" aria-label="Model tree">{visible.length === 0 ? <p className="model-tree__empty">Nothing matches “{query.trim()}”.</p> : visible.map(({ node, level }, index) => {
      const Icon = iconFor(node);
      const open = node.children.length > 0 && (term ? true : expanded.has(node.id));
      return <div key={node.id} role="treeitem" aria-level={level} aria-expanded={node.children.length ? open : undefined} aria-selected={selected?.id === node.id} tabIndex={index === 0 ? 0 : -1} className="model-tree__item" data-kind={node.kind} style={{ paddingInlineStart: `calc(var(--space-4) + ${level - 1} * 16px)` }} onKeyDown={(e) => onKey(e, index, node)} onClick={() => select({ designId: design.design_id, id: node.id, kind: node.kind })}>
        {node.children.length > 0
          ? <button type="button" className="model-tree__chevron" tabIndex={-1} aria-label={`${open ? 'Collapse' : 'Expand'} ${node.label}`} data-open={open} onClick={(e) => { e.stopPropagation(); toggle(node.id); }}><ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" /></button>
          : <span className="model-tree__chevron" aria-hidden="true" />}
        <Icon className="model-tree__icon" size={14} strokeWidth={1.5} aria-hidden="true" />
        <span className="model-tree__label">{node.label}</span>
        {node.kind === 'component' && onRevisePart ? <button type="button" onClick={(event) => { event.stopPropagation(); onRevisePart(node.label); }}>Revise this part</button> : null}
        {node.kind === 'component' ? <span className="model-tree__meta">{node.children.length} {node.children.length === 1 ? 'feature' : 'features'}</span> : null}
      </div>;
    })}</div>
    {selected?.kind === 'feature' && <section className="model-inspector" aria-label="Feature inspector">
      <header className="model-inspector__head"><span className="model-inspector__eyebrow">Feature</span><h3>{selected.label}</h3></header>
      <div className="model-inspector__grid">
        {Object.entries(selected.parameters ?? {}).filter(([key, value]) => relevantParameter(selected.parameters?.op, key, value)).map(([key, value]) => typeof value === 'number'
          ? <Input key={key} label={`${PARAMETER_LABELS[key] ?? key} (${DEGREE_KEYS.has(key) ? '°' : 'mm'})`} type="number" mono value={values[key] ?? ''} error={errors[key] ?? null} readOnly={!editable} onChange={(e) => { setValues({ ...values, [key]: e.target.value }); setPreview(null); setError(null); }} />
          : <div key={key} className="model-inspector__fact"><span>{PARAMETER_LABELS[key] ?? key}</span><span>{typeof value === 'object' ? JSON.stringify(value) : String(value)}</span></div>)}
      </div>
      {dependents.length > 0 && <p className="model-inspector__note">Changing this also affects the later features of this part: {dependents.map((n) => n.label).join(', ')}.</p>}
      {editable && <div className="model-inspector__actions">
        <Button size="sm" variant="ghost" disabled={busy} onClick={resetValues}>Cancel</Button>
        <Button size="sm" disabled={!valid || busy} onClick={() => void build(false)}>Preview</Button>
        <Button size="sm" variant="primary" disabled={!valid || busy || !canApply} onClick={() => void build(true)}>Apply</Button>
      </div>}
      {editable && <p className="model-inspector__note">{!canApply ? (pending ? 'Resolve the pending proposal before applying another edit.' : 'Apply works on the approved workspace model; Preview builds a copy without changing anything.') : 'Apply stages a proposal for your approval; the committed model does not change until you approve.'}</p>}
      {error && <p className="model-inspector__error" role="alert">{error}</p>}
      {preview && <><p className="model-inspector__note" role="status">Preview {preview.verified ? 'built and verified' : 'built; not verified'}.</p><LazyBoundary label="Preview viewer"><View3D design={preview} /></LazyBoundary></>}
    </section>}
  </div>;
}
