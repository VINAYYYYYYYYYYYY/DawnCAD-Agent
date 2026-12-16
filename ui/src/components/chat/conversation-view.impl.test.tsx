import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { DesignCheck } from '../../api/types';
import { useChatTurns } from '../../state/chatTurns';
import { ConversationView } from './ConversationView';
import {
  CONVERSATION_PROPS,
  DESIGN_ID,
  makeConversation,
  makeDesign,
  makeMessage,
} from './chatTestFixtures';

function failedChecks(): DesignCheck[] {
  return [
    {
      id: 'volume',
      label: 'Volume',
      expected: [83_000, 85_000],
      measured: null,
      tolerance: 10,
      unit: 'mm3',
      passed: false,
      status: 'failed',
    },
    {
      id: 'mass',
      label: 'Mass budget',
      expected: 230,
      measured: null,
      tolerance: 1,
      unit: 'g',
      passed: false,
      status: 'not_reported',
    },
  ];
}

describe('ConversationView', () => {
  it('renders the real header facts, message metadata and design card', async () => {
    const user = userEvent.setup();
    const clipboardWrite = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const design = makeDesign();
    const message = makeMessage({ designId: DESIGN_ID });
    const onRetryMessage = vi.fn();
    const onRevise = vi.fn();
    const onOpenDesign = vi.fn();
    const onOpenExport = vi.fn();

    render(
      <ConversationView
        {...CONVERSATION_PROPS}
        conversation={makeConversation({ messages: [message] })}
        activeDesign={design}
        onRetryMessage={onRetryMessage}
        onRevise={onRevise}
        onOpenDesign={onOpenDesign}
        onOpenExport={onOpenExport}
      />,
    );

    expect(screen.getByRole('heading', { name: 'L-bracket · 200 N' })).toBeInTheDocument();
    expect(screen.getAllByText(/measured by FreeCAD 1.1.4/).length).toBeGreaterThan(0);
    expect(screen.getByText('Anthropic · claude-sonnet-4-5')).toBeInTheDocument();
    expect(screen.getByText('1.2 s')).toBeInTheDocument();
    expect(screen.getByText('1,284 in · 96 out')).toBeInTheDocument();
    expect(screen.getByText('Verified')).toBeInTheDocument();
    expect(screen.getByText('1/1 checks')).toBeInTheDocument();
    expect(screen.getByText('a'.repeat(8))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Design L-bracket 03/ }));
    expect(screen.getByText('60.00 × 45.00 × 40.00 mm')).toBeInTheDocument();
    expect(screen.getByText('84,120.00 mm³')).toBeInTheDocument();
    expect(screen.queryByText(/FEA|Assembly constraints|von Mises/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Copy reply' }));
    await Promise.resolve();
    expect(clipboardWrite).toHaveBeenCalledWith('Here is a 60 × 45 × 40 mm bracket.');

    await user.click(screen.getByRole('button', { name: 'Retry this turn' }));
    expect(onRetryMessage).toHaveBeenCalledWith(message.id);

    await user.click(screen.getByRole('button', { name: 'Revise L-bracket 03' }));
    expect(onRevise).toHaveBeenCalledWith(DESIGN_ID);

    await user.click(screen.getByRole('button', { name: 'Open panel' }));
    expect(onOpenDesign).toHaveBeenCalledWith(DESIGN_ID);

    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect(onOpenExport).toHaveBeenCalledWith(DESIGN_ID);
  });

  it('auto-expands a failed design and prints missing measurements as em dashes', () => {
    const design = makeDesign({
      verified: false,
      checks: failedChecks(),
      measured: {
        volume_mm3: null,
        surface_area_mm2: 18_450,
        centroid_mm: null,
        bounds: null,
        size_mm: null,
        valid: null,
        solid_count: 1,
        mass_g: null,
      },
      warnings: ['The provider reported a thin wall.'],
    });

    render(
      <ConversationView
        {...CONVERSATION_PROPS}
        conversation={makeConversation({
          messages: [makeMessage({ designId: DESIGN_ID })],
        })}
        activeDesign={design}
        onRevise={() => undefined}
      />,
    );

    expect(screen.getByText('Unverified')).toBeInTheDocument();
    expect(screen.getByText('1 failed · 1 not reported of 2')).toBeInTheDocument();
    expect(screen.getByText('The provider reported a thin wall.')).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    expect(screen.queryByText('Mass')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Section A–A' })).toBeNull();
  });

  it('names the local helper and shows an em dash for unreported duration without inventing usage', () => {
    render(
      <ConversationView
        {...CONVERSATION_PROPS}
        conversation={makeConversation({
          messages: [
            makeMessage({
              provider: 'local',
              model: null,
              usage: null,
              elapsedMs: null,
            }),
          ],
        })}
      />,
    );

    expect(screen.getByText('Local helper')).toBeInTheDocument();
    expect(
      screen.getByTitle('No round-trip duration was recorded for this turn.'),
    ).toBeInTheDocument();
    // No token row at all: the panel must not imply usage the provider never reported.
    expect(
      screen.queryByTitle('No token counts were reported for this turn.'),
    ).toBeNull();
    expect(screen.queryByText(/in · .* out/)).toBeNull();
  });

  it('shows honest waiting with real stage lines and a cancelled notice', () => {
    render(
      <ConversationView
        {...CONVERSATION_PROPS}
        conversation={makeConversation({
          messages: [
            makeMessage({
              id: 'cancelled',
              text: '',
              designId: null,
              cancelled: true,
            }),
          ],
        })}
        sending
        elapsedMs={42_000}
        stageLines={['provider.build.requested', 'view.imported — 1,842 triangles']}
      />,
    );

    expect(screen.getByText('Working…')).toBeInTheDocument();
    expect(screen.getByText('0:42')).toBeInTheDocument();
    expect(screen.queryByText('provider.build.requested')).toBeNull();
    expect(screen.queryByText('view.imported — 1,842 triangles')).toBeNull();
    expect(screen.getByText('Cancelled — the turn was stopped.')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('renders an error envelope verbatim with its safe retry action', async () => {
    const user = userEvent.setup();
    const onRetryFailure = vi.fn();
    render(
      <ConversationView
        {...CONVERSATION_PROPS}
        conversation={makeConversation({ messages: [] })}
        failures={[
          {
            id: 'failure-1',
            code: '504 provider_timeout',
            message: 'The provider exceeded its turn budget.',
            details: ['retryable', 'round trip 3:02'],
            retryable: true,
          },
        ]}
        onRetryFailure={onRetryFailure}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('504 provider_timeout');
    expect(screen.getByText('The provider exceeded its turn budget.')).toBeInTheDocument();
    expect(screen.getByText('retryable · round trip 3:02')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetryFailure).toHaveBeenCalledWith('failure-1');
    expect(screen.queryByText(/FEA|Assembly constraints/i)).toBeNull();
  });

  it('fills the composer from a suggestion card and never sends it', async () => {
    const user = userEvent.setup();
    const onUsePrompt = vi.fn();
    render(
      <ConversationView
        {...CONVERSATION_PROPS}
        conversation={makeConversation({ messages: [] })}
        onUsePrompt={onUsePrompt}
      />,
    );

    expect(screen.getByRole('heading', { name: 'How can I help?' })).toBeInTheDocument();
    // The missing-CAD hint now lives on the composer chip, not in the empty thread.
    expect(screen.queryByText(/No CAD tool selected/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /Size an L-bracket/ }));
    expect(onUsePrompt).toHaveBeenCalledTimes(1);
    expect(onUsePrompt.mock.calls[0]?.[0]).toContain('200 N downward load');
  });

  it('shows the local-history notice only when history is off', () => {
    const { rerender } = render(
      <ConversationView
        {...CONVERSATION_PROPS}
        conversation={makeConversation({ messages: [] })}
        localHistory={false}
      />,
    );
    expect(screen.getByText(/Local history is off/)).toBeInTheDocument();

    rerender(
      <ConversationView
        {...CONVERSATION_PROPS}
        conversation={makeConversation({ messages: [] })}
        localHistory
      />,
    );
    expect(screen.queryByText(/Local history is off/)).toBeNull();
  });

  it('shows Jump to latest after the reader scrolls away from the bottom', () => {
    const conversation = makeConversation();
    const message = makeMessage({ designId: null });
    const messages = Array.from({ length: 8 }, (_, index) => ({
      ...message,
      id: `message-${index}`,
      text: `Message ${index}`,
    }));
    const conversationWithMessages = { ...conversation, messages };
    render(
      <ConversationView
        {...CONVERSATION_PROPS}
        conversation={conversationWithMessages}
      />,
    );

    const log = screen.getByRole('log', { name: 'Conversation' });
    Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 1_000 });
    Object.defineProperty(log, 'clientHeight', { configurable: true, value: 200 });
    log.scrollTop = 100;
    fireEvent.scroll(log);

    const jump = screen.getByRole('button', { name: 'Jump to latest' });
    fireEvent.click(jump);
    expect(log.scrollTop).toBe(1_000);
  });

  it('offers a rename input that keeps the title when the rename is refused', async () => {
    const user = userEvent.setup();
    const onRename = vi.fn(() => false);
    render(<ConversationView {...CONVERSATION_PROPS} onRename={onRename} />);

    await user.click(screen.getByRole('button', { name: 'L-bracket · 200 N' }));
    const input = screen.getByRole('textbox', { name: 'Conversation title' });
    await user.clear(input);
    await user.type(input, '   ');
    await user.keyboard('{Enter}');
    expect(onRename).toHaveBeenCalledWith('   ');
    expect(screen.getByRole('textbox', { name: 'Conversation title' })).toBe(input);
  });

  it('shows live streaming text for the active turn and clears it when idle', () => {
    const conversation = makeConversation({ messages: [] });
    act(() => {
      useChatTurns.setState({
        activeConversationId: conversation.id,
        activeStartedAt: Date.now(),
        streamingText: 'The bracket flange is arriving…',
        streamingStages: ['plan: base'],
      });
    });
    try {
      const { rerender } = render(
        <ConversationView
          {...CONVERSATION_PROPS}
          conversation={conversation}
          sending
        />,
      );
      expect(screen.getByText('The bracket flange is arriving…')).toBeInTheDocument();
      expect(document.querySelector('.chat-working__stream')).not.toBeNull();

      rerender(
        <ConversationView
          {...CONVERSATION_PROPS}
          conversation={conversation}
          sending={false}
        />,
      );
      expect(screen.queryByText('The bracket flange is arriving…')).toBeNull();
    } finally {
      act(() => useChatTurns.getState().reset());
    }
  });
});
