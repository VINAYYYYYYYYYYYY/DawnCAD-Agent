/**
 * Every user-visible value goes through this module (SPEC §3.10).
 *
 * A value the backend did not report is always the em dash `—`. No function
 * here invents, estimates or substitutes zero.
 */

import { localTime } from './time';

export const EM_DASH = '—';

export interface UsageLike {
  input_tokens: number | null;
  output_tokens: number | null;
}

export type CheckValueLike = boolean | number | readonly [number, number] | null;

export type CheckStatus = 'passed' | 'failed' | 'not_reported';

function finite(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Insert thousands separators without depending on the host locale. */
export function groupDigits(value: number): string {
  if (!Number.isFinite(value)) return EM_DASH;
  const rounded = Math.round(value);
  const negative = rounded < 0;
  const digits = Math.abs(rounded).toString();
  let grouped = '';
  for (let index = 0; index < digits.length; index += 1) {
    if (index > 0 && (digits.length - index) % 3 === 0) grouped += ',';
    grouped += digits[index];
  }
  return negative ? `-${grouped}` : grouped;
}

/** A whole count with separators. */
export function formatCount(value: number | null | undefined): string {
  return finite(value) ? groupDigits(value) : EM_DASH;
}

/** A fixed-point number with no thousands separators (dimensions). */
export function formatNumber(value: number | null | undefined, places = 2): string {
  if (!finite(value)) return EM_DASH;
  const text = value.toFixed(places);
  return text === `-${(0).toFixed(places)}` ? (0).toFixed(places) : text;
}

/** `60.00 mm`. */
export function formatDimension(value: number | null | undefined): string {
  return finite(value) ? `${formatNumber(value)} mm` : EM_DASH;
}

/** `60.00 × 45.00 × 40.00 mm`. */
export function formatDimensions(
  value: readonly [number, number, number] | null | undefined,
): string {
  if (!value || value.length !== 3) return EM_DASH;
  const [x, y, z] = value;
  if (!finite(x) || !finite(y) || !finite(z)) return EM_DASH;
  return `${formatNumber(x)} × ${formatNumber(y)} × ${formatNumber(z)} mm`;
}

/** The size of a reported envelope, or null when it is absent. */
export function boundsSize(
  bounds: { min: readonly [number, number, number]; max: readonly [number, number, number] } | null | undefined,
): [number, number, number] | null {
  if (!bounds) return null;
  const [minX, minY, minZ] = bounds.min;
  const [maxX, maxY, maxZ] = bounds.max;
  if (![minX, minY, minZ, maxX, maxY, maxZ].every((value) => Number.isFinite(value))) return null;
  return [maxX - minX, maxY - minY, maxZ - minZ];
}

/** `⌀10.00`. */
export function formatDiameter(value: number | null | undefined): string {
  return finite(value) ? `⌀${formatNumber(value)}` : EM_DASH;
}

/** `A–A` with an en dash. */
export function formatSection(first: string, second: string): string {
  if (!first || !second) return EM_DASH;
  return `${first}–${second}`;
}

/** `XY`, `XZ`, `YZ`; anything else is missing. */
export function formatPlane(plane: string | null | undefined): string {
  if (plane === 'XY' || plane === 'XZ' || plane === 'YZ') return plane;
  return EM_DASH;
}

/**
 * Bytes: grouped bytes under 1 MiB, `1.4 MiB` above. Both are derived from
 * the reported count only.
 */
export function formatBytes(value: number | null | undefined): string {
  if (!finite(value) || value < 0) return EM_DASH;
  if (value < 1_048_576) return `${groupDigits(value)} bytes`;
  return `${(value / 1_048_576).toFixed(1)} MiB`;
}

/**
 * Durations: `42 ms` below 100 ms, `1.2 s` below 10 s, `42 s` below a minute,
 * then `m:ss`.
 */
export function formatDuration(ms: number | null | undefined): string {
  if (!finite(ms) || ms < 0) return EM_DASH;
  if (ms < 100) return `${Math.round(ms)} ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  return formatTimer(ms);
}

/** `0:42`: elapsed time of a running turn. */
export function formatTimer(ms: number | null | undefined): string {
  if (!finite(ms) || ms < 0) return EM_DASH;
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** `1,284 in · 96 out`; a side the provider did not report is `—`. */
export function formatUsage(usage: UsageLike | null | undefined): string {
  if (!usage) return EM_DASH;
  const input = finite(usage.input_tokens) ? groupDigits(usage.input_tokens) : EM_DASH;
  const output = finite(usage.output_tokens) ? groupDigits(usage.output_tokens) : EM_DASH;
  if (input === EM_DASH && output === EM_DASH) return EM_DASH;
  return `${input} in · ${output} out`;
}

/** `FreeCAD 1.1.4`; for a labelled row that already says “Measured by”. */
export function measuredByValue(
  provider: string | null | undefined,
  version: string | null | undefined,
): string {
  if (!provider) return EM_DASH;
  return version ? `${provider} ${version}` : provider;
}

/** `measured by FreeCAD 1.1.4`; the version is omitted when not reported. */
export function formatMeasuredBy(
  provider: string | null | undefined,
  version: string | null | undefined,
): string {
  if (!provider) return EM_DASH;
  return `measured by ${measuredByValue(provider, version)}`;
}

/** `anthropic · claude-sonnet-4-5`; only the parts the backend reported. */
export function formatProviderModel(
  provider: string | null | undefined,
  model: string | null | undefined,
): string {
  const facts = [provider, model].filter((value): value is string => Boolean(value));
  return facts.length > 0 ? facts.join(' · ') : EM_DASH;
}

/** Join facts with the `·` separator, skipping missing ones. */
export function formatFacts(facts: readonly (string | null | undefined)[]): string {
  const present = facts.filter((value): value is string => Boolean(value));
  return present.length > 0 ? present.join(' · ') : EM_DASH;
}

/** One check's expected or measured value, with its unit. */
export function formatCheckValue(
  value: CheckValueLike | undefined,
  unit: string | null | undefined,
): string {
  if (value === null || value === undefined) return EM_DASH;
  const suffix = unit ? ` ${unit}` : '';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number') {
    if (!finite(value)) return EM_DASH;
    const text = Number.isInteger(value) ? groupDigits(value) : formatNumber(value);
    return `${text}${suffix}`;
  }
  const [low, high] = value;
  if (!finite(low) || !finite(high)) return EM_DASH;
  return `${formatNumber(low)}–${formatNumber(high)}${suffix}`;
}

/**
 * `5/5 checks`. `not_reported` never counts as a failure (SPEC §1 rule 2).
 */
export function formatChecksSummary(
  checks: readonly { status: CheckStatus }[] | null | undefined,
): string {
  if (!checks || checks.length === 0) return EM_DASH;
  const passed = checks.filter((check) => check.status === 'passed').length;
  return `${passed}/${checks.length} checks`;
}

/** The number of checks that a build actually failed. */
export function failedCheckCount(
  checks: readonly { status: CheckStatus }[] | null | undefined,
): number {
  if (!checks) return 0;
  return checks.filter((check) => check.status === 'failed').length;
}

/** The number of checks the provider did not report. */
export function notReportedCheckCount(
  checks: readonly { status: CheckStatus }[] | null | undefined,
): number {
  if (!checks) return 0;
  return checks.filter((check) => check.status === 'not_reported').length;
}

/** `passed`, `failed`, `not reported`. */
export function formatCheckStatus(status: CheckStatus | null | undefined): string {
  if (status === 'passed') return 'passed';
  if (status === 'failed') return 'failed';
  if (status === 'not_reported') return 'not reported';
  return EM_DASH;
}

/** `14:32`, local time. */
export function formatTimestamp(iso: string | null | undefined): string {
  return localTime(iso) ?? EM_DASH;
}

/** A short digest: first 8 characters, mono-ready. */
export function formatDigest(value: string | null | undefined): string {
  if (!value) return EM_DASH;
  return value.slice(0, 8);
}

/** `1 build`, `3 builds`. */
export function pluralize(count: number, singular: string, plural: string): string {
  return count === 1 ? singular : plural;
}

/** Cut a prose string at `max` characters, with a single ellipsis. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return '…';
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

/** A value that is present but empty is still missing. */
export function orDash(value: string | null | undefined): string {
  return value && value.trim().length > 0 ? value : EM_DASH;
}
