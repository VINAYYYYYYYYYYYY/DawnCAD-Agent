import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { makeDesign } from './result-fixtures';
import { DataTab } from './DataTab';

describe('the Data tab', () => {
  it('shows analytic fit warnings with both part names', () => {
    render(<DataTab design={makeDesign({ fit: [{ kind: 'overlap', parts: ['base', 'shaft'], message: 'Boxes overlap' }] })} />);
    expect(screen.getByText(/Overlap: base \/ shaft/)).toBeInTheDocument();
    expect(screen.getByText(/bounding boxes and inferred holes/)).toBeInTheDocument();
  });

  it('renders only the measured and declared backend facts', () => {
    render(<DataTab design={makeDesign()} />);
    expect(screen.getByText('Verified')).toBeInTheDocument();
    expect(screen.getByText(/84120\.00 mm³/)).toBeInTheDocument();
    expect(screen.getByText(/18450\.00 mm²/)).toBeInTheDocument();
    expect(screen.getByText(/227\.10 g/)).toBeInTheDocument();
    expect(screen.getAllByText('60.00 mm').length).toBeGreaterThan(0);
    expect(screen.getByText('Declared — not analysed')).toBeInTheDocument();
    expect(screen.queryByText(/measured by measured by/i)).toBeNull();
    expect(screen.getAllByText('FreeCAD 1.1.4').length).toBeGreaterThan(0);
    expect(
      screen.getByText(
        'The backend reports declared limits only. GD&T and tolerance stacks are not analysed.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/FEA/i)).toBeNull();
    expect(screen.queryByText(/assembly constraint/i)).toBeNull();
  });

  it('counts failed and not-reported checks separately and never calls not_reported a failure', () => {
    const design = makeDesign({
      verified: false,
      checks: [
        {
          id: 'a',
          label: 'Volume',
          expected: [1, 2],
          measured: 3,
          tolerance: 0.1,
          unit: 'mm3',
          passed: false,
          status: 'failed',
        },
        {
          id: 'b',
          label: 'Mass',
          expected: 10,
          measured: null,
          tolerance: 0.1,
          unit: 'g',
          passed: false,
          status: 'not_reported',
        },
        {
          id: 'c',
          label: 'Valid',
          expected: true,
          measured: true,
          tolerance: 0,
          unit: '',
          passed: true,
          status: 'passed',
        },
      ],
    });
    render(<DataTab design={design} />);
    expect(screen.queryByText('Verified')).toBeNull();
    expect(screen.getByText('Not verified')).toBeInTheDocument();
    expect(screen.getByText('1 failed · 1 not reported of 3')).toBeInTheDocument();
    const checksTable = screen.getByRole('table', { name: /Declared checks/ });
    const failedRow = within(checksTable).getByText('Volume').closest('tr');
    expect(failedRow).toHaveClass('result-data__check--failed');
    const unreportedRow = within(checksTable).getByText('Mass').closest('tr');
    expect(unreportedRow).toHaveClass('result-data__check--unreported');
    expect(screen.getByText('Not reported')).toBeInTheDocument();
  });

  it('prints an em dash for every missing measurement, never zero', () => {
    const design = makeDesign({
      measured: {
        volume_mm3: null,
        surface_area_mm2: null,
        centroid_mm: null,
        bounds: null,
        size_mm: null,
        valid: null,
        solid_count: null,
        mass_g: null,
      },
    });
    render(<DataTab design={design} />);
    const massRow = screen.getByRole('rowheader', { name: 'Mass' }).closest('tr');
    expect(massRow?.textContent).toContain('—');
    expect(massRow?.textContent).not.toContain('0.00');
    expect(screen.queryByText(/0\.00 mm/)).toBeNull();
  });

  it('lists warnings verbatim and says none were reported otherwise', () => {
    const warned = makeDesign({ warnings: ['the envelope check was not reported'] });
    const { rerender } = render(<DataTab design={warned} />);
    expect(screen.getByText('the envelope check was not reported')).toBeInTheDocument();
    rerender(<DataTab design={makeDesign()} />);
    expect(screen.getByText('No warnings reported.')).toBeInTheDocument();
  });

  it('omits the component/fused footer when the count is zero', () => {
    const { rerender } = render(<DataTab design={makeDesign({ component_count: 0 })} />);
    expect(screen.queryByText(/components · fused/)).toBeNull();
    rerender(<DataTab design={makeDesign()} />);
    expect(screen.getByText(/1 components · fused no/)).toBeInTheDocument();
  });

  it('keeps declared tolerances exactly as the backend reported them', () => {
    render(<DataTab design={makeDesign()} />);
    expect(screen.getByText('Al 6061-T6')).toBeInTheDocument();
    expect(screen.getByText('H11 clearance')).toBeInTheDocument();
    expect(screen.getByText('±0.10 mm')).toBeInTheDocument();
  });
});
