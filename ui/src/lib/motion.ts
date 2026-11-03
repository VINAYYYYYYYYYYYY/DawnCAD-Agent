/** Motion tokens. The values mirror SPEC §8.2 and `styles/tokens.css`. */

export type MotionStep = 'instant' | 'fast' | 'base' | 'panel' | 'slow';

export type MotionPreference = 'system' | 'reduced' | 'full';

export interface MotionToken {
  readonly ms: number;
  readonly easing: string;
}

const MS: Record<MotionStep, number> = {
  instant: 90,
  fast: 140,
  base: 200,
  panel: 260,
  slow: 320,
};

export const EASING = {
  standard: 'cubic-bezier(0.2, 0, 0, 1)',
  enter: 'cubic-bezier(0, 0, 0.2, 1)',
  exit: 'cubic-bezier(0.4, 0, 1, 1)',
} as const;

/** The duration of a step in milliseconds, before the reduced-motion rules. */
export function motionMs(step: MotionStep): number {
  return MS[step];
}

/** Exits run at roughly 70 % of the matching entrance (SPEC §8.2). */
export function exitMs(step: MotionStep): number {
  return Math.round(MS[step] * 0.7);
}

/** Whether the operating system asks for reduced motion. */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * The `data-motion` value to write on the root. `system` resolves the media
 * query; `full` cannot override the OS request for the large movements, which
 * the stylesheet handles separately.
 */
export function resolveMotion(preference: MotionPreference): 'reduced' | 'full' {
  if (preference === 'reduced') return 'reduced';
  if (preference === 'full') return 'full';
  return prefersReducedMotion() ? 'reduced' : 'full';
}

/** Write the resolved motion mode and the stored preference to the root. */
export function applyMotion(preference: MotionPreference): void {
  const root = document.documentElement;
  root.setAttribute('data-motion', resolveMotion(preference));
  root.setAttribute('data-motion-preference', preference);
}
