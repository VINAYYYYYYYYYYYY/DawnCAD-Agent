import type { JournalEvent } from '../../api/types';

const str = (e: JournalEvent, key: string): string | null => typeof e.payload?.[key] === 'string' ? e.payload[key] as string : null;
/** The CAD tool's display name from its id ("freecad" → "FreeCAD"). */
const cadName = (id: string | null): string => id === 'freecad' ? 'FreeCAD' : id === 'opencascade' ? 'OpenCascade' : id === 'solidedge' ? 'Solid Edge' : id ?? 'the CAD tool';
const num = (e: JournalEvent, key: string): number | null => typeof e.payload?.[key] === 'number' ? e.payload[key] as number : null;
export const turnId = (e: JournalEvent) => str(e, 'turn_id');
export function duration(seconds: number): string {
  if (seconds < 10 && seconds % 1 !== 0) return `${seconds.toFixed(1)} s`;
  const s = Math.round(seconds); return s >= 60 ? `${Math.floor(s / 60)} m ${s % 60} s` : `${s} s`;
}
export interface ActivityRow { sequence: number; at: number; text: string; kind: string; part: boolean; running?: boolean; started?: number }
export interface Activity { rows: ActivityRow[]; total: number | null; done: number; calls: number; input: number | null; output: number | null; retries: number; elapsed: number; finished: boolean }
export function deriveActivity(events: readonly JournalEvent[], id: string, now = Date.now()): Activity | null {
  const list = events.filter(e => turnId(e) === id).sort((a,b) => a.sequence-b.sequence);
  if (!list.some(e => e.event_type === 'assembly.progress')) return null;
  const start = Date.parse(list[0]!.occurred_at); const rows: ActivityRow[] = [];
  let cad: string | null = null;
  let total: number | null = null, done = 0, calls = 0, input: number | null = null, output: number | null = null, retries = 0;
  const pending = new Map<string, ActivityRow[]>();
  const key = (purpose: string, part: string | null) => `${purpose}|${part ?? ''}`;
  for (const e of list) {
    const at = Math.max(0, (Date.parse(e.occurred_at)-start)/1000); const stage = str(e,'stage'); const part = str(e,'part'); const note = str(e,'note');
    const add = (text: string, kind: string, isPart = false): ActivityRow => { const row = { sequence:e.sequence, at, text, kind, part:isPart }; rows.push(row); return row; };
    if (e.event_type === 'provider.call') {
      const i = num(e,'input_tokens'), o = num(e,'output_tokens'); if (i !== null) input = (input ?? 0)+i; if (o !== null) output = (output ?? 0)+o;
      const purpose = str(e,'purpose') ?? 'design'; const queue = pending.get(key(purpose, part)); const row = queue?.shift();
      const result = str(e,'result'); const seconds = num(e,'seconds'); const reasoning = num(e,'reasoning_tokens');
      const details = [seconds === null ? null : duration(seconds), o === null ? null : `${o.toLocaleString('en-US')} ${part ? 'tokens' : 'out tokens'}${reasoning !== null && !part ? ` (${reasoning.toLocaleString('en-US')} reasoning)` : ''}`, result && result !== 'ok' ? result.replaceAll('_',' ') : null].filter(Boolean).join(' · ');
      const label = part ? `${part} · ${purpose.replaceAll('_',' ')} call` : `${purpose.replaceAll('_',' ').replace(/^./, c => c.toUpperCase())} call finished`;
      if (result === 'cancelled') {
        // A hedge that lost the race: the other copy answered first. It never
        // "authored" anything, so the tag moves to the copy that did.
        const text = `${part ? `${part} · ` : ''}spare copy, a faster duplicate answered`;
        if (row) {
          const authored = row.text.endsWith(' · authored');
          row.running = false; row.text = text;
          if (authored && part) { const twin = [...rows].reverse().find(r => r !== row && r.part && r.kind === 'call' && r.text.startsWith(`${part} ·`) && !r.text.endsWith(' · authored') && !r.text.includes('spare copy')); if (twin) twin.text += ' · authored'; }
        } else { calls++; add(text, 'call', !!part); }
      } else if (row) { const authored = row.text.endsWith(' · authored'); row.running = false; row.text = `${label}${details ? ` · ${details}` : ''}${authored ? ' · authored' : ''}`; } else { calls++; add(`${label}${details ? ` · ${details}` : ''}`, 'call', !!part); }
    } else if (e.event_type === 'assembly.progress') {
      if (stage === 'call_started') {
        calls++; const purpose = note?.split(' call')[0]?.replaceAll(' ','_') ?? (part ? 'part' : 'design');
        const label = part ? `${part} · ${note ?? 'part call'}` : `${(note ?? 'design call').replace(' call', ' call started').replace(/^./, c => c.toUpperCase())}`;
        const row = add(label, 'call', !!part); row.running = true; row.started = Date.parse(e.occurred_at); const k = key(purpose,part); pending.set(k,[...(pending.get(k) ?? []),row]);
      } else if (stage === 'plan') { total = num(e,'total'); done = num(e,'done') ?? done; add(`Plan: ${total ?? '—'} parts`,'plan'); }
      else if (stage === 'part_done' || stage === 'part_failed' || stage === 'part_retry') {
        done = num(e,'done') ?? done; if (stage === 'part_retry') retries++;
        if (stage === 'part_done' && part) { const row = [...rows].reverse().find(r => r.part && r.text.startsWith(`${part} ·`) && r.kind === 'call' && !r.text.includes('spare copy')); if (row) row.text += ' · authored'; else add(`${part} · authored`,'part',true); }
        else add(`${part ? `${part} · ` : ''}${note ?? (stage === 'part_failed' ? 'failed' : 'retrying')}`,stage === 'part_retry' ? 'retry' : 'part',true);
      } else if (stage === 'placing') add('Placing parts','build');
      else if (stage === 'build_started' || stage === 'building') { if (!rows.some(r => r.kind === 'building')) { cad = note ?? cad; const row = add(`Building in ${cadName(cad)}…`,'building'); row.running = true; row.started = Date.parse(e.occurred_at); } }
      else if (stage === 'build_finished') { const row = [...rows].reverse().find(r => r.kind === 'building'); if (row) row.running = false; add(`${cadName(cad)}: ${note ?? 'finished'}`,'build'); }
      else if (stage === 'checking') add('Fit check / self-check','check');
      else if (stage === 'done') add('Done','done');
    } else if (e.event_type === 'chat.turn') { const failure = str(e,'failure'); const seconds = num(e,'seconds'); const last = rows.at(-1); if (last?.kind === 'done') rows.pop(); add(failure ? `No design: ${failure}` : seconds === null ? 'Done' : `Done in ${duration(seconds)}`,'done'); }
  }
  const end = list.findLast(e => e.event_type === 'chat.turn');
  return {rows,total,done,calls,input,output,retries,elapsed: end ? num(end,'seconds') ?? Math.max(0,(Date.parse(end.occurred_at)-start)/1000) : Math.max(0,(now-start)/1000),finished:!!end};
}
/** Design IDs are stable across journal and local messages; use time only for a no-design reply, bounded by its observed round trip. */
export function activityForMessage(events: readonly JournalEvent[], message: {designId:string|null; createdAt:string; elapsedMs:number|null}, conversationId?: string): string | null {
  const end = Date.parse(message.createdAt); const candidates = events.filter(e => e.event_type === 'chat.turn' && turnId(e) && (message.designId ? str(e,'design_id') === message.designId : message.elapsedMs !== null && !str(e,'design_id') && Math.abs(Date.parse(e.occurred_at)-end) < 5000 && num(e,'seconds') !== null && Math.abs(num(e,'seconds')! * 1000 - message.elapsedMs) < 5000));
  const match = candidates.filter(e => !conversationId || events.some(progress => turnId(progress) === turnId(e) && str(progress,'conversation_id') === conversationId)).sort((a,b) => Math.abs(Date.parse(a.occurred_at)-end)-Math.abs(Date.parse(b.occurred_at)-end))[0]; const id = match && turnId(match); return id && deriveActivity(events,id) ? id : null;
}
export function activeTurn(events: readonly JournalEvent[], conversationId: string, startedAt: number): string | null {
  const matches = events.filter(e => e.event_type === 'assembly.progress' && str(e,'conversation_id') === conversationId && Date.parse(e.occurred_at) >= startedAt && turnId(e)); return matches.length ? turnId(matches[matches.length-1]!) : null;
}

