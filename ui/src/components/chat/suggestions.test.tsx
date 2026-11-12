import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as workspaceApi from '../../api/workspace';
import type { WorkspaceSnapshot } from '../../api/workspace';
import { useChatTurns } from '../../state/chatTurns';
import { useConversations } from '../../state/conversations';
import { useRouting } from '../../state/routing';
import { useWorkspaces } from '../../state/workspaces';
import { AssistantMessage } from './AssistantMessage';
import { DESIGN_ID, makeConversation, makeDesign, makeMessage } from './chatTestFixtures';

const SUGGESTIONS = [
  { part: 'nut', change: 'Widen the bore', reason: 'Clearance', source: 'fit' as const },
  { part: 'screw', change: 'Shorten it', reason: 'Fit', source: 'model' as const },
];

function snapshot(id: string, model: string | null, pending: string | null): WorkspaceSnapshot {
  return {
    id,
    revision: 1,
    units: 'mm',
    model: { design_id: model, features: [] },
    proposal: pending === null ? null : { id: 'p1', base_revision: 1, status: 'pending', created_at: 0, model: { design_id: pending, features: [] } },
  } as unknown as WorkspaceSnapshot;
}

function setup() {
  const message = makeMessage({ designId: DESIGN_ID, suggestions: SUGGESTIONS });
  const conversation = makeConversation({ messages: [message] });
  useConversations.setState({ items: [conversation], activeId: conversation.id });
  const send = vi.spyOn(useChatTurns.getState(), 'sendTurn').mockResolvedValue(true);
  const view = render(
    <AssistantMessage message={message} design={makeDesign()} designMissing={false} onOpenDesign={() => {}} onOpenExport={() => {}} />,
  );
  return { message, conversation, send, view };
}

afterEach(() => {
  vi.restoreAllMocks();
  useWorkspaces.setState({ byId: {} });
});

describe('part suggestions', () => {
  it('applies one or all suggestions to the current model and dismisses a row', async () => {
    const { conversation, send, view } = setup();
    vi.spyOn(workspaceApi, 'getWorkspace').mockResolvedValue(snapshot(conversation.id, DESIGN_ID, null));
    expect(screen.getByText('Widen the bore')).toBeInTheDocument();
    expect(screen.getByText('Fit check: Clearance')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Apply all' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(conversation.id, 'nut: Widen the bore\nscrew: Shorten it'));
    expect(useRouting.getState().baseDesignId).toBe(DESIGN_ID);
    expect(useRouting.getState().parts).toEqual(['nut', 'screw']);

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss: nut, Widen the bore' }));
    const updated = useConversations.getState().items[0]!.messages[0]!;
    expect(updated.dismissedSuggestions).toEqual([0]);
    view.rerender(
      <AssistantMessage message={updated} design={makeDesign()} designMissing={false} onOpenDesign={() => {}} onOpenExport={() => {}} />,
    );
    expect(screen.queryByText('Widen the bore')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Apply: screw, Shorten it' }));
    await waitFor(() => expect(send).toHaveBeenLastCalledWith(conversation.id, 'Shorten it'));
    expect(useRouting.getState().parts).toEqual(['screw']);
  });

  it('approves a pending design before applying, and says so on the button', async () => {
    const { conversation, send } = setup();
    vi.spyOn(workspaceApi, 'getWorkspace').mockResolvedValue(snapshot(conversation.id, 'b'.repeat(64), DESIGN_ID));
    const approve = vi
      .spyOn(workspaceApi, 'transactWorkspace')
      .mockResolvedValue(snapshot(conversation.id, DESIGN_ID, null));
    // The workspace store is filled after the first render, like a fetch would.
    await waitFor(() => useWorkspaces.getState().put(snapshot(conversation.id, 'b'.repeat(64), DESIGN_ID)));
    fireEvent.click(await screen.findByRole('button', { name: 'Approve & apply: nut, Widen the bore' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(conversation.id, 'Widen the bore'));
    expect(approve).toHaveBeenCalledWith(expect.objectContaining({ id: conversation.id }), 'approve');
  });

  it('never applies to an older design', async () => {
    const { conversation, send } = setup();
    await waitFor(() => useWorkspaces.getState().put(snapshot(conversation.id, 'c'.repeat(64), null)));
    expect(await screen.findByText(/Edits start from the conversation/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply: nut, Widen the bore' })).toBeDisabled();
    expect(send).not.toHaveBeenCalled();
  });
});

it('offers approval before retrying missing parts and blocks stale designs', async () => {
  const message = makeMessage({ designId: DESIGN_ID, missingParts: [{ name: 'shock', reason: 'Provider unavailable' }] });
  const conversation = makeConversation({ messages: [message] });
  useConversations.setState({ items: [conversation], activeId: conversation.id });
  useWorkspaces.getState().put(snapshot(conversation.id, 'b'.repeat(64), DESIGN_ID));
  vi.spyOn(workspaceApi, 'getWorkspace').mockResolvedValue(snapshot(conversation.id, 'b'.repeat(64), DESIGN_ID));
  const approve = vi.spyOn(workspaceApi, 'transactWorkspace').mockResolvedValue(snapshot(conversation.id, DESIGN_ID, null));
  const retry = vi.spyOn(useChatTurns.getState(), 'retryParts').mockResolvedValue(true);
  render(<AssistantMessage message={message} design={makeDesign()} designMissing={false} onOpenDesign={() => {}} onOpenExport={() => {}} />);
  expect(screen.getByText(/Missing: shock/)).toBeInTheDocument();
  expect(screen.getByText(/Provider unavailable/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Approve & retry missing parts' }));
  await waitFor(() => expect(retry).toHaveBeenCalledWith(conversation.id, DESIGN_ID, ['shock']));
  expect(approve).toHaveBeenCalled();
  await waitFor(() => useWorkspaces.getState().put(snapshot(conversation.id, 'c'.repeat(64), null)));
  expect(screen.getByRole('button', { name: 'Retry missing parts' })).toBeDisabled();
});
