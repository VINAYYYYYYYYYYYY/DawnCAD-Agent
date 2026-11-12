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
