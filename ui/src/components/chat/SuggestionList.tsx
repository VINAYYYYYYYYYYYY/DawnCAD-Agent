import { Lightbulb, TriangleAlert } from 'lucide-react';
import { useState } from 'react';

import type { Suggestion } from '../../api/types';
import { useChatTurns } from '../../state/chatTurns';
import { useConversations } from '../../state/conversations';
import { baseState, prepareBase, STALE_DESIGN_DETAIL } from '../../state/reviseBase';
import { useRouting } from '../../state/routing';
import { useWorkspaces } from '../../state/workspaces';
import { Button } from '../shared/Button';
import { toastError, toastInfo, toastWarning } from '../shared/Toast';

interface Row {
  suggestion: Suggestion;
  index: number;
}

export interface SuggestionListProps {
  conversationId: string;
  messageId: string;
  designId: string;
  suggestions: readonly Suggestion[];
  dismissed: readonly number[];
}

/**
 * Knock-on changes for the other parts after a part revision. Nothing is
 * changed until the user presses Apply; Apply sends a part revision turn
 * whose reply carries the next suggestions, so the list keeps running.
 */
export function SuggestionList({ conversationId, messageId, designId, suggestions, dismissed }: SuggestionListProps) {
  const [busy, setBusy] = useState(false);
  const snapshot = useWorkspaces((state) => state.byId[conversationId]);
  const state = baseState(snapshot, designId);
  const rows: Row[] = suggestions
    .map((suggestion, index) => ({ suggestion, index }))
    .filter(({ index }) => !dismissed.includes(index));
  if (rows.length === 0) return null;
  const stale = state === 'stale';
  const verb = state === 'pending' ? 'Approve & apply' : 'Apply';

  async function apply(chosen: Row[]) {
    setBusy(true);
    try {
      const prepared = await prepareBase(conversationId, designId);
      if (prepared === 'stale') {
        toastWarning('This design is no longer the current model', STALE_DESIGN_DETAIL);
        return;
      }
      if (prepared === 'approved') toastInfo('Design approved', 'The suggestion is applied to it.');
      const routing = useRouting.getState();
      routing.beginEdit(designId);
      routing.setParts([...new Set(chosen.map(({ suggestion }) => suggestion.part))]);
      const prompt =
        chosen.length === 1
          ? chosen[0]!.suggestion.change
          : chosen.map(({ suggestion }) => `${suggestion.part}: ${suggestion.change}`).join('\n');
      await useChatTurns.getState().sendTurn(conversationId, prompt);
    } catch (error) {
      toastError('The suggestion was not applied', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="part-suggestions" aria-label="Suggested changes">
      <header className="part-suggestions__head">
        <Lightbulb size={14} aria-hidden="true" />
        <span className="part-suggestions__title">Suggested changes to the other parts</span>
        {rows.length >= 2 ? (
          <Button size="sm" disabled={busy || stale} onClick={() => void apply(rows)}>
            {state === 'pending' ? 'Approve & apply all' : 'Apply all'}
          </Button>
        ) : null}
      </header>
      {stale ? (
        <p className="part-suggestions__note">
          <TriangleAlert size={13} aria-hidden="true" /> {STALE_DESIGN_DETAIL}
        </p>
      ) : null}
      <ul className="part-suggestions__list">
        {rows.map(({ suggestion, index }) => (
          <li key={index} className="part-suggestions__row" data-source={suggestion.source}>
            <span className="part-suggestions__part">{suggestion.part}</span>
            <div className="part-suggestions__body">
              <span className="part-suggestions__change">{suggestion.change}</span>
              <span className="part-suggestions__reason">
                {suggestion.source === 'fit' ? 'Fit check: ' : ''}
                {suggestion.reason}
              </span>
            </div>
            <div className="part-suggestions__actions">
              <Button
                size="sm"
                disabled={busy || stale}
                aria-label={`${verb}: ${suggestion.part}, ${suggestion.change}`}
                onClick={() => void apply([{ suggestion, index }])}
              >
                {verb}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Dismiss: ${suggestion.part}, ${suggestion.change}`}
                onClick={() => useConversations.getState().dismissSuggestion(conversationId, messageId, index)}
              >
                Dismiss
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
