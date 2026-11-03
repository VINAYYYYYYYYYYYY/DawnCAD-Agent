import { describe, expect, it } from 'vitest';

import {
  dayBucket,
  elapsedSeconds,
  localDate,
  localTime,
  parseIso,
  relativeTime,
} from './time';

const NOW = new Date(2026, 10, 3, 14, 32, 0);

function isoLocal(
  year: number,
  month: number,
  day: number,
  hours = 12,
  minutes = 0,
): string {
  return new Date(year, month - 1, day, hours, minutes).toISOString();
}

describe('parseIso', () => {
  it('refuses an invalid timestamp instead of returning an Invalid Date', () => {
    expect(parseIso('nope')).toBeNull();
    expect(parseIso(null)).toBeNull();
    expect(parseIso(isoLocal(2026, 11, 3))).toBeInstanceOf(Date);
  });
});

describe('localTime and localDate', () => {
  it('prints a zero-padded local time', () => {
    expect(localTime(isoLocal(2026, 11, 3, 9, 5))).toBe('09:05');
    expect(localTime('nope')).toBeNull();
  });

  it('prints a day and month, adding the year only when it differs', () => {
    expect(localDate(isoLocal(2026, 11, 3), NOW)).toBe('3 Nov');
    expect(localDate(isoLocal(2025, 11, 3), NOW)).toBe('3 Nov 2025');
  });
});

describe('dayBucket', () => {
  it('uses local-day boundaries', () => {
    expect(dayBucket(isoLocal(2026, 11, 3, 0, 1), NOW)).toBe('today');
    expect(dayBucket(isoLocal(2026, 11, 2, 23, 59), NOW)).toBe('yesterday');
    expect(dayBucket(isoLocal(2026, 10, 30), NOW)).toBe('previous7');
    expect(dayBucket(isoLocal(2026, 10, 20), NOW)).toBe('earlier');
    expect(dayBucket('bad', NOW)).toBeNull();
  });
});

describe('relativeTime', () => {
  it('derives the value from the stored timestamp only', () => {
    expect(relativeTime(new Date(NOW.getTime() - 30_000).toISOString(), NOW)).toBe('just now');
    expect(relativeTime(new Date(NOW.getTime() - 5 * 60_000).toISOString(), NOW)).toBe('5 min ago');
    expect(relativeTime(new Date(NOW.getTime() - 2 * 3_600_000).toISOString(), NOW)).toBe('2 h ago');
    expect(relativeTime(isoLocal(2026, 10, 31), NOW)).toBe('3 d ago');
    expect(relativeTime(isoLocal(2026, 10, 1), NOW)).toBe('1 Oct');
    expect(relativeTime('bad', NOW)).toBe('—');
  });

  it('clamps a future timestamp at just now', () => {
    expect(relativeTime(new Date(NOW.getTime() + 60_000).toISOString(), NOW)).toBe('just now');
  });
});

describe('elapsedSeconds', () => {
  it('clamps at zero', () => {
    expect(elapsedSeconds(1000, 5000)).toBe(4);
    expect(elapsedSeconds(5000, 1000)).toBe(0);
  });
});
