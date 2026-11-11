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
  parseDesignResult,
} from './validators';
import type { ArtifactKind, DrawingViewName, SectionPlane } from '../lib/ids';
import type { DesignResult, DrawingResponse, SectionResponse } from './types';

/** Reload a preview or approved model from the backend's immutable store. */
export function getDesign(designId: string): Promise<DesignResult> {
  return apiRequest(`/api/studio/design/${assertDesignId(designId)}`, {
    timeoutMs: BUDGETS.drawing, parse: parseDesignResult,
  });
}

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

/** Compile an independent preview without changing the workspace. */
export function buildDesignPreview(script: Record<string, unknown>, provider: string): Promise<DesignResult> {
  return apiRequest('/api/studio/design', { method: 'POST', timeoutMs: BUDGETS.design,
    body: { script, provider }, parse: parseDesignResult });
}

/** Check the server's fixed FreeCAD GUI executable. */
export function freecadGuiAvailable(designId: string): Promise<boolean> {
  return apiRequest(`/api/studio/design/${assertDesignId(designId)}/open`, {
    timeoutMs: BUDGETS.boot,
    parse: (value) => {
      if (typeof value !== 'object' || value === null || typeof (value as Record<string, unknown>).freecad_available !== 'boolean') {
        throw new Error('The backend did not report FreeCAD GUI availability.');
      }
      return (value as { freecad_available: boolean }).freecad_available;
    },
  });
}

/** Ask the backend to open its stored native document. */
export function openInFreecad(designId: string, mode: 'open' | 'live' = 'open'): Promise<unknown> {
  return apiRequest(`/api/studio/design/${assertDesignId(designId)}/open`, {
    method: 'POST', timeoutMs: BUDGETS.boot, body: { cad: 'freecad', mode },
  });
}
