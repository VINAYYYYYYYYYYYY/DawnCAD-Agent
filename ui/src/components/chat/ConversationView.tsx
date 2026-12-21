import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  ArrowDown,
  Copy,
  Download,
  MoreHorizontal,
  PanelRight,
  Pencil,
  Pin,
  Plus,
  Trash2,
} from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { DesignResult } from '../../api/types';
import { formatFacts, formatMeasuredBy, formatTimestamp } from '../../lib/format';
import { providerDisplayName } from '../../lib/providerNames';
import { usePreferences } from '../../state/preferences';
import type { ConversationRecord } from '../../state/conversations';
import { AssistantMessage } from './AssistantMessage';
import { EmptyThread } from './EmptyThread';
import { TurnFailureRow } from './TurnFailureRow';
import type { TurnFailure } from './TurnFailureRow';

export type { TurnFailure } from './TurnFailureRow';
import { UserMessage } from './UserMessage';
import { WorkingRow } from './WorkingRow';
import { activeTurn, activityForMessage, deriveActivity, duration } from '../activity/activity';
import { useJournal } from '../../state/journal';
import { useChatTurns } from '../../state/chatTurns';
import {
  deriveAssemblyProgress,
  useTurnElapsedMs,
} from './conversationSupport';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import { IconButton } from '../shared/IconButton';
import { Input } from '../shared/Input';
import '../../styles/chat.css';

const EMPTY_MESSAGES: ConversationRecord['messages'] = [];
const EMPTY_FAILURES: readonly TurnFailure[] = [];
const EMPTY_STAGES: readonly string[] = [];

export interface ConversationProps {
  conversation: ConversationRecord | null;
  activeDesign: DesignResult | null;
  panelOpen: boolean;
  onTogglePanel(): void;
  /** Returns false when the title is empty; the field then keeps focus. */
  onRename(title: string): boolean;
  onTogglePin(): void;
  onExportTranscript(): void;
  onDelete(): void;
  onCopyDesignId(designId: string): void;
  onNewChat(): void;
  onOpenDesign(designId: string): void;
  onOpenExport(designId: string): void;
  /** The composer region, supplied by the Chat area. */
  composer?: ReactNode;
  /** Persistent banners above the thread. */
  banner?: ReactNode;
}

export interface ConversationViewProps extends ConversationProps {
  /** Older designs of this conversation, when the screen keeps them. */
  designs?: Readonly<Record<string, DesignResult>>;
  sending?: boolean;
  stopping?: boolean;
  elapsedMs?: number | null;
  /** Real stage lines supplied by the caller; otherwise the journal is read. */
  stageLines?: readonly string[];
  failures?: readonly TurnFailure[];
  localHistory?: boolean;
  /** Fills the composer; never sends (CV-27). */
  onUsePrompt?(prompt: string): void;
  onRetryMessage?(messageId: string): void;
  onRevise?(designId: string): void;
  onOpenSection?(designId: string): void;
  onRetryFailure?(failureId: string): void;
  onGrantConsent?(): void;
  onOpenApiKeys?(): void;
  onReconnect?(): void;
  onCheckBuilds?(): void;
  onOpenActivity?(turn: string): void;
}

interface GroupedFailures {
  byMessage: Map<string, TurnFailure[]>;
  orphan: TurnFailure[];
}

function groupFailures(failures: readonly TurnFailure[]): GroupedFailures {
  const byMessage = new Map<string, TurnFailure[]>();
  const orphan: TurnFailure[] = [];
  for (const failure of failures) {
    if (failure.messageId) {
      const list = byMessage.get(failure.messageId) ?? [];
      list.push(failure);
      byMessage.set(failure.messageId, list);
    } else {
      orphan.push(failure);
    }
  }
  return { byMessage, orphan };
}

/**
 * The conversation screen (SPEC §5.3): editable title, real message facts, a
 * pausable thread, honest pending state and the composer slot.
 *
 * This module is the early-start implementation consumed by integration. It
 * deliberately does not own turn orchestration; it renders the props the app
 * supplies and sends every action through those callbacks.
 */
