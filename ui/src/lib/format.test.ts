import { describe, expect, it } from 'vitest';

import {
  EM_DASH,
  boundsSize,
  failedCheckCount,
  formatBytes,
  formatCheckStatus,
  formatCheckValue,
  formatChecksSummary,
  formatCount,
  formatDiameter,
  formatDigest,
  formatDimension,
  formatDimensions,
  formatDuration,
  formatFacts,
  formatMeasuredBy,
  formatNumber,
  formatPlane,
  formatProviderModel,
  formatSection,
  formatTimer,
  formatTimestamp,
  formatUsage,
  measuredByValue,
  groupDigits,
  notReportedCheckCount,
  orDash,
  pluralize,
  truncate,
} from './format';

describe('missing values', () => {
  it('prints an em dash, never N/A, null or zero', () => {
    expect(formatCount(null)).toBe(EM_DASH);
    expect(formatNumber(undefined)).toBe(EM_DASH);
    expect(formatDimensions(null)).toBe(EM_DASH);
    expect(formatMeasuredBy(null, null)).toBe(EM_DASH);
    expect(formatProviderModel(null, null)).toBe(EM_DASH);
    expect(formatUsage(null)).toBe(EM_DASH);
    expect(formatDigest(null)).toBe(EM_DASH);
    expect(formatTimestamp('not a date')).toBe(EM_DASH);
    expect(formatCheckValue(null, 'mm')).toBe(EM_DASH);
    expect(formatChecksSummary([])).toBe(EM_DASH);
  });
});

describe('numbers and dimensions', () => {
  it('groups counts with commas', () => {
    expect(groupDigits(1284)).toBe('1,284');
    expect(groupDigits(96)).toBe('96');
    expect(groupDigits(0)).toBe('0');
    expect(groupDigits(1234567)).toBe('1,234,567');
    expect(groupDigits(-1200)).toBe('-1,200');
    expect(groupDigits(Number.NaN)).toBe(EM_DASH);
  });

  it('formats dimensions with two decimals and no grouping', () => {
    expect(formatNumber(60, 2)).toBe('60.00');
    expect(formatNumber(1234.567, 2)).toBe('1234.57');
    expect(formatNumber(-0, 2)).toBe('0.00');
    expect(formatDimension(60)).toBe('60.00 mm');
    expect(formatDimensions([60, 45, 40])).toBe('60.00 × 45.00 × 40.00 mm');
    expect(formatDiameter(10)).toBe('⌀10.00');
  });

  it('handles a partial or malformed envelope without inventing values', () => {
    expect(boundsSize(null)).toBeNull();
    expect(boundsSize({ min: [0, 0, 0], max: [10, 20, 30] })).toEqual([10, 20, 30]);
  });

  it('uses the en dash for a section label', () => {
    expect(formatSection('A', 'A')).toBe('A–A');
    expect(formatSection('', 'A')).toBe(EM_DASH);
    expect(formatPlane('XZ')).toBe('XZ');
    expect(formatPlane('AB')).toBe(EM_DASH);
    expect(formatPlane(null)).toBe(EM_DASH);
  });
});

describe('bytes and durations', () => {
  it('formats bytes under 1 MiB with grouping', () => {
    expect(formatBytes(14820)).toBe('14,820 bytes');
    expect(formatBytes(0)).toBe('0 bytes');
    expect(formatBytes(1_048_575)).toBe('1,048,575 bytes');
    expect(formatBytes(1_048_576)).toBe('1.0 MiB');
    expect(formatBytes(1_468_006)).toBe('1.4 MiB');
    expect(formatBytes(-1)).toBe(EM_DASH);
    expect(formatBytes(null)).toBe(EM_DASH);
  });

  it('distinguishes milliseconds, seconds and minutes', () => {
    expect(formatDuration(42)).toBe('42 ms');
    expect(formatDuration(99)).toBe('99 ms');
    expect(formatDuration(100)).toBe('0.1 s');
    expect(formatDuration(1200)).toBe('1.2 s');
    expect(formatDuration(9999)).toBe('10.0 s');
    expect(formatDuration(42000)).toBe('42 s');
    expect(formatDuration(92000)).toBe('1:32');
    expect(formatDuration(-5)).toBe(EM_DASH);
    expect(formatTimer(42000)).toBe('0:42');
    expect(formatTimer(3723000)).toBe('62:03');
  });
});

describe('usage', () => {
  it('prints both reported counts', () => {
    expect(formatUsage({ input_tokens: 1284, output_tokens: 96 })).toBe('1,284 in · 96 out');
  });

  it('keeps a missing side as an em dash, never zero', () => {
    expect(formatUsage({ input_tokens: null, output_tokens: 96 })).toBe('— in · 96 out');
    expect(formatUsage({ input_tokens: 12, output_tokens: null })).toBe('12 in · — out');
    expect(formatUsage({ input_tokens: null, output_tokens: null })).toBe(EM_DASH);
  });
});

describe('provider and measurement facts', () => {
  it('names the measurer and omits an unreported version', () => {
    expect(formatMeasuredBy('FreeCAD', '1.1.4')).toBe('measured by FreeCAD 1.1.4');
    expect(formatMeasuredBy('FreeCAD', null)).toBe('measured by FreeCAD');
  });

  it('offers a value without the prefix for a labelled fact row', () => {
    expect(measuredByValue('FreeCAD', '1.1.4')).toBe('FreeCAD 1.1.4');
    expect(measuredByValue('FreeCAD', null)).toBe('FreeCAD');
    expect(measuredByValue(null, '1.1.4')).toBe(EM_DASH);
  });

  it('keeps provider and model exactly as reported', () => {
    expect(formatProviderModel('claude_code', 'sonnet')).toBe('claude_code · sonnet');
    expect(formatProviderModel('local', null)).toBe('local');
    expect(formatFacts(['a', null, 'b'])).toBe('a · b');
    expect(formatFacts([])).toBe(EM_DASH);
  });
});

describe('checks', () => {
  it('counts passed checks over the total', () => {
    expect(
      formatChecksSummary([{ status: 'passed' }, { status: 'passed' }, { status: 'failed' }]),
    ).toBe('2/3 checks');
  });

  it('never counts not_reported as a failure', () => {
    expect(failedCheckCount([{ status: 'failed' }, { status: 'not_reported' }])).toBe(1);
    expect(notReportedCheckCount([{ status: 'failed' }, { status: 'not_reported' }])).toBe(1);
    expect(failedCheckCount(null)).toBe(0);
    expect(formatCheckStatus('not_reported')).toBe('not reported');
    expect(formatCheckStatus(null)).toBe(EM_DASH);
  });

  it('formats a boolean, a number and a pair with a unit', () => {
    expect(formatCheckValue(true, null)).toBe('yes');
    expect(formatCheckValue(false, null)).toBe('no');
    expect(formatCheckValue(8, 'mm')).toBe('8 mm');
    expect(formatCheckValue(8.123, 'mm')).toBe('8.12 mm');
    expect(formatCheckValue([7.9, 8.1], 'mm')).toBe('7.90–8.10 mm');
  });
});

describe('small helpers', () => {
  it('localises nothing that would break a screenshot', () => {
    expect(pluralize(1, 'build', 'builds')).toBe('build');
    expect(pluralize(2, 'build', 'builds')).toBe('builds');
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(truncate('abc', 4)).toBe('abc');
    expect(orDash('  ')).toBe(EM_DASH);
    expect(orDash('x')).toBe('x');
  });
});
