/**
 * Deterministic engineering calculations: `POST /api/studio/calc`.
 * The backend computes every value; the UI only renders the validated DTO.
 */

import { BUDGETS, apiRequest } from './client';
import type { CalcRequest, CalcResult } from './types';
import { parseCalcResult } from './validators';

export function runEngineeringCalc(
  request: CalcRequest,
  signal?: AbortSignal,
): Promise<CalcResult> {
  return apiRequest('/api/studio/calc', {
    method: 'POST',
    body: request,
    timeoutMs: BUDGETS.drawing,
    signal,
    parse: parseCalcResult,
  });
}
