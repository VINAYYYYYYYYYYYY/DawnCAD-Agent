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
import type { AnalysisStageTrace } from './analysis';
import type { DesignResult, DrawingResponse, SectionResponse } from './types';

/** Reload a preview or approved model from the backend's immutable store. */
export function getDesign(designId: string): Promise<DesignResult> {
  return apiRequest(`/api/studio/design/${assertDesignId(designId)}`, {
    timeoutMs: BUDGETS.drawing, parse: parseDesignResult,
  });
}

export interface SolidComparison {
  baseline_id: string; design_id: string; baseline_volume_mm3: number; current_volume_mm3: number;
  common_volume_mm3: number; removed_volume_mm3: number; added_volume_mm3: number;
  minimum_distance_mm?: number | null;
  difference_meshes?: DifferenceMeshes | null;
  measured_by: 'OpenCascade'; coordinates: 'stored';
}
export interface DifferenceMesh { positions: number[]; normals: number[]; indices: number[]; deflection_mm: number }
export interface DifferenceMeshes { removed: DifferenceMesh | null; added: DifferenceMesh | null }

export interface FeatureMeasurement {
  design_id: string; point_mm: [number, number, number]; measured_by: 'OpenCascade';
  face: { index: number; kind: string; distance_mm: number; area_mm2: number; radius_mm: number | null };
  edge: { index: number; kind: string; distance_mm: number; length_mm: number; radius_mm: number | null };
}

export interface ManufacturingScreen {
  design_id: string; measured_by: 'OpenCascade'; size_mm: [number, number, number]; solid_count: number;
  diameter_threshold_mm: number; cylindrical_faces: number; faces_below_threshold: number; smallest_cylinder_diameter_mm: number | null;
  elapsed_ms?: number | undefined;
  stages?: AnalysisStageTrace[] | undefined;
  revision_prompt?: string | null | undefined;
}

export function getManufacturingScreen(designId: string, diameter: number, signal?: AbortSignal): Promise<ManufacturingScreen> {
  const id = assertDesignId(designId);
  if (!Number.isFinite(diameter) || diameter < 0 || diameter > 10_000_000) throw new Error('Invalid diameter threshold.');
  return apiRequest(`/api/studio/design/${id}/manufacturing${queryString({ diameter })}`, { timeoutMs: BUDGETS.drawing, signal, parse: (value) => {
    if (!value || typeof value !== 'object') throw new Error('Invalid manufacturing screening response.');
    const result = value as Record<string, unknown>;
    if (result.design_id !== id || result.measured_by !== 'OpenCascade' || result.diameter_threshold_mm !== diameter || !Array.isArray(result.size_mm) || result.size_mm.length !== 3 || result.size_mm.some((n: unknown) => typeof n !== 'number' || !Number.isFinite(n) || n < 0) || ['solid_count', 'cylindrical_faces', 'faces_below_threshold'].some((key) => !Number.isInteger(result[key]) || (result[key] as number) < 0) || (result.faces_below_threshold as number) > (result.cylindrical_faces as number) || (result.smallest_cylinder_diameter_mm !== null && (typeof result.smallest_cylinder_diameter_mm !== 'number' || !Number.isFinite(result.smallest_cylinder_diameter_mm) || result.smallest_cylinder_diameter_mm <= 0))) throw new Error('Invalid manufacturing screening response.');
    return result as unknown as ManufacturingScreen;
  } });
}

