import { useEffect, useState } from 'react';
import { Activity as ActivityIcon, AlertTriangle, ArrowLeft, Check, ChevronRight, Circle, Clock3, Copy, Hammer, List, Move, RotateCcw, Ruler, X } from 'lucide-react';
import type { DesignResult, JournalEvent } from '../../api/types';
import { IconButton } from '../shared/IconButton';
import { describeFeature } from '../chat/WorkspaceControls';
import { deriveActivity, derivePartTraces, duration, turnId, type PartStep, type PartTrace } from './activity';
import '../../styles/activity.css';

const clock = (at: number) => `${Math.floor(at/60)}:${String(Math.floor(at%60)).padStart(2,'0')}`;
const STATUS: Record<PartTrace['status'], string> = { waiting: 'waiting', running: 'working', authored: 'authored', retrying: 'asking again', failed: 'failed' };
const STEP_ICON: Record<PartStep['kind'], typeof Circle> = { call: ActivityIcon, spare: Copy, accepted: Check, refused: AlertTriangle, failed: AlertTriangle, placed: Move, check: Ruler, rebuilt: RotateCcw, retry: RotateCcw };

/** The design a finished turn produced, from its chat.turn record. */
function turnDesign(events: readonly JournalEvent[], turn: string, designs: Record<string, DesignResult> | undefined): DesignResult | null {
  const end = events.findLast(e => e.event_type === 'chat.turn' && turnId(e) === turn);
  const id = typeof end?.payload?.design_id === 'string' ? end.payload.design_id : null;
  return id ? designs?.[id] ?? null : null;
}

/** The steps and placement a part was finally built with, read from the design's script. */
function builtPart(design: DesignResult | null, name: string): { steps: string[]; place: string | null } | null {
  const script = design?.script as { components?: { name?: string; steps?: Record<string, unknown>[] }[]; assembly?: Record<string, unknown>[] } | undefined;
  const component = script?.components?.find(c => c.name === name);
  if (!component?.steps) return null;
  const place = script?.assembly?.find(step => step.op === 'place' && step.component === name);
  const n = (key: string) => typeof place?.[key] === 'number' ? place[key] as number : 0;
  const turns = (['rx','ry','rz'] as const).filter(key => n(key) !== 0).map(key => `${n(key)}° about ${key[1]!.toUpperCase()}`);
  return { steps: component.steps.map(step => describeFeature(typeof step.op === 'string' ? step.op : 'step', step)), place: place ? `(${n('x')}, ${n('y')}, ${n('z')}) mm${turns.length ? `, turned ${turns.join(' then ')}` : ''}` : null };
}

function PartDetail({ trace, now, built, onBack }: { trace: PartTrace; now: number; built: ReturnType<typeof builtPart>; onBack(): void }) {
  return <section className="activity-part" aria-label={`Part ${trace.name}`}>
    <button className="activity-back" type="button" onClick={onBack}><ArrowLeft size={14} aria-hidden="true"/> All activity</button>
    <h3 className="activity-part__name">{trace.name} <span className={`activity-status activity-status--${trace.status}`}>{STATUS[trace.status]}</span></h3>
    <p className="activity-part__facts">{trace.calls} model {trace.calls === 1 ? 'call' : 'calls'} · {duration(trace.seconds)} of model time · {trace.input.toLocaleString('en-US')} tokens in · {trace.output.toLocaleString('en-US')} out{trace.reasoning ? ` (${trace.reasoning.toLocaleString('en-US')} reasoning)` : ''}</p>
    <p className="activity-part__note">Each call is a single request to the model with this part's spec and the plan, with no tools and no back-and-forth. Dawn CAD checks the answer, places the part and builds it.</p>
    <ol className="activity-list">{trace.steps.map(step => { const Icon = STEP_ICON[step.kind]; return <li className={`activity-row activity-row--${step.kind}`} key={`${step.sequence}-${step.text}`}><time className="activity-time">{clock(step.at)}</time><Icon size={14} aria-hidden="true" className={step.running ? 'activity-spinner' : undefined}/><span>{step.text}{step.running && step.started ? ` · ${duration(Math.max(0,(now-step.started)/1000))}` : ''}</span></li>; })}</ol>
    {built && <div className="activity-built"><h4>As built</h4>{built.place && <p>Placed at {built.place}</p>}<ol>{built.steps.map((text, index) => <li key={index}>{text}</li>)}</ol></div>}
  </section>;
}

