import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { usePreferences } from '../../state/preferences';
import type { JournalEvent } from '../../api/types';
import { deriveAssemblyProgress } from './conversationSupport';
import { WorkingRow } from './WorkingRow';

beforeEach(() => {
  usePreferences.getState().reset();
});

describe('WorkingRow', () => {
  it('shows the honest working facts and the real stage lines', () => {
    render(
      <WorkingRow
        elapsedMs={1_200}
        stageLines={['design.intent', 'design.compiled']}
      />,
    );
    expect(screen.getByText('Working…')).toBeInTheDocument();
    expect(screen.getByText('0:01')).toBeInTheDocument();
    expect(screen.getByText('design.intent')).toBeInTheDocument();
    expect(screen.getByText('design.compiled')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Working');
  });

  it('hides the stage lines when the preference is off but keeps the clock', () => {
    act(() => usePreferences.getState().setShowStageLines(false));
    render(<WorkingRow elapsedMs={2_000} stageLines={['design.intent']} />);
    expect(screen.queryByText('design.intent')).toBeNull();
    expect(screen.queryByText(/No journal stage/)).toBeNull();
    expect(screen.getByText('Working…')).toBeInTheDocument();
    expect(screen.getByText('0:02')).toBeInTheDocument();
  });

  it('reports stopping with the backend note', () => {
    render(<WorkingRow elapsedMs={null} stageLines={[]} stopping />);
    expect(screen.getByText('Stopping…')).toBeInTheDocument();
    expect(screen.getByText(/may still finish/)).toBeInTheDocument();
  });
});

it('renders real assembly progress only after a matching plan', () => {
  const event = (sequence: number, stage: string, done: number, part: string | null, note: string | null, conversation = 'chat'): JournalEvent => ({ sequence, event_type: 'assembly.progress', aggregate_id: '', payload: { conversation_id: conversation, stage, done, total: 20, part, note }, occurred_at: '2026-11-12T12:00:01Z', digest: '', previous_event_digest: '', event_digest: '' });
  const events = [event(1, 'plan', 0, null, null), event(2, 'part_done', 1, 'pivot', null), event(3, 'part_retry', 1, 'shock', 'provider network error, retrying in 2 s'), event(4, 'building', 1, null, null), event(5, 'part_done', 20, 'other', null, 'other-chat')];
  expect(deriveAssemblyProgress(events.slice(1), 'chat', Date.parse('2026-11-12T12:00:00Z'))).toBeNull();
  expect(deriveAssemblyProgress(events, 'chat', Date.parse('2026-11-12T12:00:02Z'))).toBeNull();
  const progress = deriveAssemblyProgress(events, 'chat', Date.parse('2026-11-12T12:00:00Z'));
  render(<WorkingRow elapsedMs={1000} stageLines={progress?.lines ?? []} progress={progress} />);
  expect(screen.getByText('Parts 1 of 20 authored · 1 retrying · building in CAD')).toBeInTheDocument();
  expect(screen.getByRole('progressbar')).toHaveAttribute('value', '1');
  expect(screen.getByText('pivot authored')).toBeInTheDocument();
  expect(screen.getByText('shock: provider network error, retrying in 2 s')).toBeInTheDocument();
});

it('keeps authored counts across call and build events and shows planning', () => {
  const event = (sequence: number, stage: string, done: number, total: number, note: string | null = null): JournalEvent => ({ sequence, event_type: 'assembly.progress', aggregate_id: '', payload: { conversation_id: 'chat', stage, done, total, note }, occurred_at: '2026-11-12T12:00:01Z', digest: '', previous_event_digest: '', event_digest: '' });
  const start = Date.parse('2026-11-12T12:00:00Z');
  expect(deriveAssemblyProgress([event(1,'call_started',0,0,'design call · reasoning default')], 'chat', start)?.summary).toBe('Planning');
  expect(deriveAssemblyProgress([event(1,'plan',0,20),event(2,'part_done',12,20),event(3,'call_started',0,0),event(4,'build_started',0,0)],'chat',start)?.done).toBe(12);
});

it('shows live arriving prose in a stream preview while still working', () => {
  render(
    <WorkingRow
      elapsedMs={1000}
      stageLines={[]}
      streamingText="The bracket flange is 60 mm wide"
    />,
  );
  expect(screen.getByText('The bracket flange is 60 mm wide')).toBeInTheDocument();
  expect(document.querySelector('.chat-working__stream')).not.toBeNull();
  expect(screen.getByText('Working…')).toBeInTheDocument();
});