export function ConversationView({
  conversation,
  activeDesign,
  panelOpen,
  onTogglePanel,
  onRename,
  onTogglePin,
  onExportTranscript,
  onDelete,
  onCopyDesignId,
  onNewChat,
  onOpenDesign,
  onOpenExport,
  composer,
  banner,
  designs,
  sending = false,
  stopping = false,
  elapsedMs,
  stageLines,
  failures,
  localHistory,
  onUsePrompt,
  onRetryMessage,
  onRevise,
  onOpenSection,
  onRetryFailure,
  onGrantConsent,
  onOpenApiKeys,
  onReconnect,
  onCheckBuilds,
  onOpenActivity,
}: ConversationViewProps) {
  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [pinned, setPinned] = useState(true);
  const [enteringIds, setEnteringIds] = useState<ReadonlySet<string>>(() => new Set());
  const titleRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const previousCount = useRef(0);

  const historyPreference = usePreferences((state) => state.localHistory);
  const autoScroll = usePreferences((state) => state.autoScroll);
  const historyEnabled = localHistory ?? historyPreference;

  const messages = conversation?.messages ?? EMPTY_MESSAGES;
  const failureList = failures ?? EMPTY_FAILURES;
  const groupedFailures = useMemo(() => groupFailures(failureList), [failureList]);
  const journalEvents = useJournal((state) => state.events);
  const startedAt = useChatTurns((state) => state.activeConversationId === conversation?.id ? state.activeStartedAt : null);
  const streamingText = useChatTurns((state) =>
    sending && conversation && state.activeConversationId === conversation.id
      ? state.streamingText
      : '',
  );
  const streamingStages = useChatTurns((state) =>
    sending && conversation && state.activeConversationId === conversation.id
      ? state.streamingStages
      : EMPTY_STAGES,
  );
  const mergedStageLines = useMemo(() => {
    const base = stageLines ?? EMPTY_STAGES;
    if (streamingStages.length === 0) return base;
    const seen = new Set(base);
    const extra = streamingStages.filter((line) => !seen.has(line));
    return extra.length > 0 ? [...base, ...extra] : base;
  }, [stageLines, streamingStages]);
  const progress = sending && conversation && startedAt !== null ? deriveAssemblyProgress(journalEvents, conversation.id, startedAt) : null;
  const runningTurn = sending && conversation && startedAt !== null ? activeTurn(journalEvents, conversation.id, startedAt) : null;
  const pendingElapsed = useTurnElapsedMs(sending, elapsedMs);

  const lastMessage = messages[messages.length - 1];
  const sublineFacts = [
    activeDesign
      ? formatMeasuredBy(activeDesign.measured_by, activeDesign.provider_version)
      : null,
    conversation?.provider ? providerDisplayName(conversation.provider) : null,
    conversation?.model,
    lastMessage ? formatTimestamp(lastMessage.createdAt) : null,
  ];
  // A brand-new chat has no facts yet; it shows no subline rather than a lone dash.
  const subline = sublineFacts.some(Boolean) ? formatFacts(sublineFacts) : null;

  useEffect(() => {
    if (editing) titleRef.current?.focus();
  }, [editing]);

  useEffect(() => {
    setEditing(false);
    setPinned(true);
    pinnedRef.current = true;
    // Opening a thread shows its history in place: only messages that arrive
    // while this window watches it get an entrance animation.
    previousCount.current = messages.length;
    setEnteringIds(new Set());
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [conversation?.id]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const count = messages.length;
    if (count > previousCount.current) {
      // Keep the previous few ids so a very fast reply cannot cut the user
      // bubble's entrance short; new ids enter on their own render.
      setEnteringIds((current) => {
        const next = new Set<string>();
        for (const id of Array.from(current).slice(-4)) next.add(id);
        for (const message of messages.slice(previousCount.current)) next.add(message.id);
        return next;
      });
      const newest = messages[count - 1];
      if (newest?.role === 'user' || (autoScroll && pinnedRef.current)) {
        pinnedRef.current = true;
        setPinned(true);
        element.scrollTop = element.scrollHeight;
      } else if (newest?.role === 'assistant') {
        // Following is off: leave the reader where they are and offer the
        // intentional Jump to latest control.
        pinnedRef.current = false;
        setPinned(false);
      }
    } else if (count < previousCount.current) {
      setEnteringIds(new Set());
    }
    previousCount.current = count;
  }, [messages, autoScroll]);

  useEffect(() => {
    if (!autoScroll) {
      pinnedRef.current = false;
      setPinned(false);
      return;
    }
    if (!sending || !pinnedRef.current) return;
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [sending, autoScroll]);

  if (!conversation) {
    return (
      <div className="screen chat-view">
        <div className="screen__body">
          <EmptyState
            title="No conversation selected"
            description="Create a conversation to ask Dawn CAD for a part or an explanation."
            action={
              <Button
                variant="primary"
                leadingIcon={<Plus size={16} strokeWidth={1.5} />}
                onClick={onNewChat}
              >
                New chat
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  const title = conversation.title.trim() || 'New chat';

  const beginRename = (): void => {
    setTitleDraft(conversation.title);
    setEditing(true);
  };

  const commitRename = (): void => {
    if (onRename(titleDraft)) {
      setEditing(false);
    } else {
      titleRef.current?.focus();
    }
  };

  const scrollToLatest = (): void => {
    const element = scrollRef.current;
    if (!element) return;
    pinnedRef.current = true;
    setPinned(true);
    element.scrollTop = element.scrollHeight;
  };

  const updatePin = (): void => {
    const element = scrollRef.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    const next = distance <= 48;
    pinnedRef.current = next;
    setPinned(next);
  };

  const designFor = (messageDesignId: string | null): DesignResult | null => {
    if (!messageDesignId) return null;
    const stored = designs?.[messageDesignId];
    if (stored) return stored;
    if (activeDesign?.design_id === messageDesignId) return activeDesign;
    return null;
  };

  const renderFailures = (list: readonly TurnFailure[]): ReactNode =>
    list.map((failure) => (
      <TurnFailureRow
        key={failure.id}
        failure={failure}
        onRetryFailure={onRetryFailure}
        onGrantConsent={onGrantConsent}
        onOpenApiKeys={onOpenApiKeys}
        onReconnect={onReconnect}
        onCheckBuilds={onCheckBuilds}
      />
    ));

  return (
    <div className="chat-view">
      <header className="chat-header">
        <div className="chat-header__inner">
          <div className="chat-header__heading">
            {editing ? (
              <Input
                ref={titleRef}
                aria-label="Conversation title"
                value={titleDraft}
                maxLength={120}
                onChange={(event) => setTitleDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitRename();
                  if (event.key === 'Escape') setEditing(false);
                }}
              />
            ) : (
              <h1 className="chat-title">
                <button
                  type="button"
                  className="chat-title__button"
                  title="Rename conversation"
                  onClick={beginRename}
                >
                  {title}
                </button>
              </h1>
            )}
            {subline ? (
              <span className="chat-header__separator" aria-hidden="true">/</span>
            ) : null}
            <div className="chat-subline">
              {subline ? <span>{subline}</span> : null}
              {conversation.pinned ? (
                <span className="chat-pin">
                  <Pin size={12} strokeWidth={1.5} aria-hidden="true" />
                  <span className="visually-hidden">Pinned</span>
                </span>
              ) : null}
            </div>
          </div>
          <div className="chat-header__actions">
            <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenu.Trigger asChild>
                <IconButton label="Conversation actions" icon={MoreHorizontal} />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="menu-content" align="end" sideOffset={4}>
                  <DropdownMenu.Item
                    className="menu-item"
                    onSelect={() => {
                      setTitleDraft(conversation.title);
                      setEditing(true);
                    }}
                  >
                    <Pencil size={14} strokeWidth={1.5} aria-hidden="true" /> Rename
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="menu-item" onSelect={onTogglePin}>
                    <Pin size={14} strokeWidth={1.5} aria-hidden="true" />
                    {conversation.pinned ? 'Unpin' : 'Pin'}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="menu-item" onSelect={onExportTranscript}>
                    <Download size={14} strokeWidth={1.5} aria-hidden="true" /> Export transcript
                  </DropdownMenu.Item>
                  {activeDesign ? (
                    <DropdownMenu.Item
                      className="menu-item"
                      onSelect={() => onCopyDesignId(activeDesign.design_id)}
                    >
                      <Copy size={14} strokeWidth={1.5} aria-hidden="true" /> Copy design ID
                    </DropdownMenu.Item>
                  ) : null}
                  <DropdownMenu.Separator className="menu-separator" />
                  <DropdownMenu.Item className="menu-item menu-item--danger" onSelect={onDelete}>
                    <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" /> Delete
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <IconButton
              label={panelOpen ? 'Close result panel' : 'Open result panel'}
              icon={PanelRight}
              active={panelOpen}
              shortcut="mod+j"
              onClick={onTogglePanel}
            />
          </div>
        </div>
      </header>

      {banner ? <div className="chat-banner">{banner}</div> : null}

      <div className="chat-body">
        <div className="chat-thread-wrap">
          <div
            ref={scrollRef}
            className="chat-scroll scroll-region"
            role="log"
            aria-live="polite"
            aria-relevant="additions"
            aria-label="Conversation"
            tabIndex={0}
            onScroll={updatePin}
            onKeyDown={(event) => {
              const element = scrollRef.current;
              if (!element) return;
              if (event.key === 'PageUp') {
                event.preventDefault();
                element.scrollTop = Math.max(0, element.scrollTop - element.clientHeight);
              }
              if (event.key === 'PageDown') {
                event.preventDefault();
                element.scrollTop = Math.min(
                  element.scrollHeight,
                  element.scrollTop + element.clientHeight,
                );
              }
              if (event.key === 'Home') {
                event.preventDefault();
                element.scrollTop = 0;
              }
              if (event.key === 'End') {
                event.preventDefault();
                scrollToLatest();
              }
            }}
          >
            {!historyEnabled ? (
              <div className="chat-history-off" role="status">
                Local history is off. This conversation will not be saved on this device.
              </div>
            ) : null}

            <div className="chat-thread">
              {messages.length === 0 && !sending ? (
                <EmptyThread onUsePrompt={onUsePrompt} />
              ) : (
                messages.map((message) => {
                  const messageFailures = groupedFailures.byMessage.get(message.id) ?? [];
                  if (message.role === 'system') {
                    return (
                      <Fragment key={message.id}>
                        <div className="chat-notice chat-notice--system" role="status">
                          {message.text}
                        </div>
                        {renderFailures(messageFailures)}
                      </Fragment>
                    );
                  }
                  if (message.role === 'user') {
                    return (
                      <Fragment key={message.id}>
                        <UserMessage
                          message={message}
                          entering={enteringIds.has(message.id)}
                        />
                        {renderFailures(messageFailures)}
                      </Fragment>
                    );
                  }
                  const messageDesign = designFor(message.designId);
                  const activityId = activityForMessage(journalEvents, message, conversation?.id);
                  const activity = activityId ? deriveActivity(journalEvents, activityId) : null;
                  return (
                    <Fragment key={message.id}>
                      <AssistantMessage
                        message={message}
                        activity={activity && activityId && onOpenActivity ? { label: `Activity · ${activity.rows.length} steps · ${duration(activity.elapsed)}`, open: () => onOpenActivity(activityId) } : undefined}
                        design={messageDesign}
                        designMissing={message.designId !== null && messageDesign === null}
                        onOpenDesign={onOpenDesign}
                        onOpenExport={onOpenExport}
                        onRevise={onRevise}
                        onOpenSection={onOpenSection}
                        onRetry={onRetryMessage}
                        retryDisabled={sending}
                        entering={enteringIds.has(message.id)}
                      />
                      {renderFailures(messageFailures)}
                    </Fragment>
                  );
                })
              )}

              {sending ? (
                <WorkingRow
                  compact
                  elapsedMs={pendingElapsed}
                  stageLines={mergedStageLines}
                  progress={progress}
                  stopping={stopping}
                  streamingText={streamingText}
                  onDetails={runningTurn && onOpenActivity ? () => onOpenActivity(runningTurn) : undefined}
                />
              ) : null}

              {groupedFailures.orphan.length > 0 ? (
                <div className="chat-failures">{renderFailures(groupedFailures.orphan)}</div>
              ) : null}
            </div>
          </div>

          {!pinned && messages.length > 0 ? (
            <button type="button" className="chat-jump" onClick={scrollToLatest}>
              <ArrowDown size={14} strokeWidth={1.5} aria-hidden="true" />
              Jump to latest
            </button>
          ) : null}
        </div>

        {composer ? <div className="chat-composer-holder">{composer}</div> : null}
      </div>
    </div>
  );
}
