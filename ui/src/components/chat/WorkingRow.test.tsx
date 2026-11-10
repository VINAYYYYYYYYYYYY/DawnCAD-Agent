import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { usePreferences } from '../../state/preferences';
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
