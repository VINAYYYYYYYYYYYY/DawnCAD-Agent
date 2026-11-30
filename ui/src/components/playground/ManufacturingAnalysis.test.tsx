import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { getManufacturingScreen } from '../../api/design';
import { ManufacturingAnalysis } from './ManufacturingAnalysis';

vi.mock('../../api/design', () => ({ getManufacturingScreen: vi.fn() }));
describe('manufacturing screening', () => {
  it('uses kernel geometry and user limits, and clears stale results when inputs change', async () => {
    vi.mocked(getManufacturingScreen).mockResolvedValue({ design_id: 'a', measured_by: 'OpenCascade', size_mm: [100, 20, 10], solid_count: 1, diameter_threshold_mm: 8, cylindrical_faces: 2, faces_below_threshold: 1, smallest_cylinder_diameter_mm: 6 });
    const onReview = vi.fn();
    render(<ManufacturingAnalysis designId="a" onReview={onReview} />);
    fireEvent.change(screen.getByLabelText(/Flag cylindrical faces/), { target: { value: '8' } });
    fireEvent.change(screen.getByLabelText('Max X (mm)'), { target: { value: '90' } });
    await userEvent.click(screen.getByRole('button', { name: 'Screen model' }));
    expect(await screen.findByText('100 mm · exceeds limit')).toBeInTheDocument();
    expect(screen.getByText('1 face')).toBeInTheDocument();
    expect(onReview).toHaveBeenLastCalledWith(expect.objectContaining({ maximum_size_mm: [90, null, null] }));
    fireEvent.change(screen.getByLabelText('Max X (mm)'), { target: { value: '120' } });
    expect(onReview).toHaveBeenLastCalledWith(null);
    expect(screen.queryByText('100 mm · exceeds limit')).not.toBeInTheDocument();
  });
  it('refuses non-finite or negative limits', () => {
    render(<ManufacturingAnalysis designId="a" onReview={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Max Z (mm)'), { target: { value: '-2' } });
    expect(screen.getByRole('button', { name: 'Screen model' })).toBeDisabled();
  });
});
