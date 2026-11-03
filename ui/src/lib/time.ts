/** Time helpers shared by the shell, the stores and `format.ts`. */

export type DayBucket = 'today' | 'yesterday' | 'previous7' | 'earlier';

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/** Parse an ISO timestamp, returning null instead of an Invalid Date. */
export function parseIso(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The current instant as an ISO string. */
export function nowIso(): string {
  return new Date().toISOString();
}

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** The sidebar bucket of a timestamp in local time. */
export function dayBucket(iso: string | null | undefined, now: Date): DayBucket | null {
  const date = parseIso(iso);
  if (!date) return null;
  const day = startOfLocalDay(date);
  const today = startOfLocalDay(now);
  const dayMs = 86_400_000;
  if (day === today) return 'today';
  if (day === today - dayMs) return 'yesterday';
  if (day >= today - 6 * dayMs) return 'previous7';
  return 'earlier';
}

/** `14:32`, local time. */
export function localTime(iso: string | null | undefined): string | null {
  const date = parseIso(iso);
  if (!date) return null;
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** `3 Nov`, or `3 Nov 2025` when the year differs from `now`. */
export function localDate(iso: string | null | undefined, now: Date): string | null {
  const date = parseIso(iso);
  if (!date) return null;
  const month = MONTHS[date.getMonth()] ?? '—';
  const base = `${date.getDate()} ${month}`;
  return date.getFullYear() === now.getFullYear() ? base : `${base} ${date.getFullYear()}`;
}

/**
 * `just now`, `5 min ago`, `2 h ago`, `3 d ago`, then the local date. The value
 * is derived only from the stored timestamp; there is no invented activity.
 */
export function relativeTime(iso: string | null | undefined, now: Date): string {
  const date = parseIso(iso);
  if (!date) return '—';
  const seconds = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} d ago`;
  return localDate(iso, now) ?? '—';
}

/** Whole seconds between two instants, clamped at zero. */
export function elapsedSeconds(from: Date | number, now: Date | number): number {
  const start = typeof from === 'number' ? from : from.getTime();
  const end = typeof now === 'number' ? now : now.getTime();
  return Math.max(0, Math.floor((end - start) / 1000));
}
