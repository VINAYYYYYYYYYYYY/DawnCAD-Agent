/**
 * The engineering log: the journal read the way a mechanical engineer reads a
 * build record. One entry per build (part, engine, result, geometry, checks,
 * warnings, files, timing) and one per chat turn, newest first.
 *
 * Every number comes from the journal event the engine wrote; nothing is
 * derived that the event does not state. A value the event does not carry
 * stays `null` and is shown as "not reported".
 */
import type { JournalEvent } from '../../api/types';

export type BuildResult = 'verified' | 'not_verified' | 'refused' | 'cancelled' | 'running';

export interface LoggedCheck {
  id: string;
  label: string;
  status: 'passed' | 'failed' | 'not_reported';
  expected: unknown;
  measured: unknown;
  tolerance: number | null;
  unit: string | null;
}

export interface LoggedFile {
  kind: string;
  sizeBytes: number | null;
}

export interface BuildEntry {
  kind: 'build';
  key: string;
  designId: string;
  sequence: number;
  /** When the build was asked for (the design intent). */
  startedAt: string;
  label: string;
  engine: string | null;
  engineVersion: string | null;
  measuredBy: string | null;
  result: BuildResult;
  reason: string | null;
  cacheHit: boolean;
  durationMs: number | null;
  volumeMm3: number | null;
  areaMm2: number | null;
  massG: number | null;
  /** Width (X), depth (Y), height (Z) of the measured box in mm. */
  sizeMm: [number, number, number] | null;
  solids: number | null;
  checks: LoggedCheck[];
  warnings: string[];
  files: LoggedFile[];
  material: string | null;
  suggestions: { part: string; change: string; reason: string }[];
}

export interface LoggedCall {
  sequence: number;
  purpose: string;
  seconds: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  result: string | null;
}

export interface ChatEntry {
  kind: 'chat';
  calls: LoggedCall[];
  seconds: number | null;
  key: string;
  sequence: number;
  startedAt: string;
  model: string | null;
  provider: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  designRequested: boolean;
  designId: string | null;
  failure: string | null;
  editOf: string | null;
}

export type EngineeringEntry = BuildEntry | ChatEntry;

