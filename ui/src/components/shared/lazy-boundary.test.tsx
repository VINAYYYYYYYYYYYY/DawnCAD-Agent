import { render, screen } from '@testing-library/react';
import { lazy } from 'react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LazyBoundary } from './LazyBoundary';

const NeverLoads = lazy(
  () => new Promise<{ default: () => ReactNode }>(() => undefined),
);

function Broken(): ReactNode {
  throw new Error('chunk unavailable');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('LazyBoundary', () => {
  it('announces a deferred feature while its module loads', () => {
    render(
      <LazyBoundary label="Example feature">
        <NeverLoads />
      </LazyBoundary>,
    );

    expect(screen.getByRole('status', { name: 'Loading Example feature' })).toBeInTheDocument();
  });

  it('keeps a failed deferred import visible and recoverable', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <LazyBoundary label="Example feature">
        <Broken />
      </LazyBoundary>,
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Example feature could not be loaded.');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  });
});
