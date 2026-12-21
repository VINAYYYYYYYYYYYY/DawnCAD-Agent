import { useEffect, useState } from 'react';
import { getWorkspace, transactWorkspace } from '../../api/workspace';
import { getDesign } from '../../api/design';
import { useWorkspaces } from '../../state/workspaces';
import { useDesigns } from '../../state/designs';
import { useConversations } from '../../state/conversations';
import { useSession } from '../../state/session';
import { Redo2, Undo2 } from 'lucide-react';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { IconButton } from '../shared/IconButton';
import '../../styles/workspace.css';

export function WorkspaceControls({ id, sending, onPreview, onCommitted }: {
  id: string; sending: boolean; onPreview(id: string): void; onCommitted(id: string | null): void;
}) {
  const snapshot = useWorkspaces((s) => s.byId[id]);
  const connection = useSession((s) => s.connection);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    void getWorkspace(id, controller.signal).then((w) => useWorkspaces.getState().put(w)).catch((e: unknown) => {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not load workspace.');
    });
    return () => controller.abort();
  }, [id, connection]);

  async function transact(action: 'approve' | 'reject' | 'undo' | 'redo') {
    if (!snapshot || busy) return;
    setBusy(true); setError(null);
    try {
      const next = await transactWorkspace(snapshot, action);
      useWorkspaces.getState().put(next);
      if (action !== 'reject') {
        const designId = next.model.design_id;
        let design = designId ? useDesigns.getState().byId[designId] : null;
        if (designId && !design) {
          try { design = await getDesign(designId); useDesigns.getState().put(design, id); }
          catch { setError('The model state was saved, but its geometry could not be loaded. Try opening it again.'); }
        }
        if (design) useConversations.getState().appendDesign(id, design);
        onCommitted(designId);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The workspace could not be changed.');
      // Refresh after a conflict; approval always requires another user click.
      try { useWorkspaces.getState().put(await getWorkspace(id)); } catch { /* keep the last reviewed state */ }
    } finally { setBusy(false); }
  }

  useEffect(() => {
    const handleHistory = (event: Event) => {
      const action = (event as CustomEvent<'undo' | 'redo'>).detail;
      if (sending || busy || snapshot?.proposal?.status === 'pending') return;
      if (action === 'undo' && snapshot?.can_undo) void transact('undo');
      if (action === 'redo' && snapshot?.can_redo) void transact('redo');
    };
    window.addEventListener('dawn:workspace-history', handleHistory);
    return () => window.removeEventListener('dawn:workspace-history', handleHistory);
  });

  async function preview(designId: string) {
    setBusy(true); setError(null);
    try {
      if (!useDesigns.getState().byId[designId]) useDesigns.getState().put(await getDesign(designId), id);
      onPreview(designId);
    } catch (e) { setError(e instanceof Error ? e.message : 'The geometry could not be loaded.'); }
    finally { setBusy(false); }
  }

  const pending = snapshot?.proposal?.status === 'pending';
  const model = pending ? snapshot.proposal?.model : snapshot?.model;
  const approvedId = snapshot?.model.design_id ?? null;
  const locked = busy || sending;
  // Nothing to review and nothing committed: the strip stays out of the way.
  if (!pending && !approvedId && !snapshot?.can_undo && !snapshot?.can_redo && !error) return null;

  if (pending && snapshot?.proposal) {
    const proposal = snapshot.proposal;
    const steps = proposal.model.features.reduce((count, part) => count + part.features.length, 0);
    return <section className="plan-card" aria-label="CAD workspace review" aria-busy={busy}>
      <header className="plan-card__header">
        <span className="plan-card__dot" aria-hidden="true" />
        <span className="plan-card__title">Proposal</span>
        <Badge tone="warning">Awaiting approval</Badge>
        <span className="plan-card__meta">
          From revision {proposal.base_revision} · {proposal.model.features.length} {proposal.model.features.length === 1 ? 'part' : 'parts'} · {steps} {steps === 1 ? 'operation' : 'operations'} · {snapshot.units}
        </span>
      </header>
      {model && model.features.length > 0 && <FeatureTree model={model} />}
      <div className="plan-card__footer">
        <p className="plan-card__note">Nothing is committed until you approve. Preview opens the proposed geometry without changing the saved model.</p>
        <div className="plan-card__actions">
          <Button size="sm" variant="ghost" disabled={locked} onClick={() => void transact('reject')}>Reject</Button>
          <Button size="sm" disabled={locked} onClick={() => proposal.model.design_id && void preview(proposal.model.design_id)}>Preview</Button>
          <Button size="sm" variant="primary" disabled={locked} onClick={() => void transact('approve')}>Approve</Button>
        </div>
      </div>
      {error && <p className="plan-card__error" role="alert">{error}</p>}
    </section>;
  }

  return <section className="model-bar" aria-label="CAD workspace review" aria-busy={busy}>
    <span className="model-bar__label">Model</span>
    <span className="model-bar__revision">Rev {snapshot?.revision ?? '–'} · {snapshot?.units ?? 'mm'}</span>
    {snapshot?.proposal && <span className="model-bar__status" role="status">Last proposal {snapshot.proposal.status}</span>}
    <span className="model-bar__spacer" />
    {approvedId && <Button size="sm" variant="ghost" disabled={locked} onClick={() => void preview(approvedId)}>Open model</Button>}
    <IconButton size="sm" icon={Undo2} label="Undo model change" tooltip="Undo the last committed model change" disabled={locked || !snapshot?.can_undo} onClick={() => void transact('undo')} />
    <IconButton size="sm" icon={Redo2} label="Redo model change" tooltip="Redo the model change" disabled={locked || !snapshot?.can_redo} onClick={() => void transact('redo')} />
    {error && <p className="model-bar__error" role="alert">{error}</p>}
  </section>;
}

