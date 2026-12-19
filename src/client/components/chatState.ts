import type { Conversation, Message, MessageMention } from '../api';

function normalizeSearch(text: string) {
  return text.toLowerCase().replace(/ё/g, 'е').replace(/[‐‑–—]/g, '-').trim();
}

export function searchChats(chats: Conversation[], query: string) {
  const terms = normalizeSearch(query).split(/\s+/).filter(Boolean);
  return chats.flatMap(conversation => {
    if (!terms.length) return [{ conversation, hint: '' }];
    const { title, contract, participant_names = [] } = conversation;
    const fields = [title, contract?.number, contract?.client_name, ...participant_names]
      .filter((value): value is string => Boolean(value));
    const normalized = fields.map(normalizeSearch);
    const matches = terms.map(term => normalized.findIndex(field => field.includes(term)));
    if (matches.includes(-1)) return [];
    const hint = [...new Set(matches)].filter(index => index > 0).map(index => fields[index]).join(' · ');
    return [{ conversation, hint }];
  });
}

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
    let latest = existing && mutationTime(existing) > mutationTime(message) ? existing : message;
    const other = latest === existing ? message : existing;
    if (other && !latest.deleted_at && (other.reaction_version ?? 0) > (latest.reaction_version ?? 0)) {
      latest = { ...latest, reactions: other.reactions, reaction_version: other.reaction_version };
    }
    map.set(message.id, existing?.read_receipts && !latest.read_receipts
      ? { ...latest, read_receipts: existing.read_receipts }
      : latest);
  }
  return Array.from(map.values()).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}

export function applyReadMarker(
  current: Message[],
  conversationId: string,
  readerId: string,
  markerId: string,
  markerCreatedAt: string,
): Message[] {
  return current.map((message) => {
    const receipts = message.read_receipts;
    if (message.conversation_id !== conversationId || !receipts || receipts.reader_ids.includes(readerId)) return message;
    if (message.created_at.localeCompare(markerCreatedAt) > 0
      || (message.created_at === markerCreatedAt && message.id.localeCompare(markerId) > 0)) return message;
    return {
      ...message,
      read_receipts: {
        ...receipts,
        reader_ids: [...receipts.reader_ids, readerId].sort(),
      },
    };
  });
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
