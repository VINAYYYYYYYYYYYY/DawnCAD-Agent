import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { it, expect } from 'vitest';
import type { JournalEvent } from '../../api/types';
import { EngineeringLog } from './EngineeringLog';

it('shows call details and wall time under the matching chat turn', async () => {
  const event = (sequence: number, event_type: string, payload: Record<string, unknown>): JournalEvent => ({
    sequence, event_type, payload, aggregate_id: 'studio', occurred_at: '2026-11-11T10:00:00Z',
    digest: 'd', previous_event_digest: 'p', event_digest: 'e',
  });
  render(<EngineeringLog events={[
    event(1, 'provider.call', { turn_id: 'a', purpose: 'part_repair', seconds: 1.2, input_tokens: 12, output_tokens: 3, result: 'ok' }),
    event(2, 'chat.turn', { turn_id: 'a', seconds: 2.3 }),
  ]} />);
  await userEvent.click(screen.getByRole('switch', { name: 'Show chat turns' }));
  expect(screen.getByText(/part repair · 1.2 s · 12 in \/ 3 out tokens/)).toBeInTheDocument();
  expect(screen.getByText('Total: 2.3 s')).toBeInTheDocument();
});
