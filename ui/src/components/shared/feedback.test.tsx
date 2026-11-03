import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CopyButton } from './CopyButton';
import { EmptyState } from './EmptyState';
import { Skeleton } from './Skeleton';
import { ToastHost, toastError, toastSuccess, useToasts } from './Toast';

afterEach(() => {
  useToasts.getState().clear();
  vi.useRealTimers();
});

describe('Toast', () => {
  it('renders a success as a status and auto-dismisses after five seconds', () => {
    vi.useFakeTimers();
    render(<ToastHost />);
    act(() => {
      toastSuccess('Key saved');
    });
    expect(screen.getByRole('status')).toHaveTextContent('Key saved');
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps an error until dismissed and uses role alert', async () => {
    render(<ToastHost />);
    act(() => {
      toastError('Export failed', 'geometry_worker_unavailable');
    });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Export failed');
    expect(alert).toHaveTextContent('geometry_worker_unavailable');
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('collapses duplicate identical toasts into one with a count', () => {
    render(<ToastHost />);
    act(() => {
      toastSuccess('Reconnected');
      toastSuccess('Reconnected');
    });
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Reconnected (2)');
  });

  it('shows at most three toasts', () => {
    render(<ToastHost />);
    act(() => {
      toastSuccess('one');
      toastSuccess('two');
      toastSuccess('three');
      toastSuccess('four');
    });
    expect(screen.getAllByRole('status')).toHaveLength(3);
    expect(screen.queryByText('one')).toBeNull();
  });
});

describe('CopyButton', () => {
  it('copies the reported value and confirms it with a toast', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    render(
      <>
        <CopyButton value={'a'.repeat(64)} label="design ID" />
        <ToastHost />
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('a'.repeat(64));
    expect(screen.getByRole('status')).toHaveTextContent('Copied design ID');
  });

  it('reports a refused clipboard as an error', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => Promise.reject(new Error('denied'))) },
    });
    render(
      <>
        <CopyButton value="x" label="design ID" />
        <ToastHost />
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Copy failed: the clipboard is not available',
    );
  });
});

describe('EmptyState', () => {
  it('says what will appear and how to make it appear', () => {
    render(
      <EmptyState
        title="No builds yet"
        description="Ask for a part in a chat, and the build will appear here."
        action={<button type="button">New chat</button>}
      />,
    );
    expect(screen.getByText('No builds yet')).toBeInTheDocument();
    expect(screen.getByText('Ask for a part in a chat, and the build will appear here.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New chat' })).toBeInTheDocument();
  });
});

describe('Skeleton', () => {
  it('is a static labelled loading frame', () => {
    render(<Skeleton rows={2} label="Loading builds" />);
    expect(screen.getByRole('status', { name: 'Loading builds' })).toBeInTheDocument();
    expect(document.querySelector('.skeleton__row')).not.toBeNull();
    expect(document.querySelector('.skeleton')?.className).not.toContain('shimmer');
  });
});
