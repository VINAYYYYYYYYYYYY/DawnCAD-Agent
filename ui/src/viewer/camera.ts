/**
 * The camera model of the 3D result viewer.
 *
 * A spherical camera around a target, in the model's own Z-up frame. The
 * scene keeps no inertia: every pointer or key input changes the state in one
 * step (SPEC §8.1 rule 5). This module is deliberately free of Three.js so the
 * conventions can be tested without a GPU.
 */

import type { Bounds } from '../api/types';

export const VIEWER_FOV_DEG = 38;
export const ORBIT_KEY_RADIANS = Math.PI / 12; // 15°
export const ZOOM_STEP = 1.2;
export const MIN_PHI = 0.06;
export const MAX_PHI = Math.PI - 0.06;

export type StandardView = 'iso' | 'front' | 'top' | 'right';

export const STANDARD_VIEWS: readonly StandardView[] = ['iso', 'front', 'top', 'right'];

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface CameraState {
  /** Azimuth around +Z, radians. */
  theta: number;
  /** Polar angle from +Z, radians. */
  phi: number;
  radius: number;
  target: Vec3;
}

export interface CameraLimits {
  minRadius: number;
  maxRadius: number;
}

export function standardAngles(view: StandardView): { theta: number; phi: number } {
  switch (view) {
    case 'front':
      return { theta: -Math.PI / 2, phi: Math.PI / 2 };
    case 'top':
      return { theta: -Math.PI / 2, phi: MIN_PHI };
    case 'right':
      return { theta: 0, phi: Math.PI / 2 };
    case 'iso':
    default:
      return { theta: -Math.PI / 4, phi: Math.acos(1 / Math.sqrt(3)) };
  }
}

export function clampPhi(phi: number): number {
  if (!Number.isFinite(phi)) return Math.PI / 3;
  return Math.min(MAX_PHI, Math.max(MIN_PHI, phi));
}

export function clampRadius(radius: number, limits: CameraLimits): number {
  const min = Math.max(limits.minRadius, 1e-4);
  const max = Math.max(min, limits.maxRadius);
  if (!Number.isFinite(radius)) return max;
  return Math.min(max, Math.max(min, radius));
}

export function orbit(state: CameraState, deltaTheta: number, deltaPhi: number): CameraState {
  return {
    ...state,
    theta: state.theta + deltaTheta,
    phi: clampPhi(state.phi + deltaPhi),
  };
}

/** Zoom with a multiplicative factor; factors below 1 move the camera in. */
export function zoom(state: CameraState, factor: number, limits: CameraLimits): CameraState {
  const safe = Number.isFinite(factor) && factor > 0 ? factor : 1;
  return { ...state, radius: clampRadius(state.radius / safe, limits) };
}

export function boundsCenter(bounds: Bounds): Vec3 {
  const [minX, minY, minZ] = bounds.min;
  const [maxX, maxY, maxZ] = bounds.max;
  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    z: (minZ + maxZ) / 2,
  };
}

export function boundsDiagonal(bounds: Bounds): number {
  const [minX, minY, minZ] = bounds.min;
  const [maxX, maxY, maxZ] = bounds.max;
  const dx = maxX - minX;
  const dy = maxY - minY;
  const dz = maxZ - minZ;
  const diagonal = Math.sqrt(dx * dx + dy * dy + dz * dz);
  return Number.isFinite(diagonal) && diagonal > 1e-6 ? diagonal : 1;
}

export function cameraLimits(bounds: Bounds): CameraLimits {
  const diagonal = boundsDiagonal(bounds);
  return { minRadius: diagonal * 0.02, maxRadius: diagonal * 20 };
}

/** The world position of the camera for a state. */
export function cameraPosition(state: CameraState): Vec3 {
  const sinPhi = Math.sin(state.phi);
  return {
    x: state.target.x + state.radius * sinPhi * Math.cos(state.theta),
    y: state.target.y + state.radius * sinPhi * Math.sin(state.theta),
    z: state.target.z + state.radius * Math.cos(state.phi),
  };
}

/**
 * The distance at which a sphere of `sphereRadius` fits the narrower of the
 * vertical and horizontal fields of view.
 */
export function fitRadius(
  sphereRadius: number,
  fovDeg: number,
  aspect: number,
  margin = 1.35,
): number {
  const safeRadius = Number.isFinite(sphereRadius) && sphereRadius > 0 ? sphereRadius : 1;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const vertical = (Math.min(179, Math.max(1, fovDeg)) * Math.PI) / 360;
  const horizontal = Math.atan(Math.tan(vertical) * safeAspect);
  const halfAngle = Math.max(0.01, Math.min(vertical, horizontal));
  return (safeRadius / Math.sin(halfAngle)) * Math.max(1, margin);
}