const OPERATION_LABELS: Record<string, string> = {
  sketch: 'Sketch', extrude: 'Extrude', revolve: 'Revolve', pocket: 'Pocket', helix: 'Thread', coil: 'Coil spring',
  fillet: 'Fillet', chamfer: 'Chamfer', counterbore: 'Counterbore', slot: 'Slot',
};

/** One plain line per operation, in the units an engineer reads. */
export function describeFeature(operation: string, parameters: Record<string, unknown>): string {
  const n = (key: string): string | null => typeof parameters[key] === 'number' ? `${parameters[key] as number}` : null;
  const label = OPERATION_LABELS[operation] ?? operation;
  if (operation === 'sketch') {
    const profile = typeof parameters.profile === 'string' ? parameters.profile : 'profile';
    const plane = typeof parameters.plane === 'string' ? ` on ${parameters.plane}` : '';
    if (profile === 'circle' && n('diameter')) return `Sketch circle ⌀${n('diameter')}${plane}`;
    if (profile === 'rectangle' && n('width') && n('height')) return `Sketch rectangle ${n('width')} × ${n('height')}${plane}`;
    if (profile === 'polygon' && Array.isArray(parameters.points)) return `Sketch polygon, ${parameters.points.length} points${plane}`;
    return `Sketch ${profile}${plane}`;
  }
  if (operation === 'extrude' && n('length')) return `Extrude ${n('length')}`;
  if (operation === 'pocket') return n('length') ? `Pocket ${n('length')} deep` : 'Pocket through all';
  if (operation === 'revolve') return `Revolve ${n('angle') ?? '360'}°`;
  if (operation === 'helix' && n('diameter') && n('pitch')) return `Thread ⌀${n('diameter')} × ${n('pitch')} pitch`;
  if (operation === 'coil' && n('diameter') && n('width') && n('pitch') && n('length')) return `Coil spring ⌀${n('diameter')}, ${n('width')} wire, ${n('pitch')} pitch, ${n('length')} long`;
  if (operation === 'fillet' && n('length')) return `Fillet R${n('length')} mm`;
  if (operation === 'chamfer' && n('length')) return `Chamfer ${n('length')} × 45°`;
  if (operation === 'counterbore' && n('width') && n('diameter') && n('height')) {
    return `Counterbore Ø${n('width')} / Ø${n('diameter')} × ${n('height')} mm`;
  }
  if (operation === 'slot' && n('width') && n('length')) return `Slot ${n('width')} × ${n('length')} mm`;
  return label;
}

function FeatureTree({ model }: { model: { features: { id: string; name: string; features: { id: string; operation: string; parameters: Record<string, unknown> }[] }[] } }) {
  return <ol className="plan-card__parts">{model.features.map((part) => <li key={part.id}>
    <span className="plan-card__part">{part.name}</span>
    <ol className="plan-card__steps">{part.features.map((feature) => <li key={feature.id}>{describeFeature(feature.operation, feature.parameters)}</li>)}</ol>
  </li>)}</ol>;
}
