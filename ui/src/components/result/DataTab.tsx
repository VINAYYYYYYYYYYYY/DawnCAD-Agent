import { BadgeCheck, CircleHelp, Copy, TriangleAlert } from 'lucide-react';

import type { DesignResult } from '../../api/types';
import {
  EM_DASH,
  boundsSize,
  failedCheckCount,
  formatCheckValue,
  formatCount,
  formatDimension,
  measuredByValue,
  formatNumber,
  notReportedCheckCount,
  orDash,
} from '../../lib/format';
import { shortId } from '../../lib/ids';
import { AnimatedNumber } from '../shared/AnimatedNumber';
import { Badge } from '../shared/Badge';
import { CopyButton } from '../shared/CopyButton';

export interface DataTabProps {
  design: DesignResult;
}

function FactRow({ label, value, title }: { label: string; value: string; title?: string | undefined }) {
  return (
    <div className="fact-row">
      <dt>{label}</dt>
      <dd className="mono" title={title}>
        {value}
      </dd>
    </div>
  );
}

function statusLabel(status: DesignResult['checks'][number]['status']): string {
  if (status === 'passed') return 'Passed';
  if (status === 'failed') return 'Failed';
  return 'Not reported';
}

/** The Data tab: only measured and declared backend values (SPEC §5.5.4). */
export function DataTab({ design }: DataTabProps) {
  const measured = design.measured;
  const envelope = boundsSize(measured.bounds);
  const size = measured.size_mm;
  const centroid = measured.centroid_mm;
  const checks = design.checks;
  const failed = failedCheckCount(checks);
  const notReported = notReportedCheckCount(checks);
  const verified = design.verified === true;

  return (
    <div className="result-scroll result-data">
      <section className="result-data__section result-data__section--hero" aria-labelledby="result-verified-heading">
        <div className="result-data__verification">
          <span
            className="result-data__status-dot"
            data-verified={verified ? 'true' : 'false'}
            aria-hidden="true"
          />
          {verified ? (
            <Badge tone="success" icon={BadgeCheck}>
              Verified
            </Badge>
          ) : (
            <Badge tone="neutral" icon={CircleHelp}>
              Not verified
            </Badge>
          )}
          <div className="result-data__verification-copy">
            <div className="panel-section-title visually-hidden" id="result-verified-heading">
              Verification
            </div>
            <p className="result-data__verification-text">
              {verified
                ? 'Every reported check passed.'
                : checks.length === 0
                  ? 'No checks reported.'
                  : `${formatCount(failed)} failed · ${formatCount(notReported)} not reported of ${formatCount(checks.length)}`}
            </p>
          </div>
        </div>

        <div className="result-data__kpis" aria-label="Headline measurements">
          <div className="result-data__kpi">
            <span className="result-data__kpi-label">Volume</span>
            <span className="result-data__kpi-value mono">
              {measured.volume_mm3 === null ? (
                EM_DASH
              ) : (
                <AnimatedNumber
                  value={measured.volume_mm3}
                  format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }}
                />
              )}
            </span>
            {measured.volume_mm3 !== null ? (
              <span className="result-data__kpi-unit mono">mm³</span>
            ) : null}
          </div>
          <div className="result-data__kpi">
            <span className="result-data__kpi-label">Surface area</span>
            <span className="result-data__kpi-value mono">
              {measured.surface_area_mm2 === null ? (
                EM_DASH
              ) : (
                <AnimatedNumber
                  value={measured.surface_area_mm2}
                  format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }}
                />
              )}
            </span>
            {measured.surface_area_mm2 !== null ? (
              <span className="result-data__kpi-unit mono">mm²</span>
            ) : null}
          </div>
          <div className="result-data__kpi">
            <span className="result-data__kpi-label">Envelope</span>
            <span className="result-data__kpi-value mono">
              {envelope
                ? `${formatNumber(envelope[0], 0)} × ${formatNumber(envelope[1], 0)} × ${formatNumber(envelope[2], 0)}`
                : EM_DASH}
            </span>
            {envelope ? <span className="result-data__kpi-unit mono">mm</span> : null}
          </div>
        </div>
      </section>

      <section className="result-data__section" aria-labelledby="result-measured-heading">
        <div className="panel-section-title" id="result-measured-heading">
          Measured
        </div>
        <table className="data-table result-data__table">
          <caption className="visually-hidden">Measured properties reported by the backend</caption>
          <thead>
            <tr>
              <th scope="col">Property</th>
              <th scope="col">Value</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Volume</th>
              <td className="mono">
                {measured.volume_mm3 === null ? (
                  EM_DASH
                ) : (
                  <AnimatedNumber
                    value={measured.volume_mm3}
                    format={{ useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2 }}
                    suffix=" mm³"
                  />
                )}
              </td>
            </tr>
            <tr>
              <th scope="row">Surface area</th>
              <td className="mono">
                {measured.surface_area_mm2 === null ? (
                  EM_DASH
                ) : (
                  <AnimatedNumber
                    value={measured.surface_area_mm2}
                    format={{ useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2 }}
                    suffix=" mm²"
                  />
                )}
              </td>
            </tr>
            <tr>
              <th scope="row">Mass</th>
              <td className="mono">
                {measured.mass_g === null ? (
                  EM_DASH
                ) : (
                  <AnimatedNumber
                    value={measured.mass_g}
                    format={{ useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2 }}
                    suffix=" g"
                  />
                )}
              </td>
            </tr>
            <tr>
              <th scope="row">Envelope X</th>
              <td className="mono">{formatDimension(envelope?.[0])}</td>
            </tr>
            <tr>
              <th scope="row">Envelope Y</th>
              <td className="mono">{formatDimension(envelope?.[1])}</td>
            </tr>
            <tr>
              <th scope="row">Envelope Z</th>
              <td className="mono">{formatDimension(envelope?.[2])}</td>
            </tr>
            <tr>
              <th scope="row">Size X</th>
              <td className="mono">{formatDimension(size?.[0])}</td>
            </tr>
            <tr>
              <th scope="row">Size Y</th>
              <td className="mono">{formatDimension(size?.[1])}</td>
            </tr>
            <tr>
              <th scope="row">Size Z</th>
              <td className="mono">{formatDimension(size?.[2])}</td>
            </tr>
            <tr>
              <th scope="row">Centroid X</th>
              <td className="mono">{formatDimension(centroid?.[0])}</td>
            </tr>
            <tr>
              <th scope="row">Centroid Y</th>
              <td className="mono">{formatDimension(centroid?.[1])}</td>
            </tr>
            <tr>
              <th scope="row">Centroid Z</th>
              <td className="mono">{formatDimension(centroid?.[2])}</td>
            </tr>
            <tr>
              <th scope="row">Solids</th>
              <td className="mono">{formatCount(measured.solid_count)}</td>
            </tr>
            <tr>
              <th scope="row">Valid</th>
              <td className="mono">
                {measured.valid === null ? EM_DASH : measured.valid ? 'yes' : 'no'}
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className="result-data__section" aria-labelledby="result-identity-heading">
        <div className="panel-section-title" id="result-identity-heading">
          Identity
        </div>
        <dl className="fact-list">
          <FactRow label="Label" value={orDash(design.label)} />
          <div className="fact-row">
            <dt>Design ID</dt>
            <dd className="result-data__id">
              <span className="mono">{design.design_id}</span>
              <CopyButton
                value={design.design_id}
                label="design ID"
                toastMessage="Copied design ID"
              />
            </dd>
          </div>
          <FactRow label="CAD provider" value={orDash(design.provider)} />
          <FactRow label="Provider version" value={orDash(design.provider_version)} />
          <FactRow
            label="Measured by"
            value={measuredByValue(design.measured_by, design.provider_version)}
          />
          <FactRow
            label="Result"
            value={design.cached ? 'Cached result from the backend' : 'Not cached'}
          />
          {design.journal_head ? (
            <div className="fact-row">
              <dt>Journal head</dt>
              <dd className="result-data__id">
                <span className="mono" title={design.journal_head}>
                  {shortId(design.journal_head)}
                </span>
                <CopyButton
                  value={design.journal_head}
                  label="journal head"
                  toastMessage="Copied journal head"
                />
              </dd>
            </div>
          ) : null}
        </dl>
      </section>

      <section className="result-data__section" aria-labelledby="result-checks-heading">
        <div className="panel-section-title" id="result-checks-heading">
          Checks
        </div>
        {checks.length === 0 ? (
          <p className="result-data__muted">No checks reported.</p>
        ) : (
          <table className="data-table result-data__table result-data__checks">
            <caption className="visually-hidden">Declared checks and the backend's measured values</caption>
            <thead>
              <tr>
                <th scope="col">Check</th>
                <th scope="col">Expected</th>
                <th scope="col">Measured</th>
                <th scope="col">Tolerance</th>
                <th scope="col">Unit</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {(['passed', 'failed', 'not_reported'] as const).map((status) => (
                <tr key={status}><th colSpan={6} scope="rowgroup">{status === 'passed' ? 'Pass' : status === 'failed' ? 'Fail' : 'Not run'}</th></tr>
              )).flatMap((heading, index) => [heading, ...checks.filter((check) => check.status === (['passed', 'failed', 'not_reported'] as const)[index]).map((check) => (
                <tr
                  key={check.id}
                  className={
                    check.status === 'failed'
                      ? 'result-data__check result-data__check--failed'
                      : check.status === 'not_reported'
                        ? 'result-data__check result-data__check--unreported'
                        : 'result-data__check'
                  }
                >
                  <th scope="row">{check.label}<div>Engine check · {design.measured_by}</div></th>
                  <td className="mono">{formatCheckValue(check.expected, null)}</td>
                  <td className="mono">{formatCheckValue(check.measured, null)}</td>
                  <td className="mono">{formatNumber(check.tolerance)}</td>
                  <td className="mono">{orDash(check.unit)}</td>
                  <td>
                    <Badge
                      tone={
                        check.status === 'passed'
                          ? 'success'
                          : check.status === 'failed'
                            ? 'danger'
                            : 'neutral'
                      }
                    >
                      {statusLabel(check.status)}
                    </Badge>
                  </td>
                </tr>
              ))])}
            </tbody>
          </table>
        )}
        <h4>Warning</h4>
        <p className="result-data__muted">Analytic fit checks use bounding boxes and inferred holes, not exact solids; results are advisory.</p>
        {(design.fit ?? []).length === 0 ? <p className="result-data__muted">No fit warnings reported.</p> : (
          <ul>{design.fit?.map((fit, index) => <li key={index}><strong>{fit.kind === 'overlap' ? 'Overlap' : 'Tight fit'}: {fit.parts.join(' / ')}</strong> · Analytic fit check · {fit.message}</li>)}</ul>
        )}
      </section>

      <section className="result-data__section" aria-labelledby="result-declared-heading">
        <div className="result-data__declared-head">
          <div className="panel-section-title" id="result-declared-heading">
            Declared
          </div>
          <Badge tone="warning">Declared — not analysed</Badge>
        </div>
        <dl className="fact-list">
          <FactRow label="Material" value={orDash(design.material)} />
          <div className="fact-row">
            <dt>Tolerances</dt>
            <dd className="result-data__tolerances">
              {design.tolerances.length === 0 ? (
                <span className="mono">{EM_DASH}</span>
              ) : (
                <ul>
                  {design.tolerances.map((tolerance, index) => (
                    <li className="mono" key={`${tolerance}-${index}`}>
                      {tolerance}
                    </li>
                  ))}
                </ul>
              )}
            </dd>
          </div>
        </dl>
        <p className="result-data__declared-note">
          The backend reports declared limits only. GD&amp;T and tolerance stacks are not analysed.
        </p>
      </section>

      <section className="result-data__section" aria-labelledby="result-warnings-heading">
        <div className="panel-section-title" id="result-warnings-heading">
          Warnings
        </div>
        {design.warnings.length === 0 ? (
          <p className="result-data__muted">No warnings reported.</p>
        ) : (
          <ul className="result-data__warnings">
            {design.warnings.map((warning, index) => (
              <li key={`${warning}-${index}`}>
                <TriangleAlert size={13} strokeWidth={1.5} aria-hidden="true" />
                <span>{warning}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {design.component_count > 0 ? (
        <div className="result-data__footer mono-small">
          <span className="result-data__copy-id" title={design.design_id}>
            <Copy size={12} strokeWidth={1.5} aria-hidden="true" />
            {shortId(design.design_id)}
          </span>
          <span>
            {formatCount(design.component_count)} components · fused {design.fused ? 'yes' : 'no'}
          </span>
        </div>
      ) : null}
    </div>
  );
}
