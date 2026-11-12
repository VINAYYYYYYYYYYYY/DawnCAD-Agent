import { useEffect, useState } from 'react';
import { Activity as ActivityIcon, Check, Circle, Clock3, Hammer, List, RotateCcw, X } from 'lucide-react';
import type { JournalEvent } from '../../api/types';
import { IconButton } from '../shared/IconButton';
import { deriveActivity, duration } from './activity';
import '../../styles/activity.css';

export function ActivityPanel({ events, turn, onClose, onResult }: {events: readonly JournalEvent[]; turn: string; onClose(): void; onResult(): void}) {
  const [now,setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()),1000); return () => clearInterval(timer); },[]);
  const activity = deriveActivity(events,turn,now);
  const renderRow = (row: NonNullable<typeof activity>['rows'][number]) => {
    const Icon = row.kind === 'call' ? ActivityIcon : row.kind === 'retry' ? RotateCcw : row.kind === 'done' ? Check : row.kind === 'build' || row.kind === 'building' ? Hammer : row.kind === 'plan' ? List : Circle;
    return <li className="activity-row" key={row.sequence}><time className="activity-time">{`${Math.floor(row.at/60)}:${String(Math.floor(row.at%60)).padStart(2,'0')}`}</time><Icon size={14} aria-hidden="true" className={row.running ? 'activity-spinner' : undefined}/><span>{row.text}{row.running && row.started ? ` · ${duration(Math.max(0,(now-row.started)/1000))}` : ''}</span></li>;
  };
  const rows = activity?.rows ?? []; const firstPart = rows.findIndex(r => r.part); const partRows = rows.filter(r => r.part);
  return <aside className="panel-frame" aria-label="Activity panel"><div className="panel-frame__header"><strong>Activity</strong><button className="activity-link" type="button" onClick={onResult}>Result</button><IconButton label="Close result panel" icon={X} size="sm" onClick={onClose}/></div><div className="panel-frame__body"><div className="activity-totals"><Clock3 size={14} aria-hidden="true"/> {activity ? duration(activity.elapsed) : '—'} · {activity?.calls ?? 0} calls · {activity?.input?.toLocaleString('en-US') ?? '—'} in · {activity?.output?.toLocaleString('en-US') ?? '—'} out · {activity?.retries ?? 0} retries</div><ol className="activity-list" aria-live="polite">{rows.map((row,index) => row.part ? index === firstPart ? <li className="activity-group" key="parts"><details open><summary>Parts ({activity?.done ?? 0}{activity?.total !== null ? ` of ${activity?.total}` : ''})</summary><ol className="activity-list">{partRows.map(renderRow)}</ol></details></li> : null : renderRow(row))}</ol></div></aside>;
}
