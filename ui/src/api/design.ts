import { BUDGETS, apiRequest, apiRequestBytes, queryString } from './client';
import type { BinaryResponse } from './client';
import {
  assertArtifactKind,
  assertDesignId,
  assertOffset,
  assertPlane,
  assertViews,
  parseDrawingResponse,
  parseSectionResponse,
} from './validators';
import type { ArtifactKind, DrawingViewName, SectionPlane } from '../lib/ids';
import type { DrawingResponse, SectionResponse } from './types';

/** `GET /design/{id}/drawing`. An empty/absent view list means every view. */
export async function getDrawing(
  designId: string,
  views?: readonly DrawingViewName[] | undefined,
  signal?: AbortSignal | undefined,
): Promise<DrawingResponse> {
  const id = assertDesignId(designId);
  const checked = assertViews(views);
  const query = queryString({
    views: checked && checked.length > 0 ? checked.join(',') : undefined,
  });
  return apiRequest(`/api/studio/design/${id}/drawing${query}`, {
    timeoutMs: BUDGETS.drawing,
    parse: parseDrawingResponse,
    signal,
  });
}

/** `GET /design/{id}/section`. Omit the offset for the mid-plane. */
export async function getSection(
  designId: string,
  plane: SectionPlane,
  offset?: number | undefined,
  signal?: AbortSignal | undefined,
): Promise<SectionResponse> {
  const id = assertDesignId(designId);
  const checkedPlane = assertPlane(plane);
  const checkedOffset = assertOffset(offset);
  const query = queryString({ plane: checkedPlane, offset: checkedOffset });
  return apiRequest(`/api/studio/design/${id}/section${query}`, {
    timeoutMs: BUDGETS.drawing,
    parse: parseSectionResponse,
    signal,
  });
}

/** `GET /design/{id}/artifact/{kind}`: the file bytes and their headers. */
export async function getArtifact(
  designId: string,
  kind: ArtifactKind,
  signal?: AbortSignal | undefined,
): Promise<BinaryResponse> {
  const id = assertDesignId(designId);
  const checkedKind = assertArtifactKind(kind);
  return apiRequestBytes(`/api/studio/design/${id}/artifact/${checkedKind}`, {
    method: 'GET',
    timeoutMs: BUDGETS.export,
    signal,
  });
}
