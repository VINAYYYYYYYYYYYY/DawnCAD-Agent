import { BUDGETS, apiUploadBytes } from './client';
import { parseDatasheetContext } from './validators';
import type { DatasheetContext } from './types';

export interface PdfDatasheetFile {
  name: string;
  bytes: Uint8Array;
}

/** Keep the query filename inside the backend's 128-char/control-free bound. */
export function sanitizeDatasheetFilename(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const truncated = Array.from(cleaned).slice(0, 128).join('').trim();
  return truncated.length > 0 ? truncated : 'datasheet.pdf';
}

/**
 * `POST /api/studio/datasheet`: raw PDF bytes, extracted locally by the
 * backend. Unreadable/scanned PDFs are refused rather than invented.
 */
export async function uploadPdfDatasheet(
  file: PdfDatasheetFile,
  signal?: AbortSignal | undefined,
): Promise<DatasheetContext> {
  const sanitizedName = sanitizeDatasheetFilename(file.name);
  return (await apiUploadBytes(
    `/api/studio/datasheet?filename=${encodeURIComponent(sanitizedName)}`,
    file.bytes,
    'application/pdf',
    {
      timeoutMs: BUDGETS.export,
      parse: parseDatasheetContext,
      signal,
    },
  )) as DatasheetContext;
}
