import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { JournalEvent, JournalVerify } from '../../api/types';
import { downloadText } from '../../lib/download';
import { useJournal } from '../../state/journal';
import { LogsScreen } from './LogsScreen';
import { formatEpochTime } from './logFilters';

vi.mock('../../lib/download', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/download')>();
  return { ...actual, downloadText: vi.fn() };
});

const DESIGN_A = 'a'.repeat(64);
const NOW = Date.now();

function journalEvent(
  sequence: number,
  eventType: string,
  payload: Record<string, unknown> | null = {},
  offsetMs = 0,
): JournalEvent {
  return {
    sequence,
    event_type: eventType,
    aggregate_id: 'chat',
    payload:
      payload === null
        ? null
        : { design_id: DESIGN_A, provider: 'local', ...payload },
    digest: 'd'.repeat(64),
    occurred_at: new Date(NOW - offsetMs).toISOString(),
    previous_event_digest: 'e'.repeat(64),
    event_digest: 'f'.repeat(64),
  };
}

const VERIFIED: JournalVerify = {
  ok: true,
  event_count: 412,
  head_digest: '9'.repeat(64),
  first_bad_sequence: null,
};

const defaultProps = {
  events: [] as readonly JournalEvent[],
  verification: null as JournalVerify | null,
  verifying: false,
  verifyError: null,
  pollError: null,
  polling: false,
  designAvailable: true,
  backendLogAvailable: false,
  backendLogTail: null as readonly string[] | null,
  onVerify: () => undefined,
  onRefresh: () => undefined,
  onExportJsonl: () => undefined,
  onClearLoaded: () => undefined,
};

beforeEach(() => {
  useJournal.setState({ verifiedAt: null });
  vi.mocked(downloadText).mockClear();
});

afterEach(() => {
  useJournal.setState({ verifiedAt: null });
});

