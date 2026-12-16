import type { Message, MessageMention } from '../api';

export const MAX_SEEN_MESSAGE_IDS = 5000;

export interface ComposerDraft {
  body: string;
  mentions: MessageMention[];
  revision: number;
}

function mutationTime(message: Message): string {
  return message.deleted_at ?? message.edited_at ?? '';
}

export function mergeMessages(current: Message[], incoming: Message[]): Message[] {
  const map = new Map<string, Message>();
  for (const message of current) map.set(message.id, message);
  for (const message of incoming) {
    const existing = map.get(message.id);
    map.set(message.id, existing && mutationTime(existing) > mutationTime(message) ? existing : message);
  }
  return Array.from(map.values()).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}

export function rememberMessageId(seen: Set<string>, messageId: string): void {
  seen.delete(messageId);
  seen.add(messageId);
  if (seen.size <= MAX_SEEN_MESSAGE_IDS) return;
  const oldest = seen.values().next().value;
  if (oldest) seen.delete(oldest);
}

export function clearUnchangedDraft(drafts: Map<string, ComposerDraft>, conversationId: string, revision: number): boolean {
  const draft = drafts.get(conversationId);
  if (!draft || draft.revision !== revision) return false;
  drafts.delete(conversationId);
  return true;
}
