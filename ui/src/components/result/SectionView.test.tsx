import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import type { SectionResponse } from '../../api/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeDesign, makeSection } from './result-fixtures';
import { SectionView } from './SectionView';
import { clearSectionCache } from './useSection';

const api = vi.hoisted(() => ({ getSection: vi.fn() }));

vi.mock('../../api/design', () => ({ getSection: api.getSection }));

function Harness({ onResolved }: { onResolved?: (response: SectionResponse) => void }) {
  const [plane, setPlane] = useState<'XY' | 'XZ' | 'YZ'>('XZ');
  const [midplane, setMidplane] = useState(true);
  const [offsetMm, setOffsetMm] = useState(0);
  return (
    <SectionView
      design={makeDesign()}
      plane={plane}
      onPlaneChange={setPlane}
      midplane={midplane}
      onMidplaneChange={setMidplane}
      offsetMm={offsetMm}
      onOffsetChange={setOffsetMm}
      onResolved={onResolved ?? (() => undefined)}
    />
  );
}

beforeEach(() => {
  clearSectionCache();
  api.getSection.mockReset();
  api.getSection.mockResolvedValue(makeSection());
});

describe('the section tab', () => {
  it('asks for the backend mid-plane by default and reports the resolved offset', async () => {
    const onResolved = vi.fn();
    render(<Harness onResolved={onResolved} />);
    const sheet = await screen.findByRole('img', { name: /Section XZ/ });
    expect(sheet).toBeInTheDocument();
    expect(api.getSection.mock.calls[0]?.slice(0, 3)).toEqual([
      makeDesign().design_id,
      'XZ',
      undefined,
    ]);
    expect(screen.getByText('Kernel area')).toBeInTheDocument();
    expect(screen.getByText('1100.00 mm²')).toBeInTheDocument();
    expect(screen.getByText('22.50 mm')).toBeInTheDocument();
    expect(screen.getByText('1 outer · 1 inner')).toBeInTheDocument();
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith(makeSection()));
  });

  it('changes the plane immediately and keeps the mid-plane request', async () => {
    api.getSection.mockImplementation(
      async (_id: string, plane: string) => ({ ...makeSection(), plane }),
    );
    render(<Harness />);
    await screen.findByRole('img', { name: /Section XZ/ });
    await userEvent.click(screen.getByRole('radio', { name: 'XY' }));
    await waitFor(() =>
      expect(api.getSection.mock.calls.some((call) => call[1] === 'XY')).toBe(true),
    );
    expect(screen.getByRole('img', { name: /Section XY/ })).toBeInTheDocument();
  });

  it('sends an explicit offset after the mid-plane toggle is off', async () => {
    render(<Harness />);
    await screen.findByRole('img', { name: /Section XZ/ });
    await userEvent.click(screen.getByRole('switch', { name: 'Mid-plane' }));
    const field = screen.getByLabelText('Offset (mm)');
    await userEvent.clear(field);
    await userEvent.type(field, '4');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() =>
      expect(api.getSection.mock.calls.some((call) => call[1] === 'XZ' && call[2] === 4)).toBe(
        true,
      ),
    );
  });

  it('changes offset with the slider and mirrors the drawing', async () => {
    render(<Harness />);
    const sheet = await screen.findByRole('img', { name: /Section XZ/ });
    await userEvent.click(screen.getByRole('switch', { name: 'Flip section view' }));
    expect(sheet.querySelector('g')).toHaveAttribute('transform', expect.stringContaining('scale(-1 1)'));
    fireEvent.change(screen.getByRole('slider', { name: 'Offset slider (mm)' }), { target: { value: '4' } });
    await waitFor(() => expect(api.getSection.mock.calls.some((call) => call[2] === 4)).toBe(true));
  });

  it('refuses an out-of-range offset without sending it', async () => {
    render(<Harness />);
    await screen.findByRole('img', { name: /Section XZ/ });
    await userEvent.click(screen.getByRole('switch', { name: 'Mid-plane' }));
    const field = screen.getByLabelText('Offset (mm)');
    await userEvent.clear(field);
    await userEvent.type(field, '20000');
    expect(
      screen.getByText('Enter a finite offset between -10,000 and 10,000 mm to cut the design.'),
    ).toBeInTheDocument();
    expect(api.getSection.mock.calls.some((call) => call[2] === 20000)).toBe(false);
  });

  it('reuses the cached section for the same design, plane and offset', async () => {
    const first = render(<Harness />);
    await screen.findByRole('img', { name: /Section XZ/ });
    first.unmount();
    render(<Harness />);
    await screen.findByRole('img', { name: /Section XZ/ });
    expect(api.getSection).toHaveBeenCalledTimes(1);
  });

  it('shows the backend error verbatim and retries', async () => {
    api.getSection.mockRejectedValueOnce(new Error('the section kernel failed'));
    render(<Harness />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('the section kernel failed');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('img', { name: /Section XZ/ })).toBeInTheDocument();
  });

  it('says there were no loops instead of drawing an empty sheet', async () => {
    api.getSection.mockResolvedValue({
      ...makeSection(),
      loops: [],
      area_mm2: 0,
      outer_loop_count: 0,
      inner_loop_count: 0,
      point_count: 0,
    });
    render(<Harness />);
    expect(await screen.findByText('No closed loops')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /Section XZ/ })).toBeNull();
  });

  it('marks a truncated section and shows the polyline area when the kernel did not measure it', async () => {
    api.getSection.mockResolvedValue({
      ...makeSection(),
      truncated: true,
      area_exact: false,
    });
    render(<Harness />);
    await screen.findByRole('img', { name: /Section XZ/ });
    expect(screen.getByText('Truncated')).toBeInTheDocument();
    expect(screen.getAllByText('Polyline area').length).toBeGreaterThan(0);
  });
});