function obj(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(payload: Record<string, unknown> | null, key: string): string | null {
  const value = payload?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function num(payload: Record<string, unknown> | null, key: string): number | null {
  const value = payload?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function sizeOf(bounds: unknown): [number, number, number] | null {
  const box = obj(bounds);
  const min = box?.['min'];
  const max = box?.['max'];
  if (!Array.isArray(min) || !Array.isArray(max) || min.length !== 3 || max.length !== 3) return null;
  const size = [0, 1, 2].map((axis) => Number(max[axis]) - Number(min[axis]));
  return size.every(Number.isFinite) ? (size as [number, number, number]) : null;
}

function checksOf(value: unknown): LoggedCheck[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const check = obj(entry);
    if (!check) return [];
    const status = check['status'];
    return [
      {
        id: text(check, 'id') ?? 'check',
        label: text(check, 'label') ?? text(check, 'id') ?? 'Check',
        status:
          status === 'passed' || status === 'failed'
            ? status
            : check['passed'] === true
              ? 'passed'
              : check['passed'] === false
                ? 'failed'
                : 'not_reported',
        expected: check['expected'],
        measured: check['measured'],
        tolerance: num(check, 'tolerance'),
        unit: text(check, 'unit'),
      },
    ];
  });
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
}

function designIdOf(event: JournalEvent): string | null {
  return text(event.payload, 'design_id');
}

/** Derive the engineering log, newest first. */
export function deriveEngineeringLog(events: readonly JournalEvent[]): EngineeringEntry[] {
  const ordered = [...events].sort((a, b) => a.sequence - b.sequence);
  const builds = new Map<string, BuildEntry>();
  const open = new Map<string, string>();
  const entries: EngineeringEntry[] = [];
  const requestedAt = new Map<string, number>();
  const calls = new Map<string, LoggedCall[]>();

  const buildFor = (event: JournalEvent): BuildEntry | null => {
    const designId = designIdOf(event);
    if (!designId) return null;
    const key = open.get(designId);
    return key ? (builds.get(key) ?? null) : null;
  };

  for (const event of ordered) {
    const payload = event.payload;
    switch (event.event_type) {
      case 'design.intent': {
        const designId = designIdOf(event);
        if (!designId) break;
        const entry: BuildEntry = {
          kind: 'build',
          key: `build-${event.sequence}`,
          designId,
          sequence: event.sequence,
          startedAt: event.occurred_at,
          label: text(payload, 'label') ?? 'Untitled part',
          engine: text(payload, 'provider'),
          engineVersion: null,
          measuredBy: null,
          result: 'running',
          reason: null,
          cacheHit: payload?.['cache_hit'] === true,
          durationMs: null,
          volumeMm3: null,
          areaMm2: null,
          massG: null,
          sizeMm: null,
          solids: null,
          checks: [],
          warnings: [],
          files: [],
          material: text(payload, 'material'),
          suggestions: [],
        };
        builds.set(entry.key, entry);
        open.set(designId, entry.key);
        entries.push(entry);
        break;
      }
      case 'provider.build.requested': {
        const entry = buildFor(event);
        if (!entry) break;
        entry.engine = text(payload, 'provider') ?? entry.engine;
        entry.engineVersion = text(payload, 'provider_version');
        requestedAt.set(entry.key, Date.parse(event.occurred_at));
        break;
      }
      case 'provider.build.completed': {
        const entry = buildFor(event);
        if (!entry) break;
        const started = requestedAt.get(entry.key);
        const ended = Date.parse(event.occurred_at);
        if (started !== undefined && Number.isFinite(started) && Number.isFinite(ended)) {
          entry.durationMs = Math.max(0, ended - started);
        }
        entry.measuredBy = text(payload, 'measured_by');
        entry.warnings.push(...stringsOf(payload?.['warnings']));
        break;
      }
      case 'provider.build.failed':
      case 'design.rejected': {
        const entry = buildFor(event);
        if (!entry) break;
        entry.result = 'refused';
        entry.reason = text(payload, 'reason') ?? text(payload, 'message') ?? text(payload, 'code');
        break;
      }
      case 'design.cancelled': {
        const entry = buildFor(event);
        if (!entry) break;
        entry.result = 'cancelled';
        entry.reason = text(payload, 'reason');
        break;
      }
      case 'artifact.stored': {
        const entry = buildFor(event);
        if (!entry) break;
        const kind = text(payload, 'kind');
        if (kind) entry.files.push({ kind, sizeBytes: num(payload, 'size_bytes') ?? num(payload, 'bytes') });
        break;
      }
      case 'view.imported': {
        const entry = buildFor(event);
        if (!entry) break;
        entry.warnings.push(...stringsOf(payload?.['warnings']));
        break;
      }
      case 'design.measured': {
        const entry = buildFor(event);
        if (!entry) break;
        entry.volumeMm3 = num(payload, 'volume_mm3');
        entry.areaMm2 = num(payload, 'surface_area_mm2');
        entry.massG = num(payload, 'mass_g');
        entry.sizeMm = sizeOf(payload?.['bounds']);
        entry.solids = num(payload, 'solid_count');
        entry.measuredBy = text(payload, 'measured_by') ?? entry.measuredBy;
        break;
      }
      case 'design.checked': {
        const entry = buildFor(event);
        if (!entry) break;
        entry.checks = checksOf(payload?.['checks']);
        entry.warnings.push(...stringsOf(payload?.['warnings']));
        entry.result = payload?.['verified'] === true ? 'verified' : 'not_verified';
        break;
      }
      case 'design.suggestions': {
        const entry = buildFor(event);
        if (!entry || !Array.isArray(payload?.['suggestions'])) break;
        entry.suggestions = payload['suggestions'].flatMap((value: unknown) => {
          const row = obj(value);
          const part = text(row, 'part'); const change = text(row, 'change'); const reason = text(row, 'reason');
          return part && change && reason ? [{ part, change, reason }] : [];
        });
        break;
      }
      case 'provider.call': {
        const id = text(payload, 'turn_id');
        if (!id) break;
        const list = calls.get(id) ?? [];
        list.push({ sequence: event.sequence, purpose: text(payload, 'purpose') ?? 'call', seconds: num(payload, 'seconds'), inputTokens: num(payload, 'input_tokens'), outputTokens: num(payload, 'output_tokens'), reasoningTokens: num(payload, 'reasoning_tokens'), result: text(payload, 'result') });
        calls.set(id, list);
        break;
      }
      case 'chat.turn': {
        const usage = obj(payload?.['usage']);
        entries.push({
          kind: 'chat',
          calls: calls.get(text(payload, 'turn_id') ?? '') ?? [],
          seconds: num(payload, 'seconds'),
          key: `chat-${event.sequence}`,
          sequence: event.sequence,
          startedAt: event.occurred_at,
          model: text(payload, 'model'),
          provider: text(payload, 'provider'),
          inputTokens: num(usage, 'input_tokens'),
          outputTokens: num(usage, 'output_tokens'),
          designRequested: payload?.['design_requested'] === true,
          designId: designIdOf(event),
          failure: text(payload, 'failure'),
          editOf: text(payload, 'base_design_id'),
        });
        break;
      }
      default:
        break;
    }
  }
  return entries.sort((a, b) => b.sequence - a.sequence);
}

/** "12 345.678" with a thin space between thousands, as drawings print it. */
export function formatMm(value: number | null, digits = 1): string {
  if (value === null) return 'not reported';
  const fixed = Math.abs(value) >= 1000 ? value.toFixed(0) : value.toFixed(digits);
  const [whole, fraction] = fixed.split('.');
  const grouped = (whole ?? '').replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return fraction ? `${grouped}.${fraction}` : grouped;
}

export function formatBytes(value: number | null): string {
  if (value === null) return 'size not reported';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} kB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

/** A check value in plain units: booleans as yes/no, ranges as a..b. */
export function formatCheckValue(value: unknown, unit: string | null): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  const suffix = unit && unit !== 'bool' ? ` ${unit}` : '';
  if (typeof value === 'number') return `${formatMm(value, 3)}${suffix}`;
  if (Array.isArray(value) && value.length === 2 && value.every((item) => typeof item === 'number')) {
    return `${formatMm(value[0] as number, 3)} … ${formatMm(value[1] as number, 3)}${suffix}`;
  }
  return String(value);
}
