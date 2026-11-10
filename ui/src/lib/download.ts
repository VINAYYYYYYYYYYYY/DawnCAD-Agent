/** Safe file downloads. The filename is always reduced to a basename. */

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;
const QUOTES = /["'`]/g;

/** Reduce a server-provided name to a basename, free of controls and quotes. */
export function sanitizeFilename(name: string, fallback: string): string {
  const basename = name.split(/[\\/]/).pop() ?? '';
  const cleaned = basename
    .replace(CONTROL_CHARACTERS, '')
    .replace(QUOTES, '')
    .replace(/[<>:|?*]/g, '')
    .trim();
  const safe = cleaned.slice(0, 200);
  return safe.length > 0 ? safe : fallback;
}

/**
 * Read `content-disposition`, preferring RFC 5987 `filename*` and otherwise
 * `filename`. A malformed header falls back to the caller's name.
 */
export function filenameFromDisposition(
  header: string | null | undefined,
  fallback: string,
): string {
  if (!header) return fallback;
  const extended = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (extended?.[1]) {
    try {
      return sanitizeFilename(decodeURIComponent(extended[1]), fallback);
    } catch {
      /* fall through to the plain parameter */
    }
  }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(header);
  const candidate = plain?.[2] ?? plain?.[1];
  return candidate ? sanitizeFilename(candidate, fallback) : fallback;
}

/** The conventional extension of an artifact kind. */
export function extensionForKind(kind: string): string {
  switch (kind) {
    case 'step':
      return 'step';
    case 'stl':
      return 'stl';
    case 'fcstd':
      return 'FCStd';
    case 'script':
      return 'json';
    default:
      return 'bin';
  }
}

export interface DownloadResult {
  filename: string;
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoke on the next macrotask so the browser can start the download.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Save bytes the backend reported, under its reported name. */
export function downloadBytes(
  bytes: Uint8Array,
  filename: string,
  contentType = 'application/octet-stream',
): DownloadResult {
  const safe = sanitizeFilename(filename, 'dawn-cad-studio-download');
  const view = new Uint8Array(bytes);
  triggerDownload(new Blob([view], { type: contentType }), safe);
  return { filename: safe };
}

/** Save text (transcripts) as a local file. */
export function downloadText(
  text: string,
  filename: string,
  contentType = 'text/plain;charset=utf-8',
): DownloadResult {
  const safe = sanitizeFilename(filename, 'dawn-cad-studio.txt');
  triggerDownload(new Blob([text], { type: contentType }), safe);
  return { filename: safe };
}
