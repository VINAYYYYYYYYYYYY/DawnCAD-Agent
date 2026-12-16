/**
 * The inspector's standard camera preset, shared by the header camera pill and
 * the 3D viewer. A tiny module store keeps the two controls honest: whichever
 * one the user touches moves the camera and updates the other's highlight.
 */
export type StandardView = 'top' | 'front' | 'right' | 'iso';

export const STANDARD_VIEWS: readonly StandardView[] = ['top', 'front', 'right', 'iso'];

let current: StandardView = 'iso';
const listeners = new Set<(view: StandardView) => void>();

export function getStandardView(): StandardView {
  return current;
}

export function setStandardView(view: StandardView): void {
  current = view;
  for (const listener of listeners) listener(view);
}

export function subscribeStandardView(listener: (view: StandardView) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
