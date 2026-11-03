import { BUDGETS, apiRequest } from './client';
import { assertPrimitive, parsePreviewResponse } from './validators';
import type { PreviewResponse, PrimitiveRequest } from './types';

/**
 * `POST /preview`: the primitive mesh. The 8 s budget follows a 220 ms
 * debounce owned by the playground; a new request aborts the previous one.
 */
export async function previewPrimitive(
  request: PrimitiveRequest,
  signal?: AbortSignal | undefined,
): Promise<PreviewResponse> {
  const checked = assertPrimitive(request);
  const body: Record<string, unknown> = { kind: checked.kind };
  if (checked.parameters !== undefined) body['parameters'] = checked.parameters;
  return apiRequest('/api/studio/preview', {
    method: 'POST',
    body,
    timeoutMs: BUDGETS.preview,
    parse: parsePreviewResponse,
    signal,
  });
}
