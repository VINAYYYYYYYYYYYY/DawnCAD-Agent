import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import {
  DESIGN_ID,
  DESIGN_ID_TWO,
  makeDesign,
  makeEvent,
} from './result-fixtures';
import { RevisionsTab } from './RevisionsTab';
import { buildRevisionEntries, collectJournalFacts } from './result-model';

const EVENTS = [
  makeEvent(1, 'design.intent', DESIGN_ID, { label: 'L-bracket 03', provider: 'freecad' }),
  makeEvent(2, 'design.checked', DESIGN_ID, { verified: true }),
  makeEvent(3, 'chat.turn', DESIGN_ID, { provider: 'claude_code', model: 'sonnet' }),
  makeEvent(4, 'chat.turn', DESIGN_ID_TWO, {
    provider: 'claude_code',
    model: 'sonnet',
    base_design_id: DESIGN_ID,
  }),
];

function entries() {
  return buildRevisionEntries(
    [DESIGN_ID, DESIGN_ID_TWO],
    DESIGN_ID_TWO,
    { [DESIGN_ID]: makeDesign(), [DESIGN_ID_TWO]: makeDesign({ design_id: DESIGN_ID_TWO, label: 'L-bracket 04' }) },
    collectJournalFacts(EVENTS),
    null,
  );
}

describe('the Revisions tab', () => {
  it('lists revisions oldest first and marks Current and Base from the journal', () => {
    render(
      <RevisionsTab
        entries={entries()}
        activeDesignId={DESIGN_ID_TWO}
        onSelectDesign={() => undefined}
        onRevise={() => undefined}
      />,
    );
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('L-bracket 03')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('L-bracket 04')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Base')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Current')).toBeInTheDocument();
    expect(screen.getByText(/Revisions in this conversation/)).toBeInTheDocument();
    expect(screen.getAllByText(/journal event #/).length).toBe(2);
  });

  it('never marks a Base when the journal carries no parent', () => {
    const withoutTurn = buildRevisionEntries(
      [DESIGN_ID, DESIGN_ID_TWO],
      DESIGN_ID_TWO,
      {
        [DESIGN_ID]: makeDesign(),
        [DESIGN_ID_TWO]: makeDesign({ design_id: DESIGN_ID_TWO }),
      },
      collectJournalFacts([
        makeEvent(1, 'design.measured', DESIGN_ID, {}),
        makeEvent(2, 'design.measured', DESIGN_ID_TWO, {}),
      ]),
      null,
    );
    render(
      <RevisionsTab
        entries={withoutTurn}
        activeDesignId={DESIGN_ID_TWO}
        onSelectDesign={() => undefined}
        onRevise={() => undefined}
      />,
    );
    expect(screen.queryByText('Base', { selector: '.badge' })).toBeNull();
  });

  it('shows the journal metadata and the dashed unavailable card for a missing design', () => {
    const onlySecond = buildRevisionEntries(
      [DESIGN_ID, DESIGN_ID_TWO],
      DESIGN_ID_TWO,
      { [DESIGN_ID_TWO]: makeDesign({ design_id: DESIGN_ID_TWO, label: 'L-bracket 04' }) },
      collectJournalFacts(EVENTS),
      null,
    );
    render(
      <RevisionsTab
        entries={onlySecond}
        activeDesignId={DESIGN_ID_TWO}
        onSelectDesign={() => undefined}
        onRevise={() => undefined}
      />,
    );
    expect(screen.getByText('L-bracket 03')).toBeInTheDocument();
    expect(screen.getByText(/Not held in this session/)).toBeInTheDocument();
    const missingRow = screen.getByText(/Not held in this session/).closest('li');
    expect(missingRow).toHaveAttribute('data-missing', 'true');
  });

  it('opens and revises a revision without claiming an update', async () => {
    const onSelect = vi.fn();
    const onRevise = vi.fn();
    render(
      <RevisionsTab
        entries={entries()}
        activeDesignId={DESIGN_ID_TWO}
        onSelectDesign={onSelect}
        onRevise={onRevise}
      />,
    );
    const rows = screen.getAllByRole('listitem');
    await userEvent.click(within(rows[0]!).getByRole('button', { name: 'Open' }));
    expect(onSelect).toHaveBeenCalledWith(DESIGN_ID);
    await userEvent.click(within(rows[1]!).getByRole('button', { name: 'Revise this' }));
    expect(onRevise).toHaveBeenCalledWith(DESIGN_ID_TWO);
    expect(within(rows[1]!).getByRole('button', { name: 'Open' })).toBeDisabled();
  });

  it('disables Revise this with the integration reason when the provider cannot revise', () => {
    render(
      <RevisionsTab
        entries={entries()}
        activeDesignId={DESIGN_ID_TWO}
        onSelectDesign={() => undefined}
        onRevise={() => undefined}
        reviseDisabledReason="The local provider cannot revise."
      />,
    );
    const rows = screen.getAllByRole('listitem');
    const revise = within(rows[0]!).getByRole('button', { name: 'Revise this' });
    expect(revise).toBeDisabled();
    expect(revise).toHaveAttribute('title', 'The local provider cannot revise.');
  });

  it('has the documented empty state', () => {
    render(
      <RevisionsTab
        entries={[]}
        activeDesignId={null}
        onSelectDesign={() => undefined}
        onRevise={() => undefined}
      />,
    );
    expect(screen.getByText('No revisions yet')).toBeInTheDocument();
    expect(screen.getByText('Use Revise on a design to create one.')).toBeInTheDocument();
  });
});