describe('LogsScreen chain badge', () => {
  it('calls Verify chain and reports the busy state', async () => {
    const onVerify = vi.fn();
    const { rerender } = render(<LogsScreen initialView="journal" {...defaultProps} onVerify={onVerify} />);
    const user = userEvent.setup({ writeToClipboard: false });
    await user.click(screen.getByRole('button', { name: 'Verify chain' }));
    expect(onVerify).toHaveBeenCalledTimes(1);
    rerender(<LogsScreen initialView="journal" {...defaultProps} onVerify={onVerify} verifying />);
    expect(screen.getByRole('button', { name: 'Verify chain' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Verify chain' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
  });

  it('shows Chain OK only for ok: true, with the reported time and head digest', () => {
    const verifiedAt = new Date('2026-11-03T14:33:02Z').getTime();
    useJournal.setState({ verifiedAt });
    render(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={[journalEvent(1, 'chat.turn')]}
        verification={VERIFIED}
      />,
    );
    expect(screen.getByText('Chain OK')).toBeInTheDocument();
    expect(screen.getByText('412 events')).toBeInTheDocument();
    expect(screen.getByText(`verified ${formatEpochTime(verifiedAt)}`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy head digest' })).toHaveTextContent(
      '99999999',
    );
  });

  it('names the first bad sequence and never claims Chain OK', () => {
    const { rerender } = render(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={[journalEvent(1, 'chat.turn')]}
        verification={{ ok: true, event_count: 1, head_digest: 'a'.repeat(64), first_bad_sequence: null }}
      />,
    );
    expect(screen.getByText('Chain OK')).toBeInTheDocument();
    rerender(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={[journalEvent(1, 'chat.turn')]}
        verification={{ ok: false, event_count: 1, head_digest: null, first_bad_sequence: 1 }}
      />,
    );
    expect(screen.queryByText('Chain OK')).toBeNull();
    expect(screen.getByText('Chain broken @ 1')).toBeInTheDocument();
    expect(screen.getByText('Chain not verified')).toBeInTheDocument();
    expect(screen.getByText(/Journal chain broken at event 1/)).toBeInTheDocument();

    rerender(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={[journalEvent(1, 'chat.turn')]}
        verification={{ ok: false, event_count: 1, head_digest: null, first_bad_sequence: null }}
      />,
    );
    expect(screen.getByText('Chain not verified')).toBeInTheDocument();
    expect(screen.getByText(/The journal chain was not verified/)).toBeInTheDocument();

    rerender(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={[journalEvent(1, 'chat.turn')]}
        verifyError="timeout"
      />,
    );
    expect(screen.getByText('Chain unknown')).toBeInTheDocument();
    expect(screen.getByText('Chain verification failed: timeout')).toBeInTheDocument();
  });

  it('derives the chain cell from the verify verdict, never colour alone', () => {
    const events = [
      journalEvent(1, 'chat.turn', {}, 2_000),
      journalEvent(2, 'chat.turn', {}, 1_000),
      journalEvent(3, 'chat.turn', {}, 0),
    ];
    const { rerender } = render(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={events}
        verification={{ ok: true, event_count: 2, head_digest: 'a'.repeat(64), first_bad_sequence: null }}
      />,
    );
    expect(
      within(screen.getByLabelText('Event 1, chat.turn')).getByText('ok'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByLabelText('Event 3, chat.turn')).getByText('—'),
    ).toBeInTheDocument();

    rerender(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={events}
        verification={{ ok: false, event_count: 3, head_digest: null, first_bad_sequence: 2 }}
      />,
    );
    expect(
      within(screen.getByLabelText('Event 1, chat.turn')).getByText('ok'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByLabelText('Event 2, chat.turn')).getByText('broken'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByLabelText('Event 3, chat.turn')).getByText('broken'),
    ).toBeInTheDocument();
  });
});

describe('LogsScreen filters', () => {
  it('filters by type and search and resets both', async () => {
    const events = [
      journalEvent(1, 'chat.turn', { provider: 'local' }, 2_000),
      journalEvent(2, 'design.checked', { verified: true }, 0),
    ];
    render(<LogsScreen initialView="journal" {...defaultProps} events={events} />);
    const user = userEvent.setup({ writeToClipboard: false });
    await user.click(screen.getByRole('button', { name: 'Type filter' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'chat.turn' }));
    await user.keyboard('{Escape}');
    expect(screen.getByLabelText('Event 1, chat.turn')).toBeInTheDocument();
    expect(screen.queryByLabelText('Event 2, design.checked')).toBeNull();
    expect(screen.getByText('1 of 2')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(screen.getByLabelText('Event 2, design.checked')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Search events'), 'design.checked');
    await waitFor(() => expect(screen.queryByLabelText('Event 1, chat.turn')).toBeNull());
    expect(screen.getByLabelText('Event 2, design.checked')).toBeInTheDocument();
    expect(screen.getByText('1 of 2')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(screen.getByText('2 of 2')).toBeInTheDocument();
  });

  it('renders an event type added later verbatim with its first payload string', () => {
    render(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={[
          journalEvent(1, 'chat.turn'),
          journalEvent(2, 'future.event', { provider: undefined, note: 'raw note' }),
        ]}
      />,
    );
    expect(screen.getByText('future.event')).toBeInTheDocument();
    expect(screen.getByText('raw note')).toBeInTheDocument();
  });
});

describe('LogsScreen inspector', () => {
  it('opens a selected event with pretty payload, raw entry and digests', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    const event = journalEvent(1, 'chat.turn', {
      provider: 'local',
      model: 'helper',
      usage: { input_tokens: 12, output_tokens: 3 },
    });
    render(<LogsScreen initialView="journal" {...defaultProps} events={[event]} />);
    const user = userEvent.setup({ writeToClipboard: false });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await user.click(screen.getByLabelText('Event 1, chat.turn'));
    const inspector = screen.getByRole('region', { name: 'Event 1 details' });
    expect(within(inspector).getByText('"provider"')).toBeInTheDocument();
    expect(within(inspector).getByText('"local"')).toBeInTheDocument();
    expect(within(inspector).getByText('Occurred at')).toBeInTheDocument();

    await user.click(within(inspector).getByRole('button', { name: 'Raw entry' }));
    expect(within(inspector).getByText('"event_type"')).toBeInTheDocument();
    expect(within(inspector).getByText('"sequence"')).toBeInTheDocument();
    expect(within(inspector).getByRole('button', { name: 'Payload' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(within(inspector).getByRole('button', { name: 'Copy event digest' }));
    expect(writeText).toHaveBeenCalledWith('f'.repeat(64));

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: 'Event 1 details' })).toBeNull();
  });

  it('explains an event with no payload', async () => {
    render(<LogsScreen initialView="journal" {...defaultProps} events={[journalEvent(1, 'chat.turn', null)]} />);
    const user = userEvent.setup({ writeToClipboard: false });
    await user.click(screen.getByLabelText('Event 1, chat.turn'));
    const inspector = screen.getByRole('region', { name: 'Event 1 details' });
    expect(within(inspector).getByText('This event has no payload.')).toBeInTheDocument();
  });
});

describe('LogsScreen copy, export and clear', () => {
  it('copies the selected event or the current page and exports the filtered rows', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    const onExportJsonl = vi.fn();
    const onClearLoaded = vi.fn();
    const events = [
      journalEvent(1, 'chat.turn', { provider: 'local' }, 2_000),
      journalEvent(2, 'design.checked', { verified: true }, 0),
    ];
    render(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={events}
        verification={VERIFIED}
        onExportJsonl={onExportJsonl}
        onClearLoaded={onClearLoaded}
      />,
    );
    const user = userEvent.setup({ writeToClipboard: false });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toContain('"sequence":2');
    expect(writeText.mock.calls[0]?.[0]).toContain('"sequence":1');

    await user.click(screen.getByLabelText('Event 2, design.checked'));
    writeText.mockClear();
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText.mock.calls[0]?.[0]).toContain('"sequence": 2');
    expect(writeText.mock.calls[0]?.[0]).toContain('\n');

    await user.click(screen.getByRole('button', { name: 'Export JSONL' }));
    expect(onExportJsonl).toHaveBeenCalledTimes(1);
    expect(downloadText).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText('Search events'), 'design.checked');
    await waitFor(() => expect(screen.getByText('1 of 2')).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Export JSONL' }));
    expect(downloadText).toHaveBeenCalledTimes(1);
    const [content, filename] = vi.mocked(downloadText).mock.calls[0]!;
    expect(filename).toBe('dawn-cad-studio-journal.jsonl');
    expect(content).toContain('design.checked');
    expect(content).not.toContain('chat.turn');

    await user.click(screen.getByRole('button', { name: 'Clear view' }));
    expect(onClearLoaded).toHaveBeenCalledTimes(1);
  });

  it('disables export and clear when no rows are loaded', () => {
    render(<LogsScreen initialView="journal" {...defaultProps} />);
    expect(screen.getByText('No events yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export JSONL' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Clear view' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeDisabled();
  });
});

describe('LogsScreen live tail and state notices', () => {
  it('freezes the view without stopping shared polling and resumes on Live tail', async () => {
    const first = [
      journalEvent(1, 'chat.turn', {}, 2_000),
      journalEvent(2, 'design.checked', {}, 1_000),
    ];
    const { rerender } = render(<LogsScreen initialView="journal" {...defaultProps} events={first} />);
    const user = userEvent.setup({ writeToClipboard: false });
    await user.click(screen.getByRole('switch', { name: 'Live tail' }));
    expect(screen.getByText(/Shared journal polling continues/)).toBeInTheDocument();
    rerender(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={[...first, journalEvent(3, 'artifact.stored', {}, 0)]}
      />,
    );
    expect(screen.queryByLabelText('Event 3, artifact.stored')).toBeNull();
    expect(screen.getByText('2 of 2')).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Live tail' }));
    expect(screen.getByLabelText('Event 3, artifact.stored')).toBeInTheDocument();
    expect(screen.getByText('3 of 3')).toBeInTheDocument();
  });

  it('shows poll, availability and verification-failure notices without changing the badge', () => {
    const { rerender } = render(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={[journalEvent(1, 'chat.turn')]}
        verification={VERIFIED}
        pollError="boom"
        designAvailable={null}
      />,
    );
    expect(screen.getByText(/Journal poll failed: boom/)).toBeInTheDocument();
    expect(
      screen.getByText('This backend does not report design availability; the journal may stay empty.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Chain OK')).toBeInTheDocument();
    rerender(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={[journalEvent(1, 'chat.turn')]}
        verification={VERIFIED}
        designAvailable={false}
      />,
    );
    expect(
      screen.getByText('This backend reports that design builds are not available right now.'),
    ).toBeInTheDocument();
  });
});

describe('LogsScreen backend log tab', () => {
  it('explains the absence when no shell bridge supplies a captured log', () => {
    render(<LogsScreen initialView="journal" {...defaultProps} events={[journalEvent(1, 'chat.turn')]} />);
    expect(
      screen.getByText(/This build does not provide the backend log/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Backend log' })).toBeNull();
  });

  it('renders the captured tail with follow, copy and export', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    const tail = ['dawn-cad-studio listening on 127.0.0.1:8791', 'worker ready'];
    render(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={[journalEvent(1, 'chat.turn')]}
        backendLogAvailable
        backendLogTail={tail}
      />,
    );
    const user = userEvent.setup({ writeToClipboard: false });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await user.click(screen.getByRole('tab', { name: 'Backend log' }));
    const panel = screen.getByRole('region', { name: 'Backend log' });
    expect(within(panel).getByLabelText('Backend log tail')).toHaveTextContent('worker ready');
    expect(within(panel).getByRole('switch', { name: 'Follow' })).toBeChecked();
    await user.click(within(panel).getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(tail.join('\n'));
    await user.click(within(panel).getByRole('button', { name: 'Export' }));
    expect(downloadText).toHaveBeenCalledWith(
      tail.join('\n'),
      'dawn-cad-studio-backend.log',
      'text/plain;charset=utf-8',
    );
  });

  it('says the bridge supplied no lines when the tail is null', async () => {
    render(
      <LogsScreen initialView="journal"
        {...defaultProps}
        events={[journalEvent(1, 'chat.turn')]}
        backendLogAvailable
        backendLogTail={null}
      />,
    );
    const user = userEvent.setup({ writeToClipboard: false });
    await user.click(screen.getByRole('tab', { name: 'Backend log' }));
    expect(screen.getByText('No backend log lines')).toBeInTheDocument();
    expect(
      screen.getByText(/the bridge did not supply any lines/),
    ).toBeInTheDocument();
  });
});

describe('Logs clears only its own view', () => {
  it('removes rows locally and leaves the shared journal and Builds untouched', async () => {
    const events = [
      journalEvent(1, 'chat.turn', { provider: 'local' }, 2_000),
      journalEvent(2, 'design.checked', { verified: true }, 0),
    ];
    const onClearLoaded = vi.fn();
    render(<LogsScreen initialView="journal" {...defaultProps} events={events} onClearLoaded={onClearLoaded} />);
    const user = userEvent.setup({ writeToClipboard: false });
    expect(screen.getByLabelText('Event 2, design.checked')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear view' }));
    expect(onClearLoaded).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('Event 2, design.checked')).toBeNull();
    expect(screen.getByText('No events yet')).toBeInTheDocument();
    // The prop array is untouched; this is the same object Builds reads.
    expect(events).toHaveLength(2);
  });

  it('asks for confirmation only above 100 loaded rows', async () => {
    const many = Array.from({ length: 101 }, (_, index) =>
      journalEvent(index + 1, 'chat.turn', { provider: 'local' }, index),
    );
    render(<LogsScreen initialView="journal" {...defaultProps} events={many} />);
    const user = userEvent.setup({ writeToClipboard: false });
    await user.click(screen.getByRole('button', { name: 'Clear view' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText(/101 loaded events/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Clear view' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByText('No events yet')).toBeInTheDocument();
  });
});
