import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { getWorkspace, transactWorkspace } from '../../api/workspace';
import type { WorkspaceSnapshot } from '../../api/workspace';
import { useWorkspaces } from '../../state/workspaces';
import { WorkspaceControls } from './WorkspaceControls';
import { useDesigns } from '../../state/designs';
import { makeDesign } from '../result/result-fixtures';

vi.mock('../../api/workspace', () => ({ getWorkspace: vi.fn(), transactWorkspace: vi.fn() }));
const pending: WorkspaceSnapshot = { id: 'part', revision: 0, units: 'mm',
  model: { design_id: null, features: [] }, can_undo: false, can_redo: false,
  proposal: { id: 'proposal', base_revision: 0, status: 'pending', model: { design_id: 'a'.repeat(64), features: [] } } };

beforeEach(() => { vi.clearAllMocks(); useWorkspaces.setState({ byId: {} }); useDesigns.getState().clear(); useDesigns.getState().put(makeDesign()); });

it('previews without committing and sends approval for the reviewed revision', async () => {
  vi.mocked(getWorkspace).mockResolvedValue(pending);
  vi.mocked(transactWorkspace).mockResolvedValue({ ...pending, revision: 1, model: pending.proposal!.model,
    proposal: { ...pending.proposal!, status: 'approved' }, can_undo: true });
  const preview = vi.fn(), committed = vi.fn();
  render(<WorkspaceControls id="part" sending={false} onPreview={preview} onCommitted={committed} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Preview' }));
  expect(preview).toHaveBeenCalledWith('a'.repeat(64));
  expect(committed).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
  expect(transactWorkspace).toHaveBeenCalledWith(pending, 'approve');
  await waitFor(() => expect(committed).toHaveBeenCalledWith('a'.repeat(64)));
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
});

it('reports a stale approval, refreshes, and never automatically approves again', async () => {
  vi.mocked(getWorkspace).mockResolvedValue(pending);
  vi.mocked(transactWorkspace).mockRejectedValue(new Error('The model changed.'));
  render(<WorkspaceControls id="part" sending={false} onPreview={vi.fn()} onCommitted={vi.fn()} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The model changed.');
  await waitFor(() => expect(getWorkspace).toHaveBeenCalledTimes(2));
  expect(transactWorkspace).toHaveBeenCalledTimes(1);
});


it('routes history requests through committed workspace transactions and blocks pending proposals', async () => {
  const committed = { ...pending, proposal: null, can_undo: true };
  vi.mocked(getWorkspace).mockResolvedValue(committed);
  vi.mocked(transactWorkspace).mockResolvedValue({ ...committed, revision: 1, can_undo: false, can_redo: true });
  const onCommitted = vi.fn();
  render(<WorkspaceControls id="part" sending={false} onPreview={vi.fn()} onCommitted={onCommitted} />);
  await screen.findByRole('button', { name: 'Undo model change' });
  window.dispatchEvent(new CustomEvent('dawn:workspace-history', { detail: 'undo' }));
  await waitFor(() => expect(transactWorkspace).toHaveBeenCalledWith(committed, 'undo'));
  await waitFor(() => expect(onCommitted).toHaveBeenCalledWith(null));
  useWorkspaces.getState().put({ ...pending, can_undo: true });
  await screen.findByRole('button', { name: 'Approve' });
  window.dispatchEvent(new CustomEvent('dawn:workspace-history', { detail: 'undo' }));
  expect(transactWorkspace).toHaveBeenCalledTimes(1);
});
