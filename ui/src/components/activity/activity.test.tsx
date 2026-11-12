import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { JournalEvent } from '../../api/types';
import { deriveActivity, activityForMessage, derivePartTraces } from './activity';
import { ActivityPanel } from './ActivityPanel';
import { WorkingRow } from '../chat/WorkingRow';
import { AssistantMessage } from '../chat/AssistantMessage';
import { makeMessage } from '../chat/chatTestFixtures';

const event = (sequence: number, type: string, payload: Record<string, unknown>): JournalEvent => ({ sequence, event_type:type, aggregate_id:'', occurred_at: new Date(Date.parse('2026-11-12T12:00:00Z') + sequence * 1000).toISOString(), payload: {turn_id:'turn', conversation_id:'chat', ...payload}, digest:'', previous_event_digest:'', event_digest:'' });
const progress = (n:number, stage:string, extra:Record<string, unknown> = {}) => event(n,'assembly.progress',{stage,done:0,total:0,part:null,note:null,...extra});
const call = (n:number, purpose:string, part:string|null, seconds:number, out:number) => event(n,'provider.call',{purpose,part,seconds,input_tokens:100,output_tokens:out,reasoning_tokens:20,result:'ok'});
const fixture = [progress(1,'call_started',{note:'design call · reasoning default'}),call(2,'design',null,234,22192),progress(3,'plan',{total:2}),progress(4,'call_started',{part:'pivot_tube',note:'part call · reasoning low'}),call(5,'part','pivot_tube',8.1,367),progress(6,'part_done',{part:'pivot_tube',done:1,total:2}),progress(7,'part_retry',{part:'right_shock',done:1,total:2,note:'provider network error · retrying in 2 s'}),progress(8,'part_retry',{part:'cap',done:1,total:2,note:'refused · asking again'}),progress(9,'placing'),progress(10,'build_started',{note:'freecad'}),progress(11,'build_finished',{note:'verified'}),progress(12,'checking'),progress(13,'done'),event(14,'chat.turn',{design_id:'design',seconds:471})];
describe('activity', () => {
  it('derives calls, grouped parts, timings and totals from the journal', () => {
    const a = deriveActivity(fixture,'turn')!;
    expect(a.rows.map(r=>r.text)).toEqual(['Design call finished · 3 m 54 s · 22,192 out tokens (20 reasoning)','Plan: 2 parts','pivot_tube · part call · 8.1 s · 367 tokens · authored','right_shock · provider network error · retrying in 2 s','cap · refused · asking again','Placing parts','Building in FreeCAD…','FreeCAD: verified','Fit check / self-check','Done in 7 m 51 s']);
    expect(a).toMatchObject({calls:2,input:200,output:22559,retries:2,done:1,total:2,elapsed:471,finished:true});
    render(<ActivityPanel events={fixture} turn="turn" onClose={vi.fn()} onResult={vi.fn()}/>);
    expect(screen.getByText(/^Parts \(1 of 2\)/)).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'Show what happened to pivot_tube'})).toBeInTheDocument();
  });
  it('traces one part: both copies, the refusal, acceptance, placement, the fit check and the rebuild', () => {
    const cancelled = { ...call(5,'part','base',3,0), payload: { ...call(5,'part','base',3,0).payload, result: 'cancelled', input_tokens: null, output_tokens: null, reasoning_tokens: null } };
    const events = [
      progress(1,'plan',{total:1}),
      progress(2,'call_started',{part:'base',note:'part call · reasoning low'}),
      progress(2,'call_started',{part:'base',note:'part call · reasoning low'}),
      call(4,'part','base',5,48), cancelled,
      progress(6,'part_retry',{part:'base',note:'part failed at the provider (provider_network_error); retrying in 2 s'}),
      progress(6,'part_retry',{part:'base',note:'refused: the plan lists these features for this part but the steps do not build them: hole; asking again'}),
      progress(7,'call_started',{part:'base',note:'part repair call · reasoning low'}),
      call(8,'part_repair','base',4,60),
      progress(9,'part_done',{part:'base',done:1,total:1,note:'authored: 4 steps (sketch, extrude, pocket); features hole'}),
      progress(10,'part_placed',{part:'base',note:'placed at (0.0, 0.0, 0.0) mm, turned 15° about Y'}),
      progress(11,'part_check',{part:'base',note:"fit check: 'base' and 'pin' overlap at x -6.0..6.0 mm"}),
      progress(11,'call_started',{part:'base',note:'part repair call · reasoning low'}),
      call(12,'part_repair','base',4,60),
      progress(12,'part_rebuilt',{part:'base',note:'rebuilt: authored: 5 steps (sketch, extrude, pocket)'}),
      event(13,'chat.turn',{design_id:'d1',seconds:13}),
    ];
    const [base] = derivePartTraces(events as never,'turn');
    expect(base).toMatchObject({name:'base',status:'authored',calls:4,input:300,output:168});
    expect(base!.steps.map(s => s.text)).toEqual([
      'Part call answered · 5 s · 100 tokens in · 48 out (20 reasoning)',
      'Spare copy of the part call not needed, the other copy answered first · 3 s',
      'The provider did not answer (provider network error); sending the same request again in 2 s',
      'Answer refused by the checks: the plan lists these features for this part but the steps do not build them: hole; asking again',
      'Part repair call answered · 4 s · 100 tokens in · 60 out (20 reasoning)',
      'Accepted · 4 steps (sketch, extrude, pocket); features hole',
      'Placed at (0.0, 0.0, 0.0) mm, turned 15° about Y',
      "Fit check found: 'base' and 'pin' overlap at x -6.0..6.0 mm",
      'Part repair call answered · 4 s · 100 tokens in · 60 out (20 reasoning)',
      'Rebuilt · 5 steps (sketch, extrude, pocket)',
    ]);
    const design = { design_id:'d1', script:{ components:[{name:'base',steps:[{op:'sketch',profile:'circle',diameter:30,plane:'XY'},{op:'extrude',length:10}]}], assembly:[{op:'place',component:'base',x:0,y:0,z:0,ry:15}] } };
    render(<ActivityPanel events={events as never} turn="turn" designs={{d1: design as never}} onClose={vi.fn()} onResult={vi.fn()}/>);
    fireEvent.click(screen.getByRole('button',{name:'Show what happened to base'}));
    expect(screen.getByRole('region',{name:'Part base'})).toBeInTheDocument();
    expect(screen.getByText('Placed at (0, 0, 0) mm, turned 15° about Y')).toBeInTheDocument();
    expect(screen.getByText('Sketch circle ⌀30 on XY')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:/All activity/}));
    expect(screen.getByRole('button',{name:'Show what happened to base'})).toBeInTheDocument();
  });
  it('keeps a call running until its matching result', () => {
    expect(deriveActivity(fixture.slice(0,1),'turn')?.rows[0]?.running).toBe(true);
    expect(deriveActivity(fixture.slice(0,2),'turn')?.rows[0]?.running).toBe(false);
  });
  it('opens details and message activity and excludes plain chat', () => {
    const open = vi.fn();
    render(<><WorkingRow elapsedMs={1000} stageLines={[]} onDetails={() => open('turn')} /><AssistantMessage message={makeMessage()} design={null} designMissing={false} onOpenDesign={vi.fn()} onOpenExport={vi.fn()} activity={{label:'Activity · 10 steps · 7 m 51 s',open:()=>open('turn')}} /></>);
    fireEvent.click(screen.getByRole('button',{name:'Details'})); fireEvent.click(screen.getByRole('button',{name:/Activity ·/}));
    expect(open.mock.calls).toEqual([['turn'],['turn']]);
    expect(activityForMessage(fixture,{designId:'design',createdAt:fixture[13]!.occurred_at,elapsedMs:471000},'chat')).toBe('turn');
    expect(activityForMessage([fixture[13]!],{designId:'design',createdAt:fixture[13]!.occurred_at,elapsedMs:471000},'chat')).toBeNull();
  });
  it('labels a hedge that lost the race as a spare copy, not as authored', () => {
    const events = [
      progress(1,'plan',{total:1}),
      progress(2,'call_started',{part:'base',note:'part call · reasoning low'}),
      progress(3,'call_started',{part:'base',note:'part call · reasoning low'}),
      call(4,'part','base',5,48),
      progress(5,'part_done',{part:'base',done:1,total:1}),
      { ...call(6,'part','base',5,0), payload: { ...call(6,'part','base',5,0).payload, result: 'cancelled' } },
    ];
    const texts = deriveActivity(events as never, 'turn')!.rows.map((row) => row.text);
    expect(texts.filter((text) => text.endsWith('· authored'))).toHaveLength(1);
    expect(texts.some((text) => text.includes('spare copy'))).toBe(true);
  });
});
