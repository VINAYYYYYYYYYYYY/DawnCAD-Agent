import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Copy,
  Download,
  MoreHorizontal,
  MessageSquare,
  PanelRight,
  Pencil,
  Pin,
  Plus,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import type { DesignResult } from '../../api/types';
import { formatChecksSummary, formatMeasuredBy, formatTimestamp, formatUsage } from '../../lib/format';
import { shortId } from '../../lib/ids';
import { relativeTime } from '../../lib/time';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import { IconButton } from '../shared/IconButton';
import { Input } from '../shared/Input';
import type { ChatMessage, ConversationRecord } from '../../state/conversations';
import { CadMark } from '../shared/BrandMarks';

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

function MessageRow({
  message,
  design,
  onOpenDesign,
  onOpenExport,
}: {
  message: ChatMessage;
  design: DesignResult | null;
  onOpenDesign(designId: string): void;
  onOpenExport(designId: string): void;
}) {
  if (message.role === 'system') {
    return <div className="thread-notice">{message.text}</div>;
  }
  if (message.role === 'user') {
    return (
      <div className="thread-row thread-row--user">
        <div className="message-user">
          <div className="message-user__meta">
            <span>You</span>
            <span className="mono">{formatTimestamp(message.createdAt)}</span>
          </div>
          <p className="message-user__text">{message.text}</p>
        </div>
      </div>
    );
  }
  const facts = [
    message.provider,
    message.model,
    message.usage ? formatUsage(message.usage) : null,
  ].filter((value): value is string => Boolean(value));
  return (
    <div className="thread-row">
      <div className="message-assistant">
        <div className="message-assistant__header">
          <span className="app-mark" aria-hidden="true">
            <CadMark size={18} />
          </span>
          <span className="message-assistant__name">Dawn CAD</span>
          {facts.length > 0 ? (
            <span className="mono-small">{facts.join(' · ')}</span>
          ) : null}
          <span className="mono-small">{formatTimestamp(message.createdAt)}</span>
          {message.cancelled ? <Badge tone="warning">Cancelled</Badge> : null}
        </div>
        <p className="message-assistant__text">{message.text}</p>
        {design && message.designId === design.design_id ? (
          <div className="design-card">
            <div className="design-card__head">
              <span className="design-card__label">Design {design.label}</span>
              {design.verified ? <Badge tone="success">Verified</Badge> : null}
              <span className="mono-small">{formatChecksSummary(design.checks)}</span>
              <span className="design-card__actions">
                <Button size="sm" onClick={() => onOpenDesign(design.design_id)}>
                  Open panel
                </Button>
                <Button size="sm" onClick={() => onOpenExport(design.design_id)}>
                  Export
                </Button>
              </span>
            </div>
            <div className="mono-small">
              {formatMeasuredBy(design.measured_by, design.provider_version)} ·{' '}
              {shortId(design.design_id)}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The conversation header, the thread and the composer slot. */
export function Conversation({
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
}: ConversationProps) {
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);

  if (!conversation) {
    return (
      <div className="screen">
        <div className="screen__body">
          <EmptyState
            title="No conversation selected"
            description="Create a conversation to ask Dawn CAD for a part or an explanation."
            action={
              <Button variant="primary" leadingIcon={<Plus size={16} strokeWidth={1.5} />} onClick={onNewChat}>
                New chat
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  const last = conversation.messages[conversation.messages.length - 1];
  const subline = activeDesign
    ? [
        formatMeasuredBy(activeDesign.measured_by, activeDesign.provider_version),
        last ? relativeTime(last.createdAt, new Date()) : null,
      ]
    : [
        conversation.provider,
        conversation.model,
        conversation.updatedAt ? formatTimestamp(conversation.updatedAt) : null,
      ];
  const title = conversation.title.trim() || 'New chat';

  const commitRename = (): void => {
    if (onRename(draftTitle)) {
      setEditing(false);
    }
  };

  return (
    <div className="screen">
      <header className="screen__header conversation-header">
        <div className="screen__heading">
          {editing ? (
            <Input
              autoFocus
              aria-label="Conversation title"
              value={draftTitle}
              maxLength={120}
              onChange={(event) => setDraftTitle(event.target.value)}
              onBlur={commitRename}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitRename();
                if (event.key === 'Escape') setEditing(false);
              }}
            />
          ) : (
            <h1 className="screen__title conversation-title">{title}</h1>
          )}
          <div className="screen__subline">
            {subline.filter(Boolean).map((fact, index) => (
              <span key={`${fact}-${index}`}>{index > 0 ? ' · ' : ''}{fact}</span>
            ))}
            {conversation.pinned ? <Pin size={12} strokeWidth={1.5} aria-label="Pinned" /> : null}
          </div>
        </div>
        <div className="screen__actions">
          <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenu.Trigger asChild>
              <IconButton label="Conversation actions" icon={MoreHorizontal} />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu-content" align="end" sideOffset={4}>
                <DropdownMenu.Item
                  className="menu-item"
                  onSelect={() => {
                    setDraftTitle(conversation.title);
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
            icon={panelOpen ? PanelRight : PanelRight}
            active={panelOpen}
            shortcut="mod+j"
            onClick={onTogglePanel}
          />
        </div>
      </header>
      {banner}
      <div className="main-column__body">
        <div className="thread-scroll scroll-region" id="conversation-thread">
          {conversation.messages.length === 0 ? (
            <EmptyState
              icon={MessageSquare}
              title="Nothing said yet"
              description="Ask Dawn CAD to size a part, explain a drawing, or revise a design. Recent completed turns stay with this chat."
            />
          ) : (
            <div className="thread-frame">
              {conversation.messages.map((message) => (
                <MessageRow
                  key={message.id}
                  message={message}
                  design={activeDesign}
                  onOpenDesign={onOpenDesign}
                  onOpenExport={onOpenExport}
                />
              ))}
            </div>
          )}
        </div>
        {composer ? <div className="composer-holder">{composer}</div> : null}
      </div>
    </div>
  );
}
