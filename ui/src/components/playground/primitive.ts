/**
 * Primitive field definitions for the playground (SPEC §5.9).
 *
 * The ranges, steps, integer-only counts and defaults mirror the backend's
 * `dawn_cad_geometry` limits, so an invalid value is refused here before it ever
 * reaches `POST /preview` and the last good mesh stays on screen.
 */

export type PrimitiveKind = 'box' | 'cylinder' | 'sphere';

export type PrimitiveSurface = 'shaded' | 'flat' | 'wireframe';

export interface PrimitiveField {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  integer: boolean;
  unit: 'mm' | null;
}

export const PRIMITIVE_KINDS: readonly PrimitiveKind[] = ['box', 'cylinder', 'sphere'];

export const PRIMITIVE_LABELS: Record<PrimitiveKind, string> = {
  box: 'Box',
  cylinder: 'Cylinder',
  sphere: 'Sphere',
};

export const PRIMITIVE_FIELDS: Record<PrimitiveKind, readonly PrimitiveField[]> = {
  box: [
    { key: 'size_x', label: 'Size X', min: 0.1, max: 2000, step: 0.5, defaultValue: 10, integer: false, unit: 'mm' },
    { key: 'size_y', label: 'Size Y', min: 0.1, max: 2000, step: 0.5, defaultValue: 10, integer: false, unit: 'mm' },
    { key: 'size_z', label: 'Size Z', min: 0.1, max: 2000, step: 0.5, defaultValue: 10, integer: false, unit: 'mm' },
    { key: 'subdivisions', label: 'Subdivisions', min: 1, max: 64, step: 1, defaultValue: 1, integer: true, unit: null },
  ],
  cylinder: [
    { key: 'radius', label: 'Radius', min: 0.1, max: 2000, step: 0.5, defaultValue: 5, integer: false, unit: 'mm' },
    { key: 'height', label: 'Height', min: 0.1, max: 2000, step: 0.5, defaultValue: 10, integer: false, unit: 'mm' },
    { key: 'radial_segments', label: 'Radial segments', min: 6, max: 256, step: 1, defaultValue: 48, integer: true, unit: null },
    { key: 'height_segments', label: 'Height segments', min: 1, max: 64, step: 1, defaultValue: 1, integer: true, unit: null },
  ],
  sphere: [
    { key: 'radius', label: 'Radius', min: 0.1, max: 2000, step: 0.5, defaultValue: 5, integer: false, unit: 'mm' },
    { key: 'rings', label: 'Rings', min: 3, max: 96, step: 1, defaultValue: 24, integer: true, unit: null },
    { key: 'sectors', label: 'Sectors', min: 4, max: 128, step: 1, defaultValue: 32, integer: true, unit: null },
  ],
};

export const PREVIEW_DEBOUNCE_MS = 220;

export type PrimitiveDrafts = Record<string, string>;

export type PrimitiveParameters = Record<string, number>;

export interface ValidationResult {
  parameters: PrimitiveParameters | null;
  errors: Record<string, string>;
}

function draftText(value: number): string {
  return String(value);
}

export function defaultDrafts(kind: PrimitiveKind): PrimitiveDrafts {
  const drafts: PrimitiveDrafts = {};
  for (const field of PRIMITIVE_FIELDS[kind]) {
    drafts[field.key] = draftText(field.defaultValue);
  }
  return drafts;
}

export function allDefaultDrafts(): Record<PrimitiveKind, PrimitiveDrafts> {
  return {
    box: defaultDrafts('box'),
    cylinder: defaultDrafts('cylinder'),
    sphere: defaultDrafts('sphere'),
  };
}

function rangeText(field: PrimitiveField): string {
  if (field.integer) {
    return `${field.min} and ${field.max}`;
  }
  return `${field.min} and ${field.max} mm`;
}

export function validateDrafts(kind: PrimitiveKind, drafts: PrimitiveDrafts): ValidationResult {
  const parameters: PrimitiveParameters = {};
  const errors: Record<string, string> = {};
  for (const field of PRIMITIVE_FIELDS[kind]) {
    const raw = (drafts[field.key] ?? '').trim();
    if (raw.length === 0) {
      errors[field.key] = `${field.label} must be a number.`;
      continue;
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      errors[field.key] = `${field.label} must be a finite number.`;
      continue;
    }
    if (value < field.min || value > field.max) {
      errors[field.key] = `${field.label} must be between ${rangeText(field)}.`;
      continue;
    }
    if (field.integer && !Number.isInteger(value)) {
      errors[field.key] = `${field.label} must be a whole number between ${rangeText(field)}.`;
      continue;
    }
    parameters[field.key] = value;
  }
  const valid = Object.keys(errors).length === 0;
  return { parameters: valid ? parameters : null, errors };
}

/** Clamp a partially typed value for the slider thumb only, never for the request. */
export function sliderValue(field: PrimitiveField, raw: string): number {
  const value = Number(raw.trim());
  if (!Number.isFinite(value)) return field.defaultValue;
  return Math.min(field.max, Math.max(field.min, value));
}

export function isPrimitiveParameter(
  kind: PrimitiveKind,
  parameters: Record<string, number>,
): boolean {
  const fields = PRIMITIVE_FIELDS[kind];
  return fields.every((field) => {
    const value = parameters[field.key];
    return typeof value === 'number' && Number.isFinite(value);
  });
}
