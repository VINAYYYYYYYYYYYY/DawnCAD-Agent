import { Check, Copy, Pencil, RotateCcw } from 'lucide-react';

import type { DesignResult } from '../../api/types';
import {
  EM_DASH,
  formatDuration,
  formatTimestamp,
  formatUsage,
} from '../../lib/format';
import { shortId } from '../../lib/ids';
import { providerDisplayName } from '../../lib/providerNames';
import { usePreferences } from '../../state/preferences';
import type { ChatMessage } from '../../state/conversations';
import { useCopyFeedback } from './clipboard';
import { CalcCard } from './CalcCard';
import { ClarificationKey } from './ClarificationKey';
import { DesignCard } from './DesignCard';
import { SuggestionList } from './SuggestionList';
import { CadMark } from '../shared/BrandMarks';
import { useConversations } from '../../state/conversations';

export interface AssistantMessageProps {
  message: ChatMessage;
  activity?: { label: string; open(): void } | undefined;
  design: DesignResult | null;
  designMissing: boolean;
  onOpenDesign(designId: string): void;
  onOpenExport(designId: string): void;
  onRevise?: ((designId: string) => void) | undefined;
  onOpenSection?: ((designId: string) => void) | undefined;
  onRetry?: ((messageId: string) => void) | undefined;
  retryDisabled?: boolean;
  /** True only for a reply that arrived in this window during this session. */
  entering?: boolean;
}

function providerChipLabel(message: ChatMessage): string | null {
  const { provider, model } = message;
  if (provider === 'local') return 'Local helper';
  if (!provider && !model) return null;
  if (!provider) return model;
  if (!model) return providerDisplayName(provider);
  if (model === 'default') return `${providerDisplayName(provider)} · Default model`;
  return `${providerDisplayName(provider)} · ${model}`;
}

/** The full-width assistant reply, its header facts and its design card. */
export function AssistantMessage({
  message,
  activity,
  design,
  designMissing,
  onOpenDesign,
  onOpenExport,
  onRevise,
  onOpenSection,
  onRetry,
  retryDisabled = false,
  entering = false,
}: AssistantMessageProps) {
  const { copied, copy } = useCopyFeedback();
  const conversationId = useConversations((state) => state.activeId);
  const showTimestamps = usePreferences((state) => state.showTimestamps);
  const chip = providerChipLabel(message);
  const duration = formatDuration(message.elapsedMs);
  const usage = formatUsage(message.usage);
  const durationTitle =
    message.elapsedMs === null
      ? 'No round-trip duration was recorded for this turn.'
      : 'Round trip, measured by this window.';

  return (
    <article className="chat-row" aria-label="Dawn CAD reply">
      <div className="chat-assistant" data-entering={entering ? 'true' : undefined}>
        <div className="chat-assistant__header">
          <span className="chat-mark" aria-hidden="true">
            <CadMark size={16} />
          </span>
          <span className="chat-assistant__name">Dawn CAD</span>
          {chip ? (
            <span className="chat-provider-chip" title="Reported by the backend for this turn">
              {chip}
            </span>
          ) : null}
          <span className="chat-assistant__facts">
            <span className="mono" title={durationTitle}>
              {duration}
            </span>
            {/* Token counts appear only when the provider reported them. */}
            {message.usage !== null ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="mono" title="Reported by the provider for this turn.">
                  {usage}
                </span>
              </>
            ) : null}
            {showTimestamps ? (
              <>
                <span aria-hidden="true">·</span>
                <time className="mono" dateTime={message.createdAt}>
                  {formatTimestamp(message.createdAt)}
                </time>
              </>
            ) : null}
          </span>
          {activity ? <button type="button" className="activity-link" onClick={activity.open}>{activity.label}</button> : null}
        </div>

        <p className="chat-assistant__text">
          {message.text.trim().length > 0 ? message.text : EM_DASH}
        </p>

        {!design && conversationId && message.clarification ? (
          <ClarificationKey
            conversationId={conversationId}
            messageId={message.id}
            spec={message.clarification}
            resolved={message.clarificationResolved}
          />
        ) : null}

        {(message.calculations?.length ?? 0) > 0 ? (
          <div className="chat-calculations">
            {message.calculations?.map((result, index) => (
              <CalcCard key={`${result.kind}-${index}`} result={result} />
            ))}
          </div>
        ) : null}

        {design ? (
          <DesignCard
            design={design}
            missingParts={message.missingParts}
            conversationId={conversationId}
            onOpen={onOpenDesign}
            onExport={onOpenExport}
            onRevise={onRevise}
            onOpenSection={onOpenSection}
          />
        ) : null}

        {design && conversationId && message.designId && (message.suggestions?.length ?? 0) > 0 ? (
          <SuggestionList
            conversationId={conversationId}
            messageId={message.id}
            designId={message.designId}
            suggestions={message.suggestions ?? []}
            dismissed={message.dismissedSuggestions ?? []}
          />
        ) : null}

        {designMissing && message.designId ? (
          <div className="chat-design-missing">
            <span className="mono">{shortId(message.designId)}</span>
            <span>A design was reported for this turn, but its data is no longer in this session.</span>
          </div>
        ) : null}

        {message.cancelled ? (
          <div className="chat-notice" role="status">
            Cancelled — the turn was stopped.
          </div>
        ) : null}

        <div className="chat-actions">
          <button
            type="button"
            className="chat-action"
            aria-label="Copy reply"
            title="Copy reply"
            onClick={() => copy(message.text, 'reply')}
          >
            {copied ? (
              <Check size={14} strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <Copy size={14} strokeWidth={1.5} aria-hidden="true" />
            )}
          </button>
          {onRetry ? (
            <button
              type="button"
              className="chat-action"
              aria-label="Retry this turn"
              title="Retry this turn"
              disabled={retryDisabled}
              onClick={() => onRetry(message.id)}
            >
              <RotateCcw size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          ) : null}
          {design && onRevise ? (
            <button
              type="button"
              className="chat-action"
              aria-label={`Revise ${design.label}`}
              title={`Revise ${design.label}`}
              onClick={() => onRevise(design.design_id)}
            >
              <Pencil size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}
