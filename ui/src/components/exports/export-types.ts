/** The receipt an export or hand-off reports, always derived from the response. */

import type { ExportFormat } from '../../lib/ids';

export type PrimitiveKind = 'box' | 'cylinder' | 'sphere';

export interface ExportReceipt {
  format: ExportFormat;
  /** The basename the backend reported, or the documented fallback. */
  filename: string;
  byteLength: number;
  /** `x-studio-digest`, or null when the backend did not send it. */
  digest: string | null;
  /** Why the digest is absent; shown beside the em dash. */
  digestNote?: string | null | undefined;
  designId?: string | null | undefined;
  artifactKind?: string | null | undefined;
  handoff?: string | null | undefined;
}

export function isExportReceipt(value: unknown): value is ExportReceipt {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    (record['format'] === 'step' || record['format'] === 'stl') &&
    typeof record['filename'] === 'string' &&
    typeof record['byteLength'] === 'number' &&
    Number.isFinite(record['byteLength']) &&
    (record['digest'] === null || typeof record['digest'] === 'string')
  );
}
