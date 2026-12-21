import { Calculator } from 'lucide-react';

import type { CalcResult, CalcStatus } from '../../api/types';

const STATUS_LABELS: Record<CalcStatus, string> = {
  pass: 'PASS',
  caution: 'CAUTION',
  fail: 'FAIL',
  info: 'INFO',
};

export interface CalcCardProps {
  result: CalcResult;
}

/** One deterministic engineering calculation returned by the backend. */
export function CalcCard({ result }: CalcCardProps) {
  return (
    <section
      className="calc-card"
      data-status={result.status}
      aria-label={`Calculation: ${result.title}`}
    >
      <header className="calc-card__head">
        <div className="calc-card__heading">
          <span className="calc-card__eyebrow">
            <Calculator size={12} strokeWidth={1.6} aria-hidden="true" />
            <span>DETERMINISTIC CALC</span>
          </span>
          <h3 className="calc-card__title">{result.title}</h3>
        </div>
        <span className="calc-card__status" data-status={result.status}>
          {STATUS_LABELS[result.status]}
        </span>
      </header>

      <div className="calc-card__meta">
        <span className="calc-card__standard">{result.standard}</span>
        {result.summary.trim().length > 0 ? (
          <p className="calc-card__summary">{result.summary}</p>
        ) : null}
      </div>

      {result.inputs.length > 0 ? (
        <ul className="calc-card__inputs" aria-label="Inputs">
          {result.inputs.map((input, index) => (
            <li className="calc-card__chip" key={`${input.label}-${index}`}>
              <span className="calc-card__chip-label">{`${input.label}:`}</span>
              <span className="calc-card__chip-value">{input.value}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {result.outputs.length > 0 ? (
        <dl className="calc-card__outputs" aria-label="Outputs">
          {result.outputs.map((output, index) => (
            <div className="calc-card__output" key={`${output.label}-${index}`}>
              <dt className="calc-card__output-label">{output.label}</dt>
              <dd className="calc-card__output-value-row">
                <strong className="calc-card__output-value">{output.value}</strong>
                {output.unit ? <span className="calc-card__output-unit">{output.unit}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {result.warnings.length > 0 ? (
        <div className="calc-card__warnings" role="note" aria-label="Warnings">
          <ul>
            {result.warnings.map((warning, index) => (
              <li key={`${warning}-${index}`}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {result.assumptions.length > 0 ? (
        <details className="calc-card__assumptions">
          <summary>{`Assumptions (${result.assumptions.length})`}</summary>
          <ul>
            {result.assumptions.map((assumption, index) => (
              <li key={`${assumption}-${index}`}>{assumption}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
