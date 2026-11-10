import type { ConversationRecord } from '../state/conversations';

/** Export only conversation content, never session or provider credentials. */
export function conversationArchive(conversations: readonly ConversationRecord[], exportedAt = new Date().toISOString()): string {
  return JSON.stringify({
    format: 'dawn-cad-conversations', version: 1, exported_at: exportedAt,
    conversations: conversations.map((conversation) => ({
      id: conversation.id, title: conversation.title,
      created_at: conversation.createdAt, updated_at: conversation.updatedAt,
      draft: conversation.draft, design_ids: [...conversation.designIds],
      messages: conversation.messages.map((message) => ({
        role: message.role, text: message.text, created_at: message.createdAt,
        provider: message.provider, model: message.model,
        design_id: message.designId, cancelled: message.cancelled,
      })),
    })),
  }, null, 2);
}
