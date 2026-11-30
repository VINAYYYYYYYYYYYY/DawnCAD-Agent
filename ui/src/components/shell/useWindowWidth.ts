import { useEffect, useState } from 'react';

/** Follow the actual window rather than retaining dimensions from a prior layout. */
export function useWindowWidth(): number {
  const [width, setWidth] = useState(() => typeof window === 'undefined' ? 1280 : window.innerWidth);

  useEffect(() => {
    const update = (): void => setWidth(window.innerWidth);
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  return width;
}

/** Keep the conversation usable without changing the user's saved panel width. */
export function panelWidthForWindow(requested: number, windowWidth: number, sidebarWidth: number): number {
  return Math.min(requested, Math.max(320, windowWidth - sidebarWidth - 420));
}