/** Find exact B-rep features nearest to the supplied display-mesh point. */
export function getFeatureMeasurement(designId: string, point: [number, number, number], signal?: AbortSignal): Promise<FeatureMeasurement> {
  const id = assertDesignId(designId);
  if (point.some((v) => !Number.isFinite(v) || Math.abs(v) > 10_000_000)) throw new Error('Invalid selection point.');
  const [x, y, z] = point;
  return apiRequest(`/api/studio/design/${id}/feature${queryString({ x, y, z })}`, {
    timeoutMs: BUDGETS.drawing, signal, parse: (value) => {
      if (!value || typeof value !== 'object') throw new Error('Invalid feature measurement.');
      const result = value as Record<string, unknown>;
      if (result.design_id !== id || result.measured_by !== 'OpenCascade' || !Array.isArray(result.point_mm) || result.point_mm.length !== 3 || result.point_mm.some((v: unknown, i: number) => v !== point[i])) throw new Error('Invalid feature measurement.');
      for (const [key, property] of [['face', 'area_mm2'], ['edge', 'length_mm']] as const) {
        const item = result[key] as Record<string, unknown> | null;
        if (!item || typeof item !== 'object' || !Number.isInteger(item.index) || (item.index as number) < 1 || typeof item.kind !== 'string' || ['distance_mm', property].some((field) => typeof item[field] !== 'number' || !Number.isFinite(item[field]) || (item[field] as number) < 0) || (item.radius_mm !== null && (typeof item.radius_mm !== 'number' || !Number.isFinite(item.radius_mm) || item.radius_mm < 0))) throw new Error('Invalid feature measurement.');
      }
      return result as unknown as FeatureMeasurement;
    },
  });
}

/** Kernel comparison in the stored coordinate systems; no alignment is performed. */
export function getSolidComparison(designId: string, baselineId: string, signal?: AbortSignal, overlay = false): Promise<SolidComparison> {
  const id = assertDesignId(designId);
  const baseline = assertDesignId(baselineId);
  return apiRequest(`/api/studio/design/${id}/compare${queryString({ baseline, overlay: overlay ? 1 : undefined })}`, {
    timeoutMs: BUDGETS.drawing, signal,
    parse: (value) => {
      if (!value || typeof value !== 'object') throw new Error('Invalid solid comparison response.');
      const result = value as Record<string, unknown>;
      const fields = ['baseline_volume_mm3', 'current_volume_mm3', 'common_volume_mm3', 'removed_volume_mm3', 'added_volume_mm3'];
      if (result.design_id !== id || result.baseline_id !== baseline || result.measured_by !== 'OpenCascade' || result.coordinates !== 'stored' || fields.some((key) => typeof result[key] !== 'number' || !Number.isFinite(result[key]) || (result[key] as number) < 0) || (result.minimum_distance_mm != null && (typeof result.minimum_distance_mm !== 'number' || !Number.isFinite(result.minimum_distance_mm) || result.minimum_distance_mm < 0))) throw new Error('Invalid solid comparison response.');
      if (overlay) {
        const meshes = result.difference_meshes as Record<string, unknown> | null;
        if (!meshes || typeof meshes !== 'object') throw new Error('The backend did not return a difference overlay.');
        for (const key of ['removed', 'added']) {
          const mesh = meshes[key] as Record<string, unknown> | null;
          if (mesh === null) continue;
          if (!mesh || !Array.isArray(mesh.positions) || !Array.isArray(mesh.normals) || !Array.isArray(mesh.indices) || mesh.positions.length > 150_000 || mesh.indices.length > 300_000 || mesh.positions.length % 3 !== 0 || mesh.normals.length !== mesh.positions.length || mesh.indices.length % 3 !== 0 || mesh.positions.some((n: unknown) => typeof n !== 'number' || !Number.isFinite(n)) || mesh.normals.some((n: unknown) => typeof n !== 'number' || !Number.isFinite(n)) || mesh.indices.some((n: unknown) => !Number.isInteger(n) || (n as number) < 0 || (n as number) >= (mesh.positions as unknown[]).length / 3) || typeof mesh.deflection_mm !== 'number' || !Number.isFinite(mesh.deflection_mm) || mesh.deflection_mm <= 0) throw new Error('Invalid difference mesh.');
        }
      }
      return result as unknown as SolidComparison;
    },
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
