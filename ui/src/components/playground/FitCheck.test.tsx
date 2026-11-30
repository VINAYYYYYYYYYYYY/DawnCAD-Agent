import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { getSolidComparison } from '../../api/design';
import { FitCheck } from './FitCheck';

vi.mock('../../api/design', () => ({ getSolidComparison: vi.fn() }));
const base = { baseline_id: 'a', design_id: 'b', baseline_volume_mm3: 100, current_volume_mm3: 100, common_volume_mm3: 0, removed_volume_mm3: 100, added_volume_mm3: 100, measured_by: 'OpenCascade' as const, coordinates: 'stored' as const };
describe('static fit check', () => {
  it('compares a measured separation with the user threshold', async () => {
    vi.mocked(getSolidComparison).mockResolvedValue({ ...base, minimum_distance_mm: 3 });
    render(<FitCheck designId="b" otherId="a" />);
    fireEvent.change(screen.getByLabelText(/Required minimum clearance/), { target: { value: '4' } });
    await userEvent.click(screen.getByRole('button', { name: 'Check static fit' }));
    expect(await screen.findByText('Minimum distance: 3 mm.')).toBeInTheDocument();
    expect(screen.getByText('Below the entered minimum distance.')).toBeInTheDocument();
  });
  it('reports overlap instead of claiming a clearance', async () => {
    vi.mocked(getSolidComparison).mockResolvedValue({ ...base, common_volume_mm3: 12, minimum_distance_mm: null });
    render(<FitCheck designId="b" otherId="a" />);
    await userEvent.click(screen.getByRole('button', { name: 'Check static fit' }));
    expect(await screen.findByText(/Material overlap: 12 mm³/)).toBeInTheDocument();
    expect(screen.queryByText(/Minimum distance:/)).not.toBeInTheDocument();
  });
});
