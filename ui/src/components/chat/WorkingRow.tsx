import { formatTimer } from '../../lib/format';
import { usePreferences } from '../../state/preferences';
import type { AssemblyProgress } from './conversationSupport';
import { SunMark } from '../shared/BrandMarks';

export interface WorkingRowProps {
  elapsedMs: number | null;
  stageLines: readonly string[];
  stopping?: boolean;
  progress?: AssemblyProgress | null;
  onDetails?: (() => void) | undefined;
  compact?: boolean | undefined;
  /** Live prose arriving from a streaming chat response. */
  streamingText?: string | undefined;
}

/**
 * Honest waiting: an indeterminate indicator, the elapsed clock and up to
 * three real journal lines. There is no percentage, no fake progress and no
 * streamed text (SPEC §1 rule 8, §5.3 CV-23–24).
 */
export function WorkingRow({ elapsedMs, stageLines, progress, onDetails, compact = false, stopping = false, streamingText }: WorkingRowProps) {
  const showStageLines = usePreferences((state) => state.showStageLines);
  return (
    <div className="chat-working">
      <div className="chat-working__head">
        <SunMark size={28} animation="cycle" className="chat-working__sun" />
        <span className="chat-working__title">{stopping ? 'Stopping…' : 'Working…'}</span>
        <span className="chat-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        <span className="visually-hidden" role="status">
          {stopping ? 'Stopping' : 'Working'}
        </span>
        <span className="chat-working__clock mono" aria-hidden="true">
          {formatTimer(elapsedMs)}
        </span>
        {onDetails ? <button type="button" className="activity-link" onClick={onDetails}>Details</button> : null}
      </div>
      {progress ? <>
        <p className="chat-working__progress">{progress.summary}</p>
        {progress.total > 0 ? <progress className="chat-working__determinate" value={progress.done} max={progress.total} aria-label="Parts authored" /> : <div className="chat-working__rail" aria-hidden="true"><span /></div>}
      </> : <div className="chat-working__rail" aria-hidden="true"><span /></div>}
      {stopping ? (
        <p className="chat-working__note">
          Waiting for the backend. A build that already started may still finish.
        </p>
      ) : null}
      {streamingText && streamingText.trim().length > 0 ? (
        <div className="chat-working__stream" aria-label="Arriving reply">
          <p className="chat-working__stream-text">{streamingText}</p>
        </div>
      ) : null}
      {compact || !showStageLines ? null : stageLines.length > 0 ? (
        <ul className="chat-stages" aria-live="polite">
          {stageLines.map((line, index) => (
            <li key={`${line}-${index}`}>{line}</li>
          ))}
        </ul>
      ) : (
        <p className="chat-stages__empty">No journal stage has been reported for this turn yet.</p>
      )}
    </div>
  );
}
