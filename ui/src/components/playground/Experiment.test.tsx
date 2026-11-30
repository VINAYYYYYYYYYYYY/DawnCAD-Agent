import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDesignPreview } from '../../api/design';
import { makeDesign, DESIGN_ID_TWO } from '../result/result-fixtures';
import { Experiment } from './Experiment';

vi.mock('../../api/design', () => ({ buildDesignPreview: vi.fn() }));
const source = makeDesign({ script: { components: [{ name: 'Base', steps: [{ op: 'sketch', width: 60 }, { op: 'extrude', length: 5 }] }] } });

describe('parameter experiment', () => {
  beforeEach(() => vi.resetAllMocks());
  it('builds a separate copy, shows its changed properties and keeps the source script untouched', async () => {
    const preview = makeDesign({ design_id: DESIGN_ID_TWO, measured: { ...source.measured, volume_mm3: 90000 } });
    vi.mocked(buildDesignPreview).mockResolvedValue(preview);
    const onPreview = vi.fn();
    render(<Experiment design={source} onPreview={onPreview} />);
    fireEvent.change(screen.getByLabelText(/Trial value/), { target: { value: '70' } });
    await userEvent.click(screen.getByRole('button', { name: 'Build preview' }));
    expect(buildDesignPreview).toHaveBeenCalledWith({ components: [{ name: 'Base', steps: [{ op: 'sketch', width: 70 }, { op: 'extrude', length: 5 }] }] }, source.provider);
    expect(source.script).toEqual({ components: [{ name: 'Base', steps: [{ op: 'sketch', width: 60 }, { op: 'extrude', length: 5 }] }] });
    expect(await screen.findByText('90000')).toBeInTheDocument();
    expect(onPreview).toHaveBeenLastCalledWith(preview);
    fireEvent.change(screen.getByLabelText(/Trial value/), { target: { value: '-1' } });
    expect(onPreview).toHaveBeenLastCalledWith(null);
    expect(screen.getByRole('button', { name: 'Build preview' })).toBeDisabled();
  });
  it('does not show a late preview after leaving the experiment', async () => {
    let resolve!: (value: ReturnType<typeof makeDesign>) => void;
    vi.mocked(buildDesignPreview).mockReturnValue(new Promise((done) => { resolve = done; }));
    const onPreview = vi.fn();
    const { unmount } = render(<Experiment design={source} onPreview={onPreview} />);
    await userEvent.click(screen.getByRole('button', { name: 'Build preview' }));
    unmount();
    resolve(makeDesign({ design_id: DESIGN_ID_TWO }));
    await waitFor(() => expect(onPreview).toHaveBeenLastCalledWith(null));
  });
});
