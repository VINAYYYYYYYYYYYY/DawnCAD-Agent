import { BUDGETS, apiUploadBytes } from './client';
import { parseImportResponse } from './validators';
import type { ImportResponse } from './types';

/** The only attachment the API accepts (SPEC §11 gap 6). */
export const STEP_CONTENT_TYPE = 'application/step';

export interface StepFile {
  name: string;
  bytes: Uint8Array;
}

/**
 * `POST /import`: view-only STEP bytes. The route has its own size ceiling
 * (`DAWN_CAD_STEP_IMPORT_MAX_BYTES`, 64 MiB default); the client reads the file
 * and sends the bytes unchanged.
 */
export async function importStep(
  file: StepFile,
  signal?: AbortSignal | undefined,
): Promise<ImportResponse> {
  return (await apiUploadBytes('/api/studio/import', file.bytes, STEP_CONTENT_TYPE, {
    timeoutMs: BUDGETS.export,
    parse: parseImportResponse,
    signal,
  })) as ImportResponse;
}
