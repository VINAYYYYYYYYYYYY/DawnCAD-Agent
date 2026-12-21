import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ClarificationSpec } from '../../api/types';
import { useChatTurns } from '../../state/chatTurns';
import { useConversations } from '../../state/conversations';
import { ClarificationKey } from './ClarificationKey';

const SHAFT_SPEC: ClarificationSpec = {
  title: 'Stepped shaft — open dimensions',
  summary: 'Confirm segment lengths and shoulder relief below.',
  diagram: {
    kind: 'stepped_shaft',
    total_length_mm: 120,
    sections: [
      { id: 'L1', label: 'Input', diameter_mm: 12, suggested_mm: 30 },
      { id: 'L2', label: 'Bearing seat', diameter_mm: 20, suggested_mm: 50 },
      { id: 'L3', label: 'Output', diameter_mm: 10, suggested_mm: 40 },
    ],
    shoulders: [
      { id: 'S1', between: ['L1', 'L2'], label: 'Ø12 → Ø20' },
      { id: 'S2', between: ['L2', 'L3'], label: 'Ø20 → Ø10' },
    ],
  },
  questions: [
    {
      kind: 'split_length',
      id: 'lengths',
      label: 'Segment lengths',
      total_mm: 120,
      fields: [
        { key: 'L1', label: 'Ø12 Input', diameter_mm: 12, suggested: 30 },
        { key: 'L2', label: 'Ø20 Bearing seat', diameter_mm: 20, suggested: 50 },
        { key: 'L3', label: 'Ø10 Output', diameter_mm: 10, suggested: 40 },
      ],
    },
    {
      kind: 'single_choice',
      id: 'relief_type',
      label: 'Shoulder relief geometry',
      options: [
        {
          id: 'undercut',
          label: 'Undercut groove',
          detail: 'Recessed below journal',
          visual: 'undercut_groove',
          recommended: true,
          params: [
            { key: 'w', label: 'Width w', unit: 'mm', default_value: 1, min: 0.25, max: 5, step: 0.25 },
            { key: 'd', label: 'Radial depth d', unit: 'mm', default_value: 0.5, min: 0.1, max: 2.5, step: 0.1 },
          ],
        },
        {
          id: 'step',
          label: '1 mm relief step',
          visual: 'relief_step',
        },
        {
          id: 'none',
          label: 'Sharp 90° shoulder',
          visual: 'sharp_shoulder',
        },
      ],
    },
    {
      kind: 'multi_choice',
      id: 'relief_shoulders',
      label: 'Apply relief at shoulders',
      options: [
        { id: 'S1', label: 'S1 (Ø12 → Ø20)', recommended: true },
        { id: 'S2', label: 'S2 (Ø20 → Ø10)', recommended: true },
      ],
    },
  ],
};

describe('ClarificationKey', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the schematic honesty badge, detail zoom, and composes an auditable reply', async () => {
    const sendTurn = vi.fn().mockResolvedValue(true);
    const markResolved = vi.fn();
    vi.spyOn(useChatTurns, 'getState').mockReturnValue({
      ...useChatTurns.getState(),
      sendTurn,
    });
    vi.spyOn(useConversations, 'getState').mockReturnValue({
      ...useConversations.getState(),
      markClarificationResolved: markResolved,
    });

    render(
      <ClarificationKey
        conversationId="conv-1"
        messageId="msg-1"
        spec={SHAFT_SPEC}
      />,
    );

    expect(screen.getByText('SCHEMATIC KEY · NOT BUILT')).toBeInTheDocument();
    expect(screen.getByText('Detail S1 · Ø12 → Ø20')).toBeInTheDocument();
    expect(screen.getByText('Groove Ø11 mm')).toBeInTheDocument();

    // Update L1 from 30 to 25 — auto-balance adjusts L3 to 45
    const l1 = screen.getByLabelText('L1 Ø12 Input length in mm') as HTMLInputElement;
    fireEvent.change(l1, { target: { value: '25' } });
    expect((screen.getByLabelText('L3 Ø10 Output length in mm') as HTMLInputElement).value).toBe('45');

    // Switch relief to 1 mm relief step
    fireEvent.click(screen.getByRole('radio', { name: /1 mm relief step/i }));
    expect(screen.getByText('1 mm relief step', { selector: 'text' })).toBeInTheDocument();

    // Confirm sends a plain-English turn and marks resolved
    fireEvent.click(screen.getByRole('button', { name: /confirm & build/i }));
    expect(markResolved).toHaveBeenCalledWith('conv-1', 'msg-1');
    expect(sendTurn).toHaveBeenCalledWith(
      'conv-1',
      expect.stringContaining('L1 = 25 mm'),
    );
    expect(sendTurn).toHaveBeenCalledWith(
      'conv-1',
      expect.stringContaining('1 mm relief step'),
    );
  });

  it('disables Confirm when manual segment lengths do not equal total', () => {
    render(
      <ClarificationKey
        conversationId="conv-1"
        messageId="msg-1"
        spec={SHAFT_SPEC}
      />,
    );

    fireEvent.click(screen.getByLabelText(/auto-solve last/i));
    const l1 = screen.getByLabelText('L1 Ø12 Input length in mm');
    fireEvent.change(l1, { target: { value: '10' } });

    expect(screen.getByRole('button', { name: /confirm & build/i })).toBeDisabled();
    expect(screen.getByText(/total is 100 mm/i)).toBeInTheDocument();
  });
});
