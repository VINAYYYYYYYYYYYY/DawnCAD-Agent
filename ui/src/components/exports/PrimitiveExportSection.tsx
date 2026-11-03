import { useEffect, useState } from 'react';

import { formatApiError } from '../../api/errors';
import type { HandoffRequest, IntegrationRecord, PrimitiveRequest } from '../../api/types';
import { formatBytes, formatNumber } from '../../lib/format';
import type { ExportFormat } from '../../lib/ids';
import { Button } from '../shared/Button';
import { Select } from '../shared/Select';
import type { SelectOption } from '../shared/Select';
import { DigestCopyButton } from './DigestCopyButton';
import type { ExportReceipt, PrimitiveKind } from './export-types';
import { isExportReceipt } from './export-types';

export interface PrimitiveExportSectionProps {
  kind: PrimitiveKind;
  parameters: Record<string, number>;
  /** A human summary from the playground, e.g. `Box · 10 × 10 × 10`. */
  summary?: string | undefined;
  integrations: readonly IntegrationRecord[];
  integrationsLoading: boolean;
  integrationsError: string | null;
  onRetryIntegrations?: (() => void) | undefined;
  onExport(
    request: PrimitiveRequest,
    format: ExportFormat,
  ): void | ExportReceipt | Promise<void | ExportReceipt>;
  onHandoff?:
    | ((request: HandoffRequest) => void | ExportReceipt | Promise<void | ExportReceipt>)
    | undefined;
  exporting: boolean;
  error: string | null;
  receipt: ExportReceipt | null;
}

function statusLabel(status: string): string {
  switch (status) {
    case 'available_via_neutral_file':
      return 'neutral file';
    case 'native_api_unavailable':
      return 'neutral file only';
    case 'not_configured':
      return 'not configured';
    default:
      return status;
  }
}

function primitiveRequest(kind: PrimitiveKind, parameters: Record<string, number>): PrimitiveRequest {
  return { kind, parameters };
}

