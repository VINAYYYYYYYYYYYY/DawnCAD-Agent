import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { panelWidthForWindow, useWindowWidth } from './useWindowWidth';

describe('window-aware result panel', () => {
  it('limits the panel when the window shrinks and restores the requested width', () => {
    expect(panelWidthForWindow(720, 1200, 256)).toBe(524);
    expect(panelWidthForWindow(720, 1440, 256)).toBe(720);
    expect(panelWidthForWindow(480, 1440, 256)).toBe(480);
    expect(panelWidthForWindow(720, 1200, 64)).toBe(716);
  });

  it('updates when the window resizes', () => {
    const original = window.innerWidth;
    const { result, unmount } = renderHook(() => useWindowWidth());
    try {
      act(() => {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 900 });
        window.dispatchEvent(new Event('resize'));
      });
      expect(result.current).toBe(900);
      act(() => {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
        window.dispatchEvent(new Event('resize'));
      });
      expect(result.current).toBe(1440);
    } finally {
      unmount();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: original });
    }
  });
});
