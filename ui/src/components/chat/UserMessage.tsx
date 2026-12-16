import { Check, Copy } from 'lucide-react';

import { EM_DASH, formatTimestamp } from '../../lib/format';
import type { ChatMessage } from '../../state/conversations';
import { usePreferences } from '../../state/preferences';
import { useCopyFeedback } from './clipboard';

export interface UserMessageProps {
  message: ChatMessage;
  /** True only for a message that arrived in this window during this session. */
  entering?: boolean;
}

/** A right-aligned local user message with copy-on-hover (CV-06, CV-07). */
export function UserMessage({ message, entering = false }: UserMessageProps) {
  const { copied, copy } = useCopyFeedback();
  const showTimestamps = usePreferences((state) => state.showTimestamps);
  return (
    <article
      className="chat-row chat-row--user"
      aria-label="Your message"
      data-entering={entering ? 'true' : undefined}
    >
      <div className="chat-user">
        <span className="visually-hidden">You</span>
        {showTimestamps ? (
          <div className="chat-user__meta">
            <time className="mono" dateTime={message.createdAt}>
              {formatTimestamp(message.createdAt)}
            </time>
          </div>
        ) : null}
        <p className="chat-user__text">{message.text.trim().length > 0 ? message.text : EM_DASH}</p>
        <div className="chat-actions">
          <button
            type="button"
            className="chat-action"
            aria-label="Copy message"
            title="Copy message"
            onClick={() => copy(message.text, 'message')}
          >
            {copied ? (
              <Check size={14} strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <Copy size={14} strokeWidth={1.5} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </article>
  );
}
