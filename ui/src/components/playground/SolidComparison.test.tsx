import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { getSolidComparison } from '../../api/design';
import { SolidComparison } from './SolidComparison';

vi.mock('../../api/design', () => ({ getSolidComparison: vi.fn() }));
describe('solid comparison', () => {
  it('reports the kernel volumes and exports the result to its parent', async () => {
    const result = { baseline_id: 'a', design_id: 'b', baseline_volume_mm3: 100, current_volume_mm3: 110, common_volume_mm3: 90, removed_volume_mm3: 10, added_volume_mm3: 20, measured_by: 'OpenCascade' as const, coordinates: 'stored' as const };
    vi.mocked(getSolidComparison).mockResolvedValue(result);
    const onResult = vi.fn();
    render(<SolidComparison designId="b" baselineId="a" onResult={onResult} />);
    await userEvent.click(screen.getByRole('button', { name: 'Compare solid volumes' }));
    expect(await screen.findByText('90 mm³')).toBeInTheDocument();
    expect(screen.getByText('10 mm³')).toBeInTheDocument();
    expect(screen.getByText('20 mm³')).toBeInTheDocument();
    expect(onResult).toHaveBeenLastCalledWith(result);
  });
  it('shows refusal instead of inventing a result', async () => {
    vi.mocked(getSolidComparison).mockRejectedValue(new Error('Only single solids are supported.'));
    render(<SolidComparison designId="b" baselineId="a" onResult={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Compare solid volumes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Only single solids are supported.');
    expect(screen.queryByText('Shared volume')).not.toBeInTheDocument();
  });
});