/** One thing that happened to one part, in the order it happened. */
export interface PartStep { sequence: number; at: number; text: string; kind: 'call' | 'spare' | 'accepted' | 'refused' | 'failed' | 'placed' | 'check' | 'rebuilt' | 'retry'; running?: boolean; started?: number }
/** Everything the journal says about one part of an assembly turn. */
export interface PartTrace { name: string; status: 'waiting' | 'running' | 'authored' | 'retrying' | 'failed'; calls: number; input: number; output: number; reasoning: number; seconds: number; steps: PartStep[] }
const noteAfter = (note: string | null, prefix: string) => note && note.startsWith(prefix) ? note.slice(prefix.length) : note;

/**
 * Per-part traces of a turn, in the order the parts first appear. Each part
 * call is one model request (no tools, no loop); two copies of a first
 * attempt are sent at once and the first good answer wins.
 */
export function derivePartTraces(events: readonly JournalEvent[], id: string): PartTrace[] {
  const list = events.filter(e => turnId(e) === id).sort((a,b) => a.sequence-b.sequence);
  if (!list.length) return [];
  const start = Date.parse(list[0]!.occurred_at);
  const traces = new Map<string, PartTrace>();
  const trace = (name: string): PartTrace => { let t = traces.get(name); if (!t) { t = { name, status:'waiting', calls:0, input:0, output:0, reasoning:0, seconds:0, steps:[] }; traces.set(name,t); } return t; };
  for (const e of list) {
    const part = str(e,'part'); if (!part) continue;
    const t = trace(part); const at = Math.max(0,(Date.parse(e.occurred_at)-start)/1000); const note = str(e,'note'); const stage = str(e,'stage');
    const add = (text: string, kind: PartStep['kind']): PartStep => { const step: PartStep = { sequence:e.sequence, at, text, kind }; t.steps.push(step); return step; };
    if (e.event_type === 'assembly.progress' && stage === 'call_started') {
      t.calls++;
      const [what, level] = (note ?? 'part call').split(' · ');
      const twin = t.steps.some(s => s.running && s.kind === 'call' && Math.abs(s.at - at) < 2);
      const text = twin
        ? `Spare copy of the ${what} sent (${level ?? 'reasoning low'}): the same request twice, the first good answer is used`
        : `${what!.replace(/^./, c => c.toUpperCase())} sent to the model (${level ?? 'reasoning low'})`;
      const step = add(text, twin ? 'spare' : 'call'); step.running = true; step.started = Date.parse(e.occurred_at);
      t.status = 'running';
    } else if (e.event_type === 'provider.call') {
      const result = str(e,'result') ?? 'ok'; const seconds = num(e,'seconds'); const i = num(e,'input_tokens'), o = num(e,'output_tokens'), r = num(e,'reasoning_tokens');
      t.input += i ?? 0; t.output += o ?? 0; t.reasoning += r ?? 0; t.seconds += seconds ?? 0;
      const step = t.steps.find(s => s.running && (s.kind === 'call' || s.kind === 'spare'));
      const facts = [seconds === null ? null : duration(seconds), i === null ? null : `${i.toLocaleString('en-US')} tokens in`, o === null ? null : `${o.toLocaleString('en-US')} out${r ? ` (${r.toLocaleString('en-US')} reasoning)` : ''}`].filter(Boolean).join(' · ');
      const ending = result === 'ok' ? 'answered' : result === 'cancelled' ? 'not needed, the other copy answered first' : `failed at the provider (${result.replaceAll('_',' ')})`;
      if (step) { step.running = false; step.text = `${step.text.split(' sent')[0]} ${ending}${facts ? ` · ${facts}` : ''}`; }
      else add(`Model call ${ending}${facts ? ` · ${facts}` : ''}`, 'call');
    } else if (e.event_type === 'assembly.progress') {
      if (stage === 'part_done') { t.status = 'authored'; add(`Accepted · ${noteAfter(note,'authored: ') ?? 'authored'}`, 'accepted'); }
      else if (stage === 'part_retry') {
        t.status = 'retrying';
        const provider = note?.match(/failed at the provider \(([^)]*)\); retrying in (\d+) s/);
        add(note?.startsWith('refused: ') ? `Answer refused by the checks: ${note.slice(9)}` : provider ? `The provider did not answer (${provider[1]!.replaceAll('_',' ')}); sending the same request again in ${provider[2]} s` : note ?? 'Asking again', note?.startsWith('refused') ? 'refused' : 'retry');
      }
      else if (stage === 'part_failed') { t.status = 'failed'; add(note ? note.replace(/^gave up: /, 'Gave up: ') : 'Gave up', 'failed'); }
      else if (stage === 'part_placed') add(note ? note.replace(/^placed/, 'Placed') : 'Placed', 'placed');
      else if (stage === 'part_check') add(note ? note.replace(/^fit check: /, 'Fit check found: ').replace(/^the self-check/, 'The self-check') : 'Sent back by the self-check', 'check');
      else if (stage === 'part_rebuilt') { t.status = 'authored'; add(note ? note.replace(/^rebuilt: authored: /, 'Rebuilt · ').replace(/^the rebuild/, 'The rebuild') : 'Rebuilt', 'rebuilt'); }
    }
  }
  return [...traces.values()];
}