/** The primitive export / hand-off block inside the export dialog (SPEC §5.8). */
export function PrimitiveExportSection({
  kind,
  parameters,
  summary,
  integrations,
  integrationsLoading,
  integrationsError,
  onRetryIntegrations,
  onExport,
  onHandoff,
  exporting,
  error,
  receipt,
}: PrimitiveExportSectionProps) {
  const [targetId, setTargetId] = useState<string>('direct');
  const [format, setFormat] = useState<ExportFormat>('step');
  const [localBusy, setLocalBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localReceipt, setLocalReceipt] = useState<ExportReceipt | null>(null);

  const target = integrations.find((entry) => entry.id === targetId) ?? null;
  const direct = targetId === 'direct';
  const missingTarget = !direct && target === null;
  const allowedFormats = direct
    ? (['step', 'stl'] as const).filter(() => true)
    : (['step', 'stl'] as const).filter((entry) => target?.capabilities.includes(entry) ?? false);

  useEffect(() => {
    if (!allowedFormats.includes(format)) {
      const fallback = allowedFormats[0];
      if (fallback) setFormat(fallback);
    }
  }, [format, targetId, allowedFormats]);

  const options: SelectOption[] = [
    { value: 'direct', label: 'Direct export (no hand-off)', meta: 'no hand-off' },
    ...integrations.map((entry) => ({
      value: entry.id,
      label: entry.name,
      meta: statusLabel(entry.status),
      disabled: entry.status === 'not_configured',
    })),
  ];

  const parametersText =
    Object.entries(parameters)
      .map(([key, value]) => `${key}=${formatNumber(value)}`)
      .join(' · ') || 'no parameters';

  const busy = exporting || localBusy;
  const currentError = localError ?? error;
  const currentReceipt = localReceipt ?? receipt;
  const needsHandoff = !direct;
  const handoffUnavailable = needsHandoff && !onHandoff;
  const targetDisabled = needsHandoff && target?.status === 'not_configured';
  const formatUnavailable = !allowedFormats.includes(format);
  const actionDisabled =
    busy ||
    handoffUnavailable ||
    targetDisabled ||
    missingTarget ||
    formatUnavailable ||
    allowedFormats.length === 0;

  async function run(): Promise<void> {
    if (actionDisabled) return;
    setLocalBusy(true);
    setLocalError(null);
    setLocalReceipt(null);
    try {
      const request = primitiveRequest(kind, parameters);
      const result = needsHandoff
        ? await onHandoff?.({
            integration_id: target?.id ?? '',
            kind,
            parameters,
            format,
          })
        : await onExport(request, format);
      if (isExportReceipt(result)) setLocalReceipt(result);
    } catch (reason) {
      setLocalError(formatApiError(reason));
    } finally {
      setLocalBusy(false);
    }
  }

  return (
    <div className="export-primitive">
      <p className="export-primitive__help">
        A neutral file for the primitive parameters. A hand-off writes the same file and records
        the integration; it never launches the CAD tool.
      </p>

      <div className="export-primitive__summary mono-small">
        <span>{summary ?? kind}</span>
        <span aria-hidden="true">·</span>
        <span>{parametersText}</span>
      </div>

      <Select
        value={targetId}
        onValueChange={(value) => {
          setTargetId(value);
          setLocalError(null);
          setLocalReceipt(null);
        }}
        options={options}
        placeholder={integrationsLoading ? 'Loading integrations…' : 'Direct export (no hand-off)'}
        ariaLabel="Primitive export target"
        label="Target"
        disabled={busy}
      />

      {integrationsLoading ? (
        <p className="field__hint" role="status">
          Loading the integration registry…
        </p>
      ) : null}
      {integrations
        .filter((entry) => entry.status === 'not_configured')
        .map((entry) => (
          <p className="field__hint" key={entry.id}>
            {entry.name} is disabled: {entry.notes}
          </p>
        ))}
      {integrationsError ? (
        <div className="notice notice--error export-primitive__notice" role="alert">
          <span>{integrationsError}</span>
          {onRetryIntegrations ? (
            <Button size="sm" onClick={onRetryIntegrations}>
              Retry integrations
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="result-segmented" role="radiogroup" aria-label="Primitive export format">
        {(['step', 'stl'] as const).map((entry) => (
          <button
            key={entry}
            type="button"
            role="radio"
            aria-checked={format === entry}
            className="result-segmented__option"
            data-active={format === entry ? 'true' : 'false'}
            disabled={busy || !allowedFormats.includes(entry)}
            onClick={() => setFormat(entry)}
          >
            {entry.toUpperCase()}
          </button>
        ))}
      </div>

      {target?.status === 'native_api_unavailable' ? (
        <div className="notice notice--warning export-primitive__notice" role="status">
          <span>This writes a neutral file; it will not open {target.name}.</span>
        </div>
      ) : null}
      {target?.status === 'not_configured' ? (
        <div className="notice notice--warning export-primitive__notice" role="status">
          <span>{target.notes || `${target.name} is not configured.`}</span>
        </div>
      ) : null}
      {handoffUnavailable ? (
        <div className="notice notice--warning export-primitive__notice" role="status">
          <span>Hand-off is not wired into this window. Choose the direct export.</span>
        </div>
      ) : null}
      {allowedFormats.length === 0 ? (
        <div className="notice notice--warning export-primitive__notice" role="status">
          <span>This target lists no format this dialog can write.</span>
        </div>
      ) : null}
      {missingTarget ? (
        <div className="notice notice--warning export-primitive__notice" role="status">
          <span>This target is no longer in the integration registry; choose another.</span>
        </div>
      ) : null}

      {currentError ? (
        <div className="notice notice--error export-primitive__notice" role="alert">
          <span>{currentError}</span>
        </div>
      ) : null}

      <Button
        variant="primary"
        loading={busy}
        disabled={actionDisabled}
        onClick={() => void run()}
      >
        {needsHandoff ? 'Hand off' : 'Download'} {format.toUpperCase()}
      </Button>

      {currentReceipt && !busy && !currentError ? (
        <div className="export-primitive__receipt" role="status">
          <div className="export-receipt__line">
            Saved {currentReceipt.filename} · {formatBytes(currentReceipt.byteLength)}
          </div>
          <div className="export-receipt__meta mono-small">
            SHA-256 {currentReceipt.digest ?? '—'}
            {currentReceipt.digest ? (
              <DigestCopyButton value={currentReceipt.digest} label="SHA-256" />
            ) : (
              ` · ${currentReceipt.digestNote ?? 'the backend did not send x-studio-digest'}`
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
