import { describe, expect, it } from 'vitest';

import {
  extensionForKind,
  filenameFromDisposition,
  sanitizeFilename,
} from './download';

describe('sanitizeFilename', () => {
  it('reduces a path to a basename and strips controls and quotes', () => {
    expect(sanitizeFilename('/tmp/evil/../l-bracket.step', 'fallback.step')).toBe(
      'l-bracket.step',
    );
    expect(sanitizeFilename('C:\\Users\\x\\part.STEP', 'fallback')).toBe('part.STEP');
    expect(sanitizeFilename('a"b\'c`d.step', 'fallback')).toBe('abcd.step');
    expect(sanitizeFilename('bad\u0000name\u001f.step', 'fallback')).toBe('badname.step');
    expect(sanitizeFilename('', 'fallback.step')).toBe('fallback.step');
    expect(sanitizeFilename('   ', 'fallback.step')).toBe('fallback.step');
  });

  it('keeps the reported name under the length ceiling', () => {
    const long = `${'x'.repeat(400)}.step`;
    expect(sanitizeFilename(long, 'fallback').length).toBeLessThanOrEqual(200);
  });
});

describe('filenameFromDisposition', () => {
  it('reads a plain filename parameter', () => {
    expect(filenameFromDisposition('attachment; filename=l-bracket.step', 'f.step')).toBe(
      'l-bracket.step',
    );
  });

  it('reads a quoted filename and an RFC 5987 name', () => {
    expect(filenameFromDisposition('attachment; filename="l bracket.step"', 'f.step')).toBe(
      'l bracket.step',
    );
    expect(
      filenameFromDisposition("attachment; filename*=UTF-8''l%20bracket.step", 'f.step'),
    ).toBe('l bracket.step');
  });

  it('falls back on a missing or malformed header', () => {
    expect(filenameFromDisposition(null, 'fallback.step')).toBe('fallback.step');
    expect(filenameFromDisposition('attachment', 'fallback.step')).toBe('fallback.step');
    expect(filenameFromDisposition('attachment; filename=../../evil.step', 'fallback.step')).toBe(
      'evil.step',
    );
  });
});

describe('extensionForKind', () => {
  it('uses the documented extensions', () => {
    expect(extensionForKind('script')).toBe('json');
    expect(extensionForKind('step')).toBe('step');
    expect(extensionForKind('stl')).toBe('stl');
    expect(extensionForKind('fcstd')).toBe('FCStd');
    expect(extensionForKind('other')).toBe('bin');
  });
});
