import { BUDGETS, apiRequest, apiRequestBytes, queryString } from './client';
import { parseReferenceImagesResponse } from './validators';
import type { ReferenceImagesResponse } from './types';

export type { ReferenceImageRecord, ReferenceImagesResponse } from './types';

/**
 * `GET /api/studio/reference-images`: up to four free Wikimedia reference
 * image records for a query, or `{ images: [], offline: true }` when offline.
 */
export async function searchReferenceImages(
  query: string,
  signal?: AbortSignal,
): Promise<ReferenceImagesResponse> {
  return apiRequest<ReferenceImagesResponse>(
    '/api/studio/reference-images' + queryString({ q: query }),
    {
      method: 'GET',
      timeoutMs: BUDGETS.preview,
      parse: parseReferenceImagesResponse,
      signal,
    },
  );
}

/**
 * `GET /api/studio/reference-image-proxy`: fetch an allowlisted Wikimedia
 * thumbnail through the studio so the browser can trace it on a canvas
 * without CORS tainting or a direct external `img-src` request.
 */
export async function fetchReferenceImageBlob(
  thumbUrl: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const response = await apiRequestBytes(
    '/api/studio/reference-image-proxy' + queryString({ url: thumbUrl }),
    {
      method: 'GET',
      timeoutMs: BUDGETS.preview,
      signal,
    },
  );
  const copy = new Uint8Array(response.bytes);
  return new Blob([copy.buffer as ArrayBuffer], {
    type: response.contentType ?? 'image/jpeg',
  });
}
