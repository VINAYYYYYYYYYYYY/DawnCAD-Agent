import { useEffect, useState } from 'react';
import { getWorkspace, transactWorkspace } from '../../api/workspace';
import { getDesign } from '../../api/design';
import type { WorkspaceSnapshot } from '../../api/workspace';
import { useWorkspaces } from '../../state/workspaces';
import { useDesigns } from '../../state/designs';
import { useConversations } from '../../state/conversations';
import { useSession } from '../../state/session';
import { Button } from '../shared/Button';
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
  return <section className="cad-workspace" aria-label="CAD workspace review" aria-busy={busy}>
    <div className="cad-workspace__heading">
      <strong>{pending ? 'Dawn proposal · awaiting approval' : 'CAD workspace'}</strong>
      <span>{snapshot ? `Revision ${snapshot.revision} · ${snapshot.units}` : 'Loading…'}</span>
    </div>
    <p>{pending ? 'Preview the geometry and review the feature plan before committing.' : snapshot?.model.design_id ? 'The approved model is saved in this workspace.' : 'Describe a part to prepare a reviewable proposal.'}</p>
    <div className="cad-workspace__actions">
      {pending && <>
        <Button disabled={busy || sending} onClick={() => snapshot?.proposal?.model.design_id && void preview(snapshot.proposal.model.design_id)}>Preview</Button>
        <Button disabled={busy || sending} onClick={() => void transact('approve')}>Approve</Button>
        <Button disabled={busy || sending} onClick={() => void transact('reject')}>Reject</Button>
      </>}
      {!pending && snapshot?.model.design_id && <Button disabled={busy || sending} onClick={() => void preview(snapshot.model.design_id!)}>Open approved model</Button>}
      <Button disabled={busy || sending || !snapshot?.can_undo} onClick={() => void transact('undo')}>Undo model change</Button>
      <Button disabled={busy || sending || !snapshot?.can_redo} onClick={() => void transact('redo')}>Redo model change</Button>
    </div>
    {model && model.features.length > 0 && <details className="cad-workspace__plan">
      <summary>{pending ? 'Review feature plan' : 'Model feature tree'}</summary>
      <FeatureTree snapshot={snapshot!} />
    </details>}
    {snapshot?.proposal && !pending && <p role="status">Proposal {snapshot.proposal.status}.</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

function FeatureTree({ snapshot }: { snapshot: WorkspaceSnapshot }) {
  const model = snapshot.proposal?.status === 'pending' ? snapshot.proposal.model : snapshot.model;
  return <div className="cad-workspace__tree">{model.features.map((c) => <div key={c.id}>
    <strong>{c.name}</strong><ol>{c.features.map((feature) => <li key={feature.id}>
      {feature.operation} <span>{Object.entries(feature.parameters).map(([key, value]) => `${key}: ${String(value)}`).join(' · ')}</span>
    </li>)}</ol>
  </div>)}</div>;
}
