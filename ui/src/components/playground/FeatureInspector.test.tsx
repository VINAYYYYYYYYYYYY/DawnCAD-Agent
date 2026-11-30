import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { getFeatureMeasurement } from '../../api/design';
import { FeatureInspector } from './FeatureInspector';

vi.mock('../../api/design', () => ({ getFeatureMeasurement: vi.fn() }));
describe('feature inspector', () => {
  it('reports kernel-measured face and edge properties and distance from the mesh click', async () => {
    vi.mocked(getFeatureMeasurement).mockResolvedValue({ design_id: 'a', point_mm: [0, 0, 0], measured_by: 'OpenCascade', face: { index: 1, kind: 'plane', distance_mm: 0.01, area_mm2: 100, radius_mm: null }, edge: { index: 2, kind: 'circle', distance_mm: 2, length_mm: 31.4, radius_mm: 5 } });
    const onResult = vi.fn();
    render(<FeatureInspector designId="a" point={[0, 0, 0]} onPoint={vi.fn()} onResult={onResult} />);
    expect(await screen.findByText('100 mm²')).toBeInTheDocument();
    expect(screen.getByText('31.4 mm')).toBeInTheDocument();
    expect(screen.getByText('5 mm')).toBeInTheDocument();
    expect(screen.getByText('2 mm')).toBeInTheDocument();
    expect(onResult).toHaveBeenLastCalledWith(expect.objectContaining({ measured_by: 'OpenCascade' }));
  });
  it('accepts finite typed coordinates without requiring a mouse pick', async () => {
    const onPoint = vi.fn();
    render(<FeatureInspector designId="a" point={null} onPoint={onPoint} onResult={vi.fn()} />);
    await userEvent.click(screen.getByText('Enter coordinates'));
    for (const [axis, value] of [['X', '2'], ['Y', '-3'], ['Z', '0']]) fireEvent.change(screen.getByLabelText(`Point ${axis} (mm)`), { target: { value } });
    await userEvent.click(screen.getByRole('button', { name: 'Find nearest features' }));
    expect(onPoint).toHaveBeenCalledWith([2, -3, 0]);
    fireEvent.change(screen.getByLabelText('Point X (mm)'), { target: { value: 'Infinity' } });
    expect(screen.getByRole('button', { name: 'Find nearest features' })).toBeDisabled();
  });
});
