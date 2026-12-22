export interface User {
  id: string;
  login: string;
  display_name: string;
  displayName?: string;
  role: 'employee' | 'admin';
  is_active?: boolean;
  last_login_at?: string | null;
}

export interface Contract {
  id: string;
  number: string;
  clientName?: string;
  client_name?: string;
  amount?: string | number;
  paid?: string | number;
  rest?: string | number;
}

export interface Conversation {
  id: string;
  type: 'general' | 'contract' | 'closed';
  access_type: 'all_employees' | 'participants';
  is_participant?: boolean;
  participant_names?: string[];
  peer_name?: string | null;
  automatic_title?: boolean;
  can_rename?: boolean;
  title: string;
  archived_at: string | null;
  last_activity_at: string;
  unread_count: number;
  has_unread_mention: boolean;
  first_unread_mention_id?: string | null;
  last_message?: { id: string; body: string; author_name: string; created_at: string; edited_at: string | null; deleted_at: string | null } | null;
  contract?: { external_id: string; number: string; client_name: string } | null;
}

export interface Participant {
  user_id: string;
  display_name: string;
  login: string;
  role: 'employee' | 'admin';
  is_active: boolean;
  member_role: string;
  created_at: string;
}

export interface MessageMention {
  user_id: string;
  display_name: string;
}

export interface MessageReply {
  id: string;
  body: string;
  author: { id: string; display_name: string } | null;
  created_at: string | null;
  deleted_at: string | null;
  has_entity: boolean;
  unavailable: boolean;
}

export interface MessageReadReceipts {
  reader_ids: string[];
  expected_count: number | null;
}

export interface MessageReader {
  read_at?: string | null;
  user_id: string;
  display_name: string;
}

export interface MessageReaders {
  readers: MessageReader[];
  unread: MessageReader[];
  mentioned_readers: MessageReader[];
  mentioned_unread: MessageReader[];
}

export interface Message {
  id: string;
  conversation_id: string;
  body: string;
  client_message_id: string;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  author: { id: string; display_name: string };
  reply_to: MessageReply | null;
  mentions: MessageMention[];
  reactions?: { emoji: string; user_id: string; display_name: string }[];
  reaction_version?: number;
  read_receipts?: MessageReadReceipts;
  entity?: {
    external_id: string;
    display_number: string;
    display_title: string;
  } | null;
}

export interface MessageMutation {
  message: Message;
  conversation: Conversation;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

let csrfToken = '';
export function setCsrfToken(value: string): void { csrfToken = value; }

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const headers = new Headers(options.headers);
  if (options.body) headers.set('Content-Type', 'application/json');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken) headers.set('X-CSRF-Token', csrfToken);
  const response = await fetch(`/api/v1${path}`, {
    ...options,
    method,
    headers,
    credentials: 'same-origin',
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new Event('auth:unauthorized'));
    throw new ApiError(response.status, payload?.error?.code ?? 'UNKNOWN', payload?.error?.message ?? 'Не удалось выполнить действие');
  }
  return payload as T;
}

export function formatTime(value: string): string {
  return new Date(value).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export async function openContract(externalId: string): Promise<void> {
  const tab = window.open('about:blank', '_blank');
  if (tab) tab.opener = null;
  try {
    const result = await api<{ url: string }>(`/integrations/bplus/contracts/${encodeURIComponent(externalId)}/open-url`);
    if (tab) tab.location.href = result.url;
    else window.location.href = result.url;
  } catch (error) {
    tab?.close();
    throw error;
  }
}
