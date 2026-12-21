import { Check, Compass, Send } from 'lucide-react';
import { useId, useMemo, useState } from 'react';

import type {
  ChoiceOption,
  ClarificationDiagram,
  ClarificationQuestion,
  ClarificationSpec,
  ShaftSection,
  ShaftShoulder,
} from '../../api/types';
import { useChatTurns } from '../../state/chatTurns';
import { useConversations } from '../../state/conversations';
import { Button } from '../shared/Button';
import { toastError } from '../shared/Toast';

export interface ClarificationKeyProps {
  conversationId: string;
  messageId: string;
  spec: ClarificationSpec;
  resolved?: boolean | undefined;
}

type LengthMap = Record<string, number>;
type SingleMap = Record<string, string>;
type MultiMap = Record<string, string[]>;
type ParamMap = Record<string, number>;
type NumberMap = Record<string, string>;

function fmtNum(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function initialLengths(spec: ClarificationSpec): LengthMap {
  const map: LengthMap = {};
  for (const q of spec.questions) {
    if (q.kind === 'split_length') {
      const equal = Math.max(1, Math.round(q.total_mm / Math.max(1, q.fields.length)));
      for (const f of q.fields) {
        map[f.key] = f.value ?? f.suggested ?? equal;
      }
    }
  }
  if (spec.diagram.kind === 'stepped_shaft') {
    for (const s of spec.diagram.sections) {
      if (map[s.id] === undefined) {
        map[s.id] = s.length_mm ?? s.suggested_mm ?? 30;
      }
    }
  }
  return map;
}

function initialSingles(spec: ClarificationSpec): SingleMap {
  const map: SingleMap = {};
  for (const q of spec.questions) {
    if (q.kind === 'single_choice' && q.options.length > 0) {
      const pick = q.options.find((o) => o.recommended) ?? q.options[0]!;
      map[q.id] = pick.id;
    }
  }
  return map;
}

function initialMultis(spec: ClarificationSpec): MultiMap {
  const map: MultiMap = {};
  for (const q of spec.questions) {
    if (q.kind === 'multi_choice') {
      const defaults = q.options.filter((o) => o.recommended).map((o) => o.id);
      map[q.id] = defaults.length > 0 ? defaults : q.options.map((o) => o.id);
    }
  }
  return map;
}

function initialParams(spec: ClarificationSpec): ParamMap {
  const map: ParamMap = {};
  for (const q of spec.questions) {
    if (q.kind === 'single_choice') {
      for (const opt of q.options) {
        for (const p of opt.params ?? []) {
          map[`${q.id}:${opt.id}:${p.key}`] = p.default_value;
        }
      }
    }
  }
  return map;
}

function initialNumbers(spec: ClarificationSpec): NumberMap {
  const map: NumberMap = {};
  for (const q of spec.questions) {
    if (q.kind === 'number_field') {
      map[q.id] = q.suggested !== undefined ? fmtNum(q.suggested) : '';
    }
  }
  return map;
}

function activeVisualOption(
  questions: readonly ClarificationQuestion[],
  singles: SingleMap,
): { questionId: string; option: ChoiceOption } | null {
  for (const q of questions) {
    if (q.kind !== 'single_choice') continue;
    const picked = q.options.find((o) => o.id === singles[q.id]);
    if (picked?.visual) return { questionId: q.id, option: picked };
  }
  return null;
}

function selectedMultiSet(questions: readonly ClarificationQuestion[], multis: MultiMap): Set<string> {
  const out = new Set<string>();
  for (const q of questions) {
    if (q.kind === 'multi_choice') {
      for (const id of multis[q.id] ?? []) out.add(id);
    }
  }
  return out;
}

function ShaftDiagram({
  sections,
  shoulders,
  totalLength,
  lengths,
  hoverId,
  inspectShoulder,
  onHover,
  onInspectShoulder,
  reliefVisual,
  reliefWidth,
  reliefDepth,
  activeShoulders,
}: {
  sections: readonly ShaftSection[];
  shoulders: readonly ShaftShoulder[];
  totalLength: number | undefined;
  lengths: LengthMap;
  hoverId: string | null;
  inspectShoulder: string | null;
  onHover(id: string | null): void;
  onInspectShoulder(id: string): void;
  reliefVisual: string | null;
  reliefWidth: number;
  reliefDepth: number;
  activeShoulders: Set<string>;
}) {
  const uid = useId().replace(/:/g, '');
  const hatchId = `vk-hatch-${uid}`;
  const arrowId = `vk-arr-${uid}`;
  const arrowAccentId = `vk-arr-acc-${uid}`;

  const x0 = 42;
  const drawW = 476;
  const cy = 104;
  const secLengths = sections.map((s) => Math.max(1, lengths[s.id] ?? s.length_mm ?? s.suggested_mm ?? 30));
  const sum = secLengths.reduce((acc, v) => acc + v, 0);
  const scaleX = drawW / Math.max(1, sum);
  const maxDia = Math.max(1, ...sections.map((s) => s.diameter_mm));
  const maxRadiusPx = 38;
  const scaleR = maxRadiusPx / (maxDia / 2);

  let cursor = x0;
  const placed = sections.map((s, idx) => {
    const len = secLengths[idx]!;
    const w = len * scaleX;
    const r = Math.max(10, (s.diameter_mm / 2) * scaleR);
    const x = cursor;
    cursor += w;
    return { section: s, len, x, w, r };
  });

  const targetTotal = totalLength ?? sum;
  const sumOk = Math.abs(sum - targetTotal) < 0.05;

  return (
    <svg
      className="visual-key__svg"
      viewBox="0 0 560 212"
      role="img"
      aria-label="Stepped shaft longitudinal schematic key"
    >
      <defs>
        <pattern id={hatchId} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="8" className="visual-key__hatch-line" />
        </pattern>
        <marker id={arrowId} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M0,1 L7,4 L0,7 Z" className="visual-key__arrow" />
        </marker>
        <marker id={arrowAccentId} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M0,1 L7,4 L0,7 Z" className="visual-key__arrow--active" />
        </marker>
      </defs>

      {/* Centerline */}
      <line
        x1={x0 - 16}
        y1={cy}
        x2={x0 + drawW + 16}
        y2={cy}
        className="visual-key__centerline"
      />

      {/* Shaft segments */}
      {placed.map(({ section, len, x, w, r }) => {
        const active = hoverId === section.id;
        const midX = x + w / 2;
        const dimY = 34;
        return (
          <g
            key={section.id}
            className="visual-key__seg"
            data-active={active ? 'true' : undefined}
            onMouseEnter={() => onHover(section.id)}
            onMouseLeave={() => onHover(null)}
          >
            <rect
              x={x}
              y={cy - r}
              width={Math.max(2, w)}
              height={r * 2}
              className="visual-key__body"
            />
            <rect
              x={x}
              y={cy - r}
              width={Math.max(2, w)}
              height={r * 2}
              fill={`url(#${hatchId})`}
              className="visual-key__hatch"
            />
            {w > 42 ? (
              <text x={midX} y={cy + 4} textAnchor="middle" className="visual-key__dia-label">
                Ø{fmtNum(section.diameter_mm)}
              </text>
            ) : null}
            <line x1={x} y1={cy - r - 4} x2={x} y2={dimY - 5} className="visual-key__witness" />
            <line x1={x + w} y1={cy - r - 4} x2={x + w} y2={dimY - 5} className="visual-key__witness" />
            {w > 18 ? (
              <line
                x1={x + 2}
                y1={dimY}
                x2={x + w - 2}
                y2={dimY}
                className={active ? 'visual-key__dim-line visual-key__dim-line--active' : 'visual-key__dim-line'}
                markerStart={`url(#${active ? arrowAccentId : arrowId})`}
                markerEnd={`url(#${active ? arrowAccentId : arrowId})`}
              />
            ) : null}
            <text x={midX} y={dimY - 8} textAnchor="middle" className="visual-key__dim-text">
              {section.id}={fmtNum(len)}
            </text>
          </g>
        );
      })}

      {/* Shoulders & relief callouts */}
      {shoulders.map((sh) => {
        const leftIdx = placed.findIndex((p) => p.section.id === sh.between[0]);
        const rightIdx = placed.findIndex((p) => p.section.id === sh.between[1]);
        if (leftIdx < 0 || rightIdx < 0) return null;
        const left = placed[leftIdx]!;
        const right = placed[rightIdx]!;
        const xCorner = left.x + left.w;
        const smallerLeft = left.section.diameter_mm <= right.section.diameter_mm;
        const smallR = smallerLeft ? left.r : right.r;
        const enabled = activeShoulders.size === 0 || activeShoulders.has(sh.id);
        const selected = inspectShoulder === sh.id;
        const gw = Math.min(10, Math.max(4, reliefWidth * scaleX * 1.4));
        const gd = Math.min(6, Math.max(2.5, reliefDepth * scaleR * 1.2));
        const rx = smallerLeft ? xCorner - gw : xCorner;
        const badgeY = cy + maxRadiusPx + 8;

        return (
          <g
            key={sh.id}
            className="visual-key__shoulder"
            data-selected={selected ? 'true' : undefined}
            onClick={() => onInspectShoulder(sh.id)}
          >
            {enabled && reliefVisual === 'undercut_groove' ? (
              <>
                <rect x={rx} y={cy - smallR} width={gw} height={gd} className="visual-key__groove" />
                <rect x={rx} y={cy + smallR - gd} width={gw} height={gd} className="visual-key__groove" />
              </>
            ) : null}
            {enabled && reliefVisual === 'relief_step' ? (
              <rect
                x={rx}
                y={cy - (smallR + 3.5)}
                width={gw}
                height={(smallR + 3.5) * 2}
                className="visual-key__step"
              />
            ) : null}
            <circle cx={xCorner} cy={cy - smallR} r={8.5} className="visual-key__pin-ring" />
            <line x1={xCorner} y1={cy + smallR + 2} x2={xCorner} y2={badgeY} className="visual-key__pin-stem" />
            <rect x={xCorner - 14} y={badgeY} width={28} height={18} rx={4} className="visual-key__pin-box" />
            <text x={xCorner} y={badgeY + 13} textAnchor="middle" className="visual-key__pin-text">
              {sh.id}
            </text>
          </g>
        );
      })}

      {/* Overall dimension */}
      <line x1={x0} y1={cy + (placed[0]?.r ?? 14) + 5} x2={x0} y2={202} className="visual-key__witness" />
      <line x1={x0 + drawW} y1={cy + (placed[placed.length - 1]?.r ?? 14) + 5} x2={x0 + drawW} y2={202} className="visual-key__witness" />
      <line
        x1={x0 + 2}
        y1={198}
        x2={x0 + drawW - 2}
        y2={198}
        className={sumOk ? 'visual-key__dim-line' : 'visual-key__dim-line visual-key__dim-line--error'}
        markerStart={`url(#${arrowId})`}
        markerEnd={`url(#${arrowId})`}
      />
      <text
        x={x0 + drawW / 2}
        y={192}
        textAnchor="middle"
        className={sumOk ? 'visual-key__total-text' : 'visual-key__total-text visual-key__total-text--error'}
      >
        Overall {fmtNum(sum)} mm{totalLength ? ` (target ${fmtNum(totalLength)} mm)` : ''}
      </text>
    </svg>
  );
}

function ShoulderDetailInset({
  shoulder,
  sections,
  reliefVisual,
  enabled,
  reliefWidth,
  reliefDepth,
}: {
  shoulder: ShaftShoulder;
  sections: readonly ShaftSection[];
  reliefVisual: string;
  enabled: boolean;
  reliefWidth: number;
  reliefDepth: number;
}) {
  const sA = sections.find((s) => s.id === shoulder.between[0]);
  const sB = sections.find((s) => s.id === shoulder.between[1]);
  const d1 = sA?.diameter_mm ?? 12;
  const d2 = sB?.diameter_mm ?? 20;
  const smallDia = Math.min(d1, d2);
  const bigDia = Math.max(d1, d2);
  const grooveDia = Math.max(0.5, smallDia - 2 * reliefDepth);

  const ySmall = 104;
  const yBig = 44;
  const xWall = 132;
  const xLeft = 18;
  const xRight = 204;
  const yBot = 152;
  const gw = 34;
  const gd = 20;

  let path = `M ${xLeft} ${yBot} L ${xLeft} ${ySmall} L ${xWall} ${ySmall} L ${xWall} ${yBig} L ${xRight} ${yBig} L ${xRight} ${yBot} Z`;
  if (enabled && reliefVisual === 'undercut_groove') {
    path = `M ${xLeft} ${yBot} L ${xLeft} ${ySmall} L ${xWall - gw} ${ySmall} L ${xWall - gw} ${ySmall + gd} L ${xWall} ${ySmall + gd} L ${xWall} ${yBig} L ${xRight} ${yBig} L ${xRight} ${yBot} Z`;
  } else if (enabled && reliefVisual === 'relief_step') {
    path = `M ${xLeft} ${yBot} L ${xLeft} ${ySmall} L ${xWall - 30} ${ySmall} L ${xWall - 30} ${ySmall - 22} L ${xWall} ${ySmall - 22} L ${xWall} ${yBig} L ${xRight} ${yBig} L ${xRight} ${yBot} Z`;
  }

  return (
    <div className="visual-key__detail">
      <div className="visual-key__detail-head">
        <span className="mono">
          Detail {shoulder.id} · {shoulder.label}
        </span>
      </div>
      <svg className="visual-key__detail-svg" viewBox="0 0 220 166" role="img" aria-label={`Detail view of ${shoulder.id}`}>
        <path d={path} className="visual-key__body" />
        <rect x={xWall - 58} y={yBig + 5} width={56} height={ySmall - yBig - 9} className="visual-key__ghost" />
        <text x={xWall - 53} y={yBig + 19} className="visual-key__ghost-text">
          mating
        </text>
        {enabled && reliefVisual === 'undercut_groove' ? (
          <>
            <path
              d={`M ${xWall - gw} ${ySmall} L ${xWall - gw} ${ySmall + gd} L ${xWall} ${ySmall + gd}`}
              className="visual-key__detail-accent"
            />
            <text x={20} y={24} className="visual-key__detail-callout">
              Groove Ø{fmtNum(grooveDia)} mm
            </text>
            <text x={xWall - gw / 2} y={ySmall + gd + 16} textAnchor="middle" className="visual-key__detail-callout">
              w={fmtNum(reliefWidth)} d={fmtNum(reliefDepth)}
            </text>
          </>
        ) : enabled && reliefVisual === 'relief_step' ? (
          <>
            <path
              d={`M ${xWall - 30} ${ySmall} L ${xWall - 30} ${ySmall - 22} L ${xWall} ${ySmall - 22}`}
              className="visual-key__detail-accent"
            />
            <text x={20} y={24} className="visual-key__detail-callout">
              {fmtNum(reliefWidth)} mm relief step
            </text>
          </>
        ) : (
          <>
            <circle cx={xWall} cy={ySmall} r={5} className="visual-key__detail-warn" />
            <text x={20} y={24} className="visual-key__detail-callout">
              Sharp 90° corner
            </text>
          </>
        )}
        <text x={xLeft + 4} y={yBot - 6} className="visual-key__ghost-text">
          Ø{fmtNum(smallDia)}
        </text>
        <text x={xRight - 4} y={yBot - 6} textAnchor="end" className="visual-key__ghost-text">
          Ø{fmtNum(bigDia)}
        </text>
      </svg>
    </div>
  );
}

function PlateBracketDiagram({
  width,
  height,
  depth,
  thickness,
  numbers,
  hoverId,
}: {
  width?: number | undefined;
  height?: number | undefined;
  depth?: number | undefined;
  thickness?: number | undefined;
  numbers: NumberMap;
  hoverId: string | null;
}) {
  const wVal = numbers['width_mm'] || (width ? fmtNum(width) : 'W?');
  const hVal = numbers['height_mm'] || (height ? fmtNum(height) : 'H?');
  const tVal = numbers['wall_thickness_mm'] || numbers['thickness_mm'] || (thickness ? fmtNum(thickness) : 't?');
  const dVal = numbers['depth_mm'] || (depth ? fmtNum(depth) : 'D?');

  return (
    <svg className="visual-key__svg" viewBox="0 0 380 156" role="img" aria-label="L-bracket schematic key">
      <path
        d="M 70 28 L 96 28 L 96 106 L 236 106 L 236 130 L 70 130 Z"
        className="visual-key__body"
      />
      <text x={153} y={148} textAnchor="middle" className={hoverId?.includes('width') ? 'visual-key__detail-callout' : 'visual-key__dim-text'}>
        W = {wVal} · D = {dVal}
      </text>
      <text x={44} y={82} textAnchor="middle" className={hoverId?.includes('height') ? 'visual-key__detail-callout' : 'visual-key__dim-text'}>
        H = {hVal}
      </text>
      <text x={118} y={64} className={hoverId?.includes('wall') || hoverId?.includes('thick') ? 'visual-key__detail-callout' : 'visual-key__dim-text'}>
        t = {tVal}
      </text>
    </svg>
  );
}

function Profile2dDiagram({
  plane,
  points,
  callouts,
  hoverId,
}: {
  plane: string;
  points: readonly [number, number][];
  callouts: readonly { id: string; label: string; x: number; y: number }[];
  hoverId: string | null;
}) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const pad = 26;
  const W = 380;
  const H = 160;
  const scale = Math.min((W - pad * 2) / spanX, (H - pad * 2) / spanY);
  const tx = (x: number) => pad + (x - minX) * scale;
  const ty = (y: number) => H - pad - (y - minY) * scale;
  const poly = points.map(([x, y]) => `${tx(x).toFixed(1)},${ty(y).toFixed(1)}`).join(' ');

  return (
    <svg className="visual-key__svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`2D schematic key on ${plane}`}>
      <polygon points={poly} className="visual-key__body" />
      <text x={12} y={18} className="visual-key__ghost-text">
        Plane {plane}
      </text>
      {callouts.map((c) => {
        const cx = tx(c.x);
        const cy = ty(c.y);
        const active = hoverId === c.id;
        return (
          <g key={c.id} className="visual-key__shoulder" data-selected={active ? 'true' : undefined}>
            <circle cx={cx} cy={cy} r={6} className="visual-key__pin-ring" />
            <text x={cx + 10} y={cy + 4} className="visual-key__detail-callout">
              {c.id}: {c.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/**
 * Interactive engineering schematic key attached to a clarifying assistant
 * reply. Explicitly marked NOT BUILT; clicking Confirm & Build submits a
 * plain-English auditable turn through the normal chat pipeline.
 */
export function ClarificationKey({
  conversationId,
  messageId,
  spec,
  resolved = false,
}: ClarificationKeyProps) {
  const [lengths, setLengths] = useState<LengthMap>(() => initialLengths(spec));
  const [autoBalance, setAutoBalance] = useState(true);
  const [singles, setSingles] = useState<SingleMap>(() => initialSingles(spec));
  const [multis, setMultis] = useState<MultiMap>(() => initialMultis(spec));
  const [params, setParams] = useState<ParamMap>(() => initialParams(spec));
  const [numbers, setNumbers] = useState<NumberMap>(() => initialNumbers(spec));
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [inspectShoulder, setInspectShoulder] = useState<string | null>(() =>
    spec.diagram.kind === 'stepped_shaft' ? spec.diagram.shoulders[0]?.id ?? null : null,
  );
  const [busy, setBusy] = useState(false);

  const sending = useChatTurns((state) => state.activeConversationId === conversationId);

  const visualChoice = useMemo(
    () => activeVisualOption(spec.questions, singles),
    [spec.questions, singles],
  );
  const activeShoulders = useMemo(
    () => selectedMultiSet(spec.questions, multis),
    [spec.questions, multis],
  );

  const reliefWidth = useMemo(() => {
    if (!visualChoice) return 1.0;
    const key = `${visualChoice.questionId}:${visualChoice.option.id}:w`;
    return params[key] ?? 1.0;
  }, [visualChoice, params]);

  const reliefDepth = useMemo(() => {
    if (!visualChoice) return 0.5;
    const key = `${visualChoice.questionId}:${visualChoice.option.id}:d`;
    return params[key] ?? 0.5;
  }, [visualChoice, params]);

  const validationError = useMemo(() => {
    for (const q of spec.questions) {
      if (q.kind === 'split_length') {
        const vals = q.fields.map((f) => lengths[f.key] ?? 0);
        if (vals.some((v) => !Number.isFinite(v) || v <= 0)) {
          return `${q.label}: every segment must be > 0 mm`;
        }
        const sum = vals.reduce((a, b) => a + b, 0);
        if (Math.abs(sum - q.total_mm) > 0.05) {
          return `${q.label}: total is ${fmtNum(sum)} mm (expected ${fmtNum(q.total_mm)} mm)`;
        }
      }
      if (q.kind === 'number_field') {
        const raw = (numbers[q.id] ?? '').trim();
        const parsed = Number(raw);
        if (!raw || !Number.isFinite(parsed) || parsed <= 0) {
          return `Enter a positive value for ${q.label}`;
        }
      }
    }
    return null;
  }, [spec.questions, lengths, numbers]);

  const composedReply = useMemo(() => {
    const parts: string[] = [];
    for (const q of spec.questions) {
      if (q.kind === 'split_length') {
        const segText = q.fields
          .map((f) => `${f.key} = ${fmtNum(lengths[f.key] ?? 0)} mm (${f.label})`)
          .join(', ');
        parts.push(`Use segment lengths ${segText} for ${fmtNum(q.total_mm)} mm overall.`);
      } else if (q.kind === 'single_choice') {
        const picked = q.options.find((o) => o.id === singles[q.id]);
        if (picked) {
          const pList = (picked.params ?? [])
            .map((p) => {
              const val = params[`${q.id}:${picked.id}:${p.key}`] ?? p.default_value;
              return `${p.label} ${fmtNum(val)} ${p.unit}`;
            })
            .join(', ');
          parts.push(`${q.label}: ${picked.label}${pList ? ` (${pList})` : ''}.`);
        }
      } else if (q.kind === 'multi_choice') {
        const chosen = q.options.filter((o) => (multis[q.id] ?? []).includes(o.id));
        if (chosen.length > 0) {
          parts.push(`${q.label}: ${chosen.map((o) => o.label).join(' and ')}.`);
        } else {
          parts.push(`${q.label}: none.`);
        }
      } else if (q.kind === 'number_field') {
        const raw = (numbers[q.id] ?? '').trim();
        if (raw) {
          parts.push(`${q.label}: ${raw} ${q.unit}.`);
        }
      }
    }
    return parts.join(' ');
  }, [spec.questions, lengths, singles, multis, params, numbers]);

  function updateSplitLength(q: Extract<ClarificationQuestion, { kind: 'split_length' }>, key: string, raw: string) {
    const val = Math.max(0, Number(raw) || 0);
    setLengths((prev) => {
      const next = { ...prev, [key]: val };
      const last = q.fields[q.fields.length - 1];
      if (autoBalance && last && last.key !== key) {
        const othersSum = q.fields
          .slice(0, -1)
          .reduce((acc, f) => acc + (next[f.key] ?? 0), 0);
        next[last.key] = Math.max(0, Math.round((q.total_mm - othersSum) * 100) / 100);
      }
      return next;
    });
  }

  function applySuggested(q: Extract<ClarificationQuestion, { kind: 'split_length' }>) {
    setLengths((prev) => {
      const next = { ...prev };
      for (const f of q.fields) {
        if (f.suggested !== undefined) next[f.key] = f.suggested;
      }
      return next;
    });
  }

  function toggleMulti(questionId: string, optionId: string) {
    setMultis((prev) => {
      const current = prev[questionId] ?? [];
      const exists = current.includes(optionId);
      const next = exists ? current.filter((id) => id !== optionId) : [...current, optionId];
      if (!exists && spec.diagram.kind === 'stepped_shaft') {
        if (spec.diagram.shoulders.some((s) => s.id === optionId)) {
          setInspectShoulder(optionId);
        }
      }
      return { ...prev, [questionId]: next };
    });
  }

  async function handleConfirm() {
    if (validationError || !composedReply.trim()) return;
    setBusy(true);
    try {
      useConversations.getState().markClarificationResolved(conversationId, messageId);
      await useChatTurns.getState().sendTurn(conversationId, composedReply);
    } catch (error) {
      toastError('Could not send confirmation', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  const diagram: ClarificationDiagram = spec.diagram;
  const activeShoulderObj =
    diagram.kind === 'stepped_shaft'
      ? diagram.shoulders.find((s) => s.id === inspectShoulder) ?? diagram.shoulders[0] ?? null
      : null;

  return (
    <section className="visual-key" aria-label={spec.title} data-resolved={resolved ? 'true' : undefined}>
      <header className="visual-key__head">
        <div className="visual-key__title-row">
          <span className="visual-key__badge">
            <Compass size={12} strokeWidth={1.75} aria-hidden="true" />
            SCHEMATIC KEY · NOT BUILT
          </span>
          <span className="visual-key__title">{spec.title}</span>
        </div>
        {resolved ? (
          <span className="visual-key__confirmed">
            <Check size={12} strokeWidth={2} aria-hidden="true" />
            Confirmed
          </span>
        ) : null}
      </header>

      {spec.summary ? <p className="visual-key__summary">{spec.summary}</p> : null}

      {diagram.kind !== 'options_only' ? (
        <div className="visual-key__stage" data-has-detail={activeShoulderObj && visualChoice ? 'true' : undefined}>
          <div className="visual-key__main-canvas">
            {diagram.kind === 'stepped_shaft' ? (
              <ShaftDiagram
                sections={diagram.sections}
                shoulders={diagram.shoulders}
                totalLength={diagram.total_length_mm}
                lengths={lengths}
                hoverId={hoverId}
                inspectShoulder={activeShoulderObj?.id ?? null}
                onHover={setHoverId}
                onInspectShoulder={setInspectShoulder}
                reliefVisual={visualChoice?.option.visual ?? null}
                reliefWidth={reliefWidth}
                reliefDepth={reliefDepth}
                activeShoulders={activeShoulders}
              />
            ) : null}
            {diagram.kind === 'plate_bracket' ? (
              <PlateBracketDiagram
                width={diagram.width_mm}
                height={diagram.height_mm}
                depth={diagram.depth_mm}
                thickness={diagram.thickness_mm}
                numbers={numbers}
                hoverId={hoverId}
              />
            ) : null}
            {diagram.kind === 'profile_2d' ? (
              <Profile2dDiagram
                plane={diagram.plane}
                points={diagram.points}
                callouts={diagram.callouts}
                hoverId={hoverId}
              />
            ) : null}
          </div>

          {diagram.kind === 'stepped_shaft' && activeShoulderObj && visualChoice?.option.visual ? (
            <ShoulderDetailInset
              shoulder={activeShoulderObj}
              sections={diagram.sections}
              reliefVisual={visualChoice.option.visual}
              enabled={activeShoulders.size === 0 || activeShoulders.has(activeShoulderObj.id)}
              reliefWidth={reliefWidth}
              reliefDepth={reliefDepth}
            />
          ) : null}
        </div>
      ) : null}

      <div className="visual-key__questions">
        {spec.questions.map((q) => {
          if (q.kind === 'split_length') {
            const sum = q.fields.reduce((acc, f) => acc + (lengths[f.key] ?? 0), 0);
            const ok = Math.abs(sum - q.total_mm) < 0.05 && q.fields.every((f) => (lengths[f.key] ?? 0) > 0);
            const hasSuggested = q.fields.some((f) => f.suggested !== undefined);
            return (
              <div key={q.id} className="visual-key__group">
                <div className="visual-key__group-head">
                  <span className="visual-key__group-label">{q.label}</span>
                  <div className="visual-key__group-meta">
                    <span className="visual-key__sum mono" data-valid={ok ? 'true' : 'false'}>
                      {fmtNum(sum)} / {fmtNum(q.total_mm)} mm {ok ? '✓' : ''}
                    </span>
                    <label className="visual-key__toggle">
                      <input
                        type="checkbox"
                        checked={autoBalance}
                        onChange={(e) => setAutoBalance(e.target.checked)}
                      />
                      Auto-solve last
                    </label>
                    {hasSuggested ? (
                      <button type="button" className="visual-key__link-btn" onClick={() => applySuggested(q)}>
                        Suggested
                      </button>
                    ) : null}
                  </div>
                </div>
                <div className="visual-key__split-grid">
                  {q.fields.map((f, idx) => {
                    const isLastLocked = autoBalance && idx === q.fields.length - 1;
                    return (
                      <label
                        key={f.key}
                        className="visual-key__field"
                        data-active={hoverId === f.key ? 'true' : undefined}
                        onMouseEnter={() => setHoverId(f.key)}
                        onMouseLeave={() => setHoverId(null)}
                      >
                        <span className="visual-key__field-top">
                          <span className="visual-key__field-key mono">{f.key}</span>
                          <span className="visual-key__field-sub">{f.label}</span>
                        </span>
                        <span className="visual-key__input-wrap">
                          <input
                            type="number"
                            min={0.5}
                            step={1}
                            value={lengths[f.key] ?? ''}
                            disabled={isLastLocked}
                            aria-label={`${f.key} ${f.label} length in mm`}
                            onChange={(e) => updateSplitLength(q, f.key, e.target.value)}
                          />
                          <span className="visual-key__unit mono">mm</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          }

          if (q.kind === 'single_choice') {
            const currentId = singles[q.id];
            const activeOpt = q.options.find((o) => o.id === currentId);
            return (
              <div key={q.id} className="visual-key__group">
                <div className="visual-key__group-head">
                  <span className="visual-key__group-label">{q.label}</span>
                </div>
                <div className="visual-key__choice-grid" role="radiogroup" aria-label={q.label}>
                  {q.options.map((opt) => {
                    const selected = opt.id === currentId;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className="visual-key__choice"
                        data-selected={selected ? 'true' : undefined}
                        onClick={() => setSingles((prev) => ({ ...prev, [q.id]: opt.id }))}
                      >
                        <span className="visual-key__choice-title">
                          {opt.label}
                          {opt.recommended ? <span className="visual-key__rec">Suggested</span> : null}
                        </span>
                        {opt.detail ? <span className="visual-key__choice-detail">{opt.detail}</span> : null}
                      </button>
                    );
                  })}
                </div>
                {activeOpt?.params && activeOpt.params.length > 0 ? (
                  <div className="visual-key__params">
                    {activeOpt.params.map((p) => {
                      const pKey = `${q.id}:${activeOpt.id}:${p.key}`;
                      return (
                        <label key={p.key} className="visual-key__param">
                          <span className="mono">{p.label}</span>
                          <input
                            type="number"
                            min={p.min ?? 0.1}
                            max={p.max ?? 100}
                            step={p.step ?? 0.1}
                            value={params[pKey] ?? p.default_value}
                            aria-label={`${p.label} in ${p.unit}`}
                            onChange={(e) =>
                              setParams((prev) => ({
                                ...prev,
                                [pKey]: Math.max(p.min ?? 0.05, Number(e.target.value) || p.default_value),
                              }))
                            }
                          />
                          <span className="visual-key__unit mono">{p.unit}</span>
                        </label>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          }

          if (q.kind === 'multi_choice') {
            const current = multis[q.id] ?? [];
            return (
              <div key={q.id} className="visual-key__group">
                <div className="visual-key__group-head">
                  <span className="visual-key__group-label">{q.label}</span>
                </div>
                <div className="visual-key__chips">
                  {q.options.map((opt) => {
                    const checked = current.includes(opt.id);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        className="visual-key__chip"
                        aria-pressed={checked}
                        data-selected={checked ? 'true' : undefined}
                        onClick={() => toggleMulti(q.id, opt.id)}
                      >
                        <span className="visual-key__chip-dot" aria-hidden="true" />
                        <span className="mono">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          }

          return (
            <div key={q.id} className="visual-key__group">
              <label
                className="visual-key__num-row"
                onMouseEnter={() => setHoverId(q.callout_id ?? q.id)}
                onMouseLeave={() => setHoverId(null)}
              >
                <span className="visual-key__group-label">{q.label}</span>
                <span className="visual-key__input-wrap">
                  <input
                    type="number"
                    min={q.min ?? 0.1}
                    max={q.max ?? 5000}
                    step="any"
                    placeholder={q.suggested !== undefined ? fmtNum(q.suggested) : 'Value'}
                    value={numbers[q.id] ?? ''}
                    aria-label={`${q.label} (${q.unit})`}
                    onChange={(e) => setNumbers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                  />
                  <span className="visual-key__unit mono">{q.unit}</span>
                </span>
              </label>
            </div>
          );
        })}
      </div>

      <footer className="visual-key__footer">
        <p className="visual-key__preview mono" title="Exact reply sent when you confirm">
          {validationError ?? composedReply}
        </p>
        <Button
          size="sm"
          variant="primary"
          leadingIcon={<Send size={13} strokeWidth={1.75} aria-hidden="true" />}
          disabled={busy || sending || Boolean(validationError)}
          onClick={() => void handleConfirm()}
        >
          {resolved ? 'Send updated' : 'Confirm & Build'}
        </Button>
      </footer>
    </section>
  );
}