export function ActivityPanel({ events, turn, designs, onClose, onResult }: {events: readonly JournalEvent[]; turn: string; designs?: Record<string, DesignResult>; onClose(): void; onResult(): void}) {
  const [now,setNow] = useState(Date.now());
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()),1000); return () => clearInterval(timer); },[]);
  useEffect(() => setSelected(null), [turn]);
  const activity = deriveActivity(events,turn,now);
  const traces = derivePartTraces(events, turn);
  const trace = selected ? traces.find(t => t.name === selected) ?? null : null;
  const renderRow = (row: NonNullable<typeof activity>['rows'][number]) => {
    const Icon = row.kind === 'call' ? ActivityIcon : row.kind === 'retry' ? RotateCcw : row.kind === 'done' ? Check : row.kind === 'build' || row.kind === 'building' ? Hammer : row.kind === 'plan' ? List : Circle;
    return <li className="activity-row" key={row.sequence}><time className="activity-time">{clock(row.at)}</time><Icon size={14} aria-hidden="true" className={row.running ? 'activity-spinner' : undefined}/><span>{row.text}{row.running && row.started ? ` · ${duration(Math.max(0,(now-row.started)/1000))}` : ''}</span></li>;
  };
  const partRow = (t: PartTrace) => { const running = t.steps.find(s => s.running); return <li key={t.name}><button type="button" className="activity-part-row" onClick={() => setSelected(t.name)} aria-label={`Show what happened to ${t.name}`}>
    <span className={`activity-status activity-status--${t.status}`}>{STATUS[t.status]}</span><span className="activity-part-row__name">{t.name}</span><span className="activity-part-row__facts">{t.calls} {t.calls === 1 ? 'call' : 'calls'}{running?.started ? ` · ${duration(Math.max(0,(now-running.started)/1000))}` : t.seconds ? ` · ${duration(t.seconds)}` : ''}</span><ChevronRight size={14} aria-hidden="true"/></button></li>; };
  const rows = activity?.rows ?? []; const firstPart = rows.findIndex(r => r.part);
  const body = trace
    ? <PartDetail trace={trace} now={now} built={builtPart(turnDesign(events, turn, designs), trace.name)} onBack={() => setSelected(null)} />
    : <><div className="activity-totals"><Clock3 size={14} aria-hidden="true"/> {activity ? duration(activity.elapsed) : '—'} · {activity?.calls ?? 0} calls · {activity?.input?.toLocaleString('en-US') ?? '—'} in · {activity?.output?.toLocaleString('en-US') ?? '—'} out · {activity?.retries ?? 0} retries</div><ol className="activity-list" aria-live="polite">{rows.map((row,index) => row.part ? index === firstPart ? <li className="activity-group" key="parts"><details open><summary>Parts ({activity?.done ?? 0}{activity?.total !== null ? ` of ${activity?.total}` : ''}) · click a part to see what happened to it</summary><ol className="activity-list">{traces.map(partRow)}</ol></details></li> : null : renderRow(row))}</ol></>;
  return <aside className="panel-frame" aria-label="Activity panel"><div className="panel-frame__header"><strong>Activity</strong><button className="activity-link" type="button" onClick={onResult}>Result</button><IconButton label="Close result panel" icon={X} size="sm" onClick={onClose}/></div><div className="panel-frame__body">{body}</div></aside>;
}
