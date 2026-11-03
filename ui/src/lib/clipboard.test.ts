import { afterEach, describe, expect, it, vi } from 'vitest';

import { copyText } from './clipboard';

const original = navigator.clipboard;

afterEach(() => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: original });
  vi.restoreAllMocks();
});

describe('copyText', () => {
  it('uses the clipboard API when it is available', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await copyText('reported value');
    expect(writeText).toHaveBeenCalledWith('reported value');
  });

  it('falls back to a selected textarea when the permission is denied', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => Promise.reject(new Error('denied'))) },
    });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
    await copyText('reported value');
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('reports a closed clipboard without leaving a temporary field behind', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
    await expect(copyText('x')).rejects.toThrow(/clipboard/);
    expect(document.querySelector('textarea')).toBeNull();
  });
});
