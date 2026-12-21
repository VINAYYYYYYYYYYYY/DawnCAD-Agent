import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { CalcResult } from '../../api/types';
import { CalcCard } from './CalcCard';

const PASS_RESULT: CalcResult = {
  kind: 'iso_fit',
  title: 'ISO 286 hole/shaft fit',
  standard: 'ISO 286-2 · clearance = hole min − shaft max',
  status: 'pass',
  summary: 'H7/g6 at Ø25 mm gives a clearance fit.',
  inputs: [
    { label: 'Nominal diameter', value: '25 mm' },
    { label: 'Hole class', value: 'H7' },
    { label: 'Shaft class', value: 'g6' },
  ],
  outputs: [
    { label: 'Minimum clearance', value: '0.007', unit: 'mm' },
    { label: 'Maximum clearance', value: '0.041', unit: 'mm' },
  ],
  assumptions: ['Ambient temperature 20 °C', 'Rigid mating parts'],
  warnings: [],
};

const FAIL_RESULT: CalcResult = {
  kind: 'beam_bending',
  title: 'Cantilever beam bending stress',
  standard: 'σ = M·c / I',
  status: 'fail',
  summary: 'Bending stress exceeds the 6061-T6 yield limit.',
  inputs: [
    { label: 'Load', value: '200 N' },
    { label: 'Length', value: '60 mm' },
  ],
  outputs: [{ label: 'Bending stress', value: '312.5', unit: 'MPa' }],
  assumptions: ['Linear elastic beam theory'],
  warnings: ['Utilization is 104% of yield', 'Reduce load or increase section depth'],
};

describe('CalcCard', () => {
  it('renders the pass state with inputs, standard, summary and tabular outputs', () => {
    const { container } = render(<CalcCard result={PASS_RESULT} />);

    expect(screen.getByText('DETERMINISTIC CALC')).toBeInTheDocument();
    expect(screen.getByText('ISO 286 hole/shaft fit')).toBeInTheDocument();
    expect(screen.getByText('PASS')).toBeInTheDocument();
    expect(screen.getByText(PASS_RESULT.standard)).toBeInTheDocument();
    expect(screen.getByText(PASS_RESULT.summary)).toBeInTheDocument();

    const card = container.querySelector('.calc-card');
    expect(card).toHaveAttribute('data-status', 'pass');

    const inputs = screen.getByLabelText('Inputs');
    expect(within(inputs).getByText('Nominal diameter:')).toBeInTheDocument();
    expect(within(inputs).getByText('25 mm')).toBeInTheDocument();
    expect(within(inputs).getByText('Hole class:')).toBeInTheDocument();
    expect(within(inputs).getByText('H7')).toBeInTheDocument();

    const outputs = screen.getByLabelText('Outputs');
    expect(outputs.tagName).toBe('DL');
    expect(within(outputs).getByText('Minimum clearance').tagName).toBe('DT');
    expect(within(outputs).getByText('0.007').tagName).toBe('STRONG');
    expect(within(outputs).getByText('0.041').tagName).toBe('STRONG');
    expect(within(outputs).getAllByText('mm')).toHaveLength(2);
  });

  it('renders the fail state and its warnings', () => {
    const { container } = render(<CalcCard result={FAIL_RESULT} />);

    expect(screen.getByText('FAIL')).toBeInTheDocument();
    expect(container.querySelector('.calc-card')).toHaveAttribute('data-status', 'fail');

    const warnings = screen.getByRole('note', { name: 'Warnings' });
    expect(within(warnings).getByText('Utilization is 104% of yield')).toBeInTheDocument();
    expect(
      within(warnings).getByText('Reduce load or increase section depth'),
    ).toBeInTheDocument();
  });

  it('renders assumptions in a collapsible footer', () => {
    const { container } = render(<CalcCard result={PASS_RESULT} />);

    const details = container.querySelector('details.calc-card__assumptions');
    expect(details).toBeInTheDocument();
    expect(screen.getByText('Assumptions (2)').tagName).toBe('SUMMARY');
    expect(screen.getByText('Ambient temperature 20 °C')).toBeInTheDocument();
    expect(screen.getByText('Rigid mating parts')).toBeInTheDocument();
  });

  it('omits warnings and assumptions sections when they are empty', () => {
    const { container } = render(
      <CalcCard result={{ ...PASS_RESULT, assumptions: [], warnings: [] }} />,
    );

    expect(container.querySelector('.calc-card__warnings')).toBeNull();
    expect(container.querySelector('.calc-card__assumptions')).toBeNull();
  });
});
