import { BUDGETS, apiRequestBytes } from './client';
import type { BinaryResponse } from './client';
import { assertDesignId, assertExportFormat, assertHandoff, assertPrimitive } from './validators';
import type { ExportFormat } from '../lib/ids';
import type { HandoffRequest, PrimitiveRequest } from './types';

/** `POST /export` with a stored design. */
export function exportDesign(
  designId: string,
  format: ExportFormat,
  signal?: AbortSignal | undefined,
): Promise<BinaryResponse> {
  const id = assertDesignId(designId);
  const checkedFormat = assertExportFormat(format);
  return apiRequestBytes('/api/studio/export', {
    method: 'POST',
    body: { design_id: id, format: checkedFormat },
    timeoutMs: BUDGETS.export,
    signal,
  });
}

/** `POST /export` with a primitive (the playground path). */
export function exportPrimitive(
  request: PrimitiveRequest,
  format: ExportFormat,
  signal?: AbortSignal | undefined,
): Promise<BinaryResponse> {
  const checked = assertPrimitive(request);
  const checkedFormat = assertExportFormat(format);
  const body: Record<string, unknown> = {
    kind: checked.kind,
    format: checkedFormat,
  };
  if (checked.parameters !== undefined) body['parameters'] = checked.parameters;
  return apiRequestBytes('/api/studio/export', {
    method: 'POST',
    body,
    timeoutMs: BUDGETS.export,
    signal,
  });
}

/** `POST /handoff` to a neutral-file integration. */
export function handoff(
  request: HandoffRequest,
  signal?: AbortSignal | undefined,
): Promise<BinaryResponse> {
  const checked = assertHandoff(request);
  const body: Record<string, unknown> = {
    integration_id: checked.integration_id,
    kind: checked.kind,
    format: checked.format,
  };
  if (checked.parameters !== undefined) body['parameters'] = checked.parameters;
  return apiRequestBytes('/api/studio/handoff', {
    method: 'POST',
    body,
    timeoutMs: BUDGETS.export,
    signal,
  });
}
