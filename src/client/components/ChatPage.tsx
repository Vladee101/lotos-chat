import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type UIEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { dayLabel, chatStamp } from '../chatDates';
import { syncBadge } from '../badge';
import { useAuth } from '../auth';
import { api, formatTime, openContract, type Conversation, type Contract, type Message, type MessageMention, type MessageMutation, type MessageReaders, type MessageReply, type Participant, type User } from '../api';
import { playMessageNotification } from '../notificationSound';
import { applyReadMarker, clearUnchangedDraft, mergeMessages, rememberMessageId, searchChats, type ComposerDraft } from './chatState';
import ContractSearch from './ContractSearch';
import EmployeePicker from './EmployeePicker';
import ChatMembers from './ChatMembers';
import EmojiPicker from './EmojiPicker';
import MentionTextarea from './MentionTextarea';
import MessageSearch from './MessageSearch';
import Modal from './Modal';
import Shell from './Shell';

type ReactionUpdate = { message_id: string; reactions: NonNullable<Message['reactions']>; reaction_version: number };

function ChatIcon({ chat }: { chat: Conversation }) {
  if (chat.type !== 'closed') return chat.type === 'general' ? 'Л' : 'Д';
  if (chat.peer_name) return chat.peer_name.trim().split(/\s+/).slice(0, 2)
    .map(word => Array.from(word)[0]).join('').toUpperCase();
  return <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
    <circle cx="9" cy="8" r="3.5" /><path d="M2 20v-1a7 6 0 0 1 14 0v1M16 5a3.5 3.5 0 0 1 0 6.5M18 14q4 1 4 6" />
  </svg>;
}

function messagePreview(message: Message): string {
  if (message.deleted_at) return 'Сообщение удалено';
  return message.body || (message.entity ? 'Карточка договора' : '');
}

function replyPreview(reply: MessageReply): string {
  if (reply.unavailable) return 'Исходное сообщение недоступно';
  if (reply.deleted_at) return 'Сообщение удалено';
  return reply.body || (reply.has_entity ? 'Карточка договора' : '');
}

function receiptSummary(message: Message): string {
  const receipts = message.read_receipts;
  if (!receipts) return '';
  const readCount = receipts.reader_ids.length;
  if (receipts.expected_count !== null) {
    return readCount ? `Прочитано: ${readCount} из ${receipts.expected_count}` : 'Отправлено';
  }
  const expectedMentions = message.mentions.filter((mention) => mention.user_id !== message.author.id);
  const readMentions = expectedMentions.filter((mention) => receipts.reader_ids.includes(mention.user_id)).length;
  const mentionSummary = expectedMentions.length ? ` · Из упомянутых: ${readMentions} из ${expectedMentions.length}` : '';
  return `${readCount ? `Прочитали: ${readCount}` : 'Отправлено'}${mentionSummary}`;
}

function MessageBody({ message, userId }: { message: Message; userId?: string }) {
  const mentions = message.mentions.filter((mention) => message.body.includes(`@${mention.display_name}`));
  if (!mentions.length) return <div className="message-text">{message.body}</div>;
  const byToken = new Map(mentions.map((mention) => [`@${mention.display_name}`, mention]));
  const tokens = Array.from(byToken.keys()).sort((a, b) => b.length - a.length);
  const escaped = tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const parts = message.body.split(new RegExp(`(${escaped.join('|')})`, 'g'));
  return <div className="message-text">{parts.map((part, index) => {
    const mention = byToken.get(part);
    return mention ? <span className={`mention ${mention.user_id === userId ? 'current-user' : ''}`} key={index}>{part}</span> : part;
  })}</div>;
}

function ReaderList({ people, empty }: { people: MessageReaders['readers']; empty: string }) {
  if (!people.length) return <p className="receipt-empty">{empty}</p>;
  return <div className="receipt-reader-list">{people.map((person) => <div className="receipt-reader" key={person.user_id}>
    <span className="avatar">{person.display_name.slice(0, 1).toUpperCase()}</span>
    <strong>{person.display_name}</strong>
    {person.read_at ? <time dateTime={person.read_at}>{dayLabel(person.read_at, new Date())}, {formatTime(person.read_at)}</time>
      : person.read_at === null && <span>Время неизвестно</span>}
  </div>)}</div>;
}

function updateReplyReferences(items: Message[], target: Message): Message[] {
  return items.map((item) => item.reply_to?.id === target.id ? {
    ...item,
    reply_to: {
      id: target.id,
      body: target.deleted_at ? '' : target.body,
      author: target.author,
      created_at: target.created_at,
      deleted_at: target.deleted_at,
      has_entity: Boolean(target.entity),
      unavailable: false,
    },
  } : item);
}

interface HistoryResponse {
  messages: Message[];
  has_more: boolean;
  next_before: string | null;
  has_newer?: boolean;
}

export default function ChatPage() {
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    function refreshDay() {
      const now = new Date();
      if (now.toDateString() !== today.toDateString()) setToday(now);
    }
    const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    const timer = window.setTimeout(refreshDay, Math.max(0, midnight.getTime() - Date.now()) + 50);
    document.addEventListener('visibilitychange', refreshDay);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshDay);
    };
  }, [today]);
  const params = useParams();
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  useEffect(() => { navigateRef.current = navigate; }, [navigate]);
  const { user } = useAuth();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [renameTitle, setRenameTitle] = useState<string | null>(null);
  const [renameError, setRenameError] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [chatQuery, setChatQuery] = useState('');
  const chatResults = useMemo(() => searchChats(conversations, chatQuery), [conversations, chatQuery]);
  const chatSearchRef = useRef<HTMLInputElement>(null);
  function openResult(id: string) {
    chatSearchRef.current?.blur();
    setChatQuery('');
    navigate(`/chats/${id}`);
  }
  const [selectedId, setSelectedId] = useState(params.conversationId ?? '');
  const [current, setCurrent] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [pendingReactions, setPendingReactions] = useState(new Set<string>());
  const applyReactions = useCallback((data: ReactionUpdate) => {
    setMessages(items => items.map(item =>
      item.id === data.message_id && !item.deleted_at && (item.reaction_version ?? 0) < data.reaction_version
        ? { ...item, reactions: data.reactions, reaction_version: data.reaction_version } : item));
  }, []);

  async function reactTo(message: Message, emoji: string) {
    if (pendingReactions.has(message.id)) return;
    const mine = message.reactions?.find(r => r.user_id === user?.id);
    setPendingReactions(ids => new Set(ids).add(message.id));
    try {
      const result = await api<ReactionUpdate>(`/conversations/${message.conversation_id}/messages/${message.id}/reaction`, {
        method: 'PUT', body: JSON.stringify({ emoji: mine?.emoji === emoji ? null : emoji }),
      });
      applyReactions(result);
    } catch (reason) {
      if (selectedRef.current === message.conversation_id) setError(reason instanceof Error ? reason.message : 'Не удалось изменить реакцию');
    } finally {
      setPendingReactions(ids => { const next = new Set(ids); next.delete(message.id); return next; });
    }
  }
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [connected, setConnected] = useState(true);
  const [composer, setComposer] = useState('');
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [composerMentions, setComposerMentions] = useState<MessageMention[]>([]);
  const [sending, setSending] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const [editMentions, setEditMentions] = useState<MessageMention[]>([]);
  const [savingEdit, setSavingEdit] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Message | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const [contractSearchOpen, setContractSearchOpen] = useState(false);
  const [messageSearchOpen, setMessageSearchOpen] = useState(false);
  const [messageTarget, setMessageTarget] = useState<{ conversationId: string; messageId: string; mention?: boolean } | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [hasNewer, setHasNewer] = useState(false);
  const [newMessages, setNewMessages] = useState(false);
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 680px)').matches);
  const mobileList = compact && !params.conversationId;
  useEffect(() => {
    const media = window.matchMedia('(max-width: 680px)');
    const update = () => setCompact(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [callOpen, setCallOpen] = useState(false);
  const [pickerBusyId, setPickerBusyId] = useState<string | null>(null);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [membersOpen, setMembersOpen] = useState(false);
  const [receiptTarget, setReceiptTarget] = useState<Message | null>(null);
  const [receiptReaders, setReceiptReaders] = useState<MessageReaders | null>(null);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState('');
  const selectedRef = useRef(selectedId);
  const currentRef = useRef(current);
  const messagesRef = useRef(messages);
  const messageTargetRef = useRef(messageTarget);
  const seenMessageIdsRef = useRef(new Set<string>());
  const readMessagesRef = useRef(new Map<string, string>());
  const historyVersionRef = useRef(0);
  const draftsRef = useRef(new Map<string, ComposerDraft>());
  const composerValueRef = useRef(composer);
  const composerMentionsRef = useRef(composerMentions);
  const draftRevisionRef = useRef(0);
  const nextDraftRevisionRef = useRef(1);
  const syncRef = useRef<() => Promise<void>>(async () => {});
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const pendingRef = useRef<{ conversationId: string; body: string; entity?: unknown; replyToId?: string; mentionUserIds: string[]; id: string } | null>(null);
  const receiptTargetRef = useRef(receiptTarget);
  const receiptRequestRef = useRef(0);

  composerValueRef.current = composer;
  composerMentionsRef.current = composerMentions;

  useEffect(() => { selectedRef.current = selectedId; }, [selectedId]);
  useEffect(() => { currentRef.current = current; }, [current]);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  useEffect(() => { messageTargetRef.current = messageTarget; }, [messageTarget]);
  useEffect(() => { receiptTargetRef.current = receiptTarget; }, [receiptTarget]);
  useEffect(() => {
    const draft = selectedId ? draftsRef.current.get(selectedId) : undefined;
    const body = draft?.body ?? '';
    const mentions = draft?.mentions ?? [];
    composerValueRef.current = body;
    composerMentionsRef.current = mentions;
    draftRevisionRef.current = draft?.revision ?? 0;
    setComposer(body);
    setComposerMentions(mentions);
    setReplyTo(null);
    setCallOpen(false);
    setInviteOpen(false);
    setMembersOpen(false);
    setRenameTitle(null);
    closeReceiptReaders();
    return () => {
      if (!selectedId) return;
      draftsRef.current.set(selectedId, {
        body: composerValueRef.current,
        mentions: composerMentionsRef.current,
        revision: draftRevisionRef.current,
      });
    };
  }, [selectedId]);

  function updateComposer(body: string): void {
    composerValueRef.current = body;
    draftRevisionRef.current = nextDraftRevisionRef.current++;
    setComposer(body);
  }

  function updateComposerMentions(mentions: MessageMention[]): void {
    composerMentionsRef.current = mentions;
    draftRevisionRef.current = nextDraftRevisionRef.current++;
    setComposerMentions(mentions);
  }

  const scrollBottom = useCallback(() => {
    const conversationId = selectedRef.current;
    requestAnimationFrame(() => {
      if (selectedRef.current !== conversationId) return;
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      setNewMessages(false);
    });
  }, []);

  const markRead = useCallback((conversationId: string, messageId: string, partial = false) => {
    if (readMessagesRef.current.get(conversationId) === messageId) return;
    readMessagesRef.current.set(conversationId, messageId);
    if (!partial) setConversations((items) => items.map((item) => item.id === conversationId ? { ...item, unread_count: 0, has_unread_mention: false, first_unread_mention_id: null } : item));
    void api<{ conversation: Conversation }>(`/conversations/${conversationId}/read`, {
      method: 'POST',
      body: JSON.stringify({ message_id: messageId }),
    }).then(({ conversation }) => {
      if (!partial || readMessagesRef.current.get(conversationId) !== messageId) return;
      setConversations(items => items.map(item => item.id === conversationId ? {
        ...item, unread_count: conversation.unread_count, has_unread_mention: conversation.has_unread_mention,
        first_unread_mention_id: conversation.first_unread_mention_id,
      } : item));
    }).catch(() => {
      if (readMessagesRef.current.get(conversationId) === messageId) readMessagesRef.current.delete(conversationId);
    });
  }, []);

  const markLatestRead = useCallback(() => {
    if (messageTargetRef.current?.mention) return;
    if (document.visibilityState !== 'visible') return;
    const element = scrollRef.current;
    const nearBottom = !element || element.scrollHeight - element.scrollTop - element.clientHeight < 100;
    if (!nearBottom) return;
    const conversationId = selectedRef.current;
    const latest = messagesRef.current[messagesRef.current.length - 1];
    if (conversationId && latest?.conversation_id === conversationId) markRead(conversationId, latest.id);
  }, [markRead]);

  const loadParticipants = useCallback((conversationId: string) => {
    api<{ participants: Participant[] }>(`/conversations/${conversationId}/participants`)
      .then((result) => { if (selectedRef.current === conversationId) setParticipants(result.participants); })
      .catch(() => { if (selectedRef.current === conversationId) setParticipants([]); });
  }, []);

  const loadReceiptReaders = useCallback(async (message: Message) => {
    const requestId = ++receiptRequestRef.current;
    setReceiptLoading(true);
    setReceiptError('');
    try {
      const result = await api<MessageReaders>(`/conversations/${message.conversation_id}/messages/${message.id}/readers`);
      if (receiptRequestRef.current === requestId) setReceiptReaders(result);
    } catch (reason) {
      if (receiptRequestRef.current === requestId) {
        setReceiptReaders(null);
        setReceiptError(reason instanceof Error ? reason.message : 'Не удалось загрузить список прочитавших');
      }
    } finally {
      if (receiptRequestRef.current === requestId) setReceiptLoading(false);
    }
  }, []);

  function openReceiptReaders(message: Message) {
    receiptTargetRef.current = message;
    setReceiptTarget(message);
    setReceiptReaders(null);
    void loadReceiptReaders(message);
  }

  function closeReceiptReaders() {
    receiptRequestRef.current += 1;
    receiptTargetRef.current = null;
    setReceiptTarget(null);
    setReceiptReaders(null);
    setReceiptLoading(false);
    setReceiptError('');
  }

  const applyReadEvent = useCallback((data: { conversation_id: string; reader_id: string; message_id: string; message_created_at: string }) => {
    setMessages((items) => applyReadMarker(items, data.conversation_id, data.reader_id, data.message_id, data.message_created_at));
    const target = receiptTargetRef.current;
    if (!target || target.conversation_id !== data.conversation_id) return;
    if (target.created_at.localeCompare(data.message_created_at) < 0
      || (target.created_at === data.message_created_at && target.id.localeCompare(data.message_id) <= 0)) {
      void loadReceiptReaders(target);
    }
  }, [loadReceiptReaders]);

  const receiveMessage = useCallback((message: Message) => {
    const isLoaded = messagesRef.current.some((item) => item.id === message.id);
    const isNew = !seenMessageIdsRef.current.has(message.id) && !isLoaded;
    const isOwn = message.author.id === user?.id;
    const isSelected = message.conversation_id === selectedRef.current;
    const mentionsUser = Boolean(user && message.mentions.some((mention) => mention.user_id === user.id));
    const viewingTarget = isSelected && Boolean(messageTargetRef.current);
    rememberMessageId(seenMessageIdsRef.current, message.id);
    if (isNew && !isOwn) playMessageNotification(mentionsUser);
    const element = isSelected ? scrollRef.current : null;
    const nearBottom = !element || element.scrollHeight - element.scrollTop - element.clientHeight < 100;
    const shouldMarkRead = isNew && isSelected && !viewingTarget && nearBottom && document.visibilityState === 'visible';
    setConversations((items) => items.map((item) => item.id === message.conversation_id ? {
      ...item,
      last_activity_at: message.created_at,
      last_message: {
        id: message.id,
        body: messagePreview(message),
        author_name: message.author.display_name,
        created_at: message.created_at,
        edited_at: message.edited_at,
        deleted_at: message.deleted_at,
      },
      unread_count: shouldMarkRead ? 0 : (item.unread_count ?? 0) + (isNew && !isOwn ? 1 : 0),
      has_unread_mention: shouldMarkRead ? false : Boolean(item.has_unread_mention || (isNew && !isOwn && mentionsUser)),
      first_unread_mention_id: shouldMarkRead ? null : (item.has_unread_mention && item.first_unread_mention_id) || (isNew && !isOwn && mentionsUser ? message.id : null),
    } : item));
    if (shouldMarkRead) markRead(message.conversation_id, message.id);
    if (!isSelected) return;
    if (viewingTarget) { setNewMessages(true); return; }
    setMessages((items) => mergeMessages(items, [message]));
    if (nearBottom) scrollBottom(); else setNewMessages(true);
  }, [markRead, scrollBottom, user?.id]);

  const applyMessageMutation = useCallback(({ message, conversation }: MessageMutation) => {
    rememberMessageId(seenMessageIdsRef.current, message.id);
    if (message.conversation_id === selectedRef.current) {
      setMessages((items) => updateReplyReferences(items.some((item) => item.id === message.id) ? mergeMessages(items, [message]) : items, message));
    }
    setReplyTo((value) => value?.id === message.id ? message : value);
    setConversations((items) => items.map((item) => item.id === conversation.id ? { ...item, ...conversation } : item));
    if (currentRef.current?.id === conversation.id) {
      setCurrent((value) => value ? { ...value, ...conversation } : value);
    }
    if (message.deleted_at) setEditingId((value) => value === message.id ? null : value);
    setDeleteTarget((value) => value?.id === message.id && message.deleted_at ? null : value);
  }, []);

  const applyMessagesPruned = useCallback((conversation: Conversation, messageIds: string[]) => {
    const pruned = new Set(messageIds);
    for (const messageId of messageIds) seenMessageIdsRef.current.delete(messageId);
    setMessages((items) => items.filter((item) => !pruned.has(item.id)).map((item) => item.reply_to && pruned.has(item.reply_to.id) ? {
      ...item,
      reply_to: { ...item.reply_to, body: '', author: null, created_at: null, deleted_at: null, has_entity: false, unavailable: true },
    } : item));
    setConversations((items) => items.map((item) => item.id === conversation.id ? { ...item, ...conversation } : item));
    if (currentRef.current?.id === conversation.id) {
      setCurrent((value) => value ? { ...value, ...conversation } : value);
    }
    if (pruned.has(readMessagesRef.current.get(conversation.id) ?? '')) readMessagesRef.current.delete(conversation.id);
    if (pruned.has(messageTargetRef.current?.messageId ?? '')) setMessageTarget(null);
    setReplyTo((value) => value && pruned.has(value.id) ? null : value);
    setEditingId((value) => value && pruned.has(value) ? null : value);
    setDeleteTarget((value) => value && pruned.has(value.id) ? null : value);
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (params.conversationId) {
      setMessageTarget((target) => target && target.conversationId !== params.conversationId ? null : target);
      setSelectedId(params.conversationId);
      return;
    }
    setMessageTarget(null);
    if (mobileList) {
      setSelectedId('');
      setCurrent(null);
      setMessages([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    api<{ conversation: Conversation }>('/conversations/general')
      .then((result) => { if (!cancelled) setSelectedId(result.conversation.id); })
      .catch((reason) => setError(reason.message));
    return () => { cancelled = true; };
  }, [params.conversationId, mobileList]);

  const forgetChat = useCallback((id: string) => {
    setConversations(items => items.filter(item => item.id !== id));
    readMessagesRef.current.delete(id);
    draftsRef.current.delete(id);
    if (selectedRef.current !== id) return;
    selectedRef.current = '';
    historyVersionRef.current++;
    composerValueRef.current = '';
    composerMentionsRef.current = [];
    setSelectedId('');
    setMessages([]);
    setCurrent(null);
    setParticipants([]);
    setMessageTarget(null);
    setMessageSearchOpen(false);
    setEditingId(null);
    setDeleteTarget(null);
    navigateRef.current('/', { replace: true });
  }, []);

  const refreshList = useCallback(async () => {
    const result = await api<{ conversations: Conversation[] }>('/conversations');
    setConversations(result.conversations.map(item => readMessagesRef.current.get(item.id) === item.last_message?.id
      ? { ...item, unread_count: 0, has_unread_mention: false } : item));
    const id = selectedRef.current;
    if (id && currentRef.current?.id === id && !result.conversations.some(item => item.id === id)) forgetChat(id);
  }, [forgetChat]);

  useEffect(() => { void refreshList().catch(reason => setError(reason.message)); }, [refreshList]);

  useEffect(() => {
    if (conversations.length && document.visibilityState === 'visible') syncBadge(conversations);
  }, [conversations]);

  useEffect(() => {
    if (!selectedId) return;
    const historyVersion = ++historyVersionRef.current;
    let cancelled = false;
    if (messageTarget && messageTarget.conversationId !== selectedId) return;
    const target = messageTarget;
    const historyPath = target
      ? `/conversations/${selectedId}/messages?around=${encodeURIComponent(target.messageId)}&limit=50`
      : `/conversations/${selectedId}/messages?limit=50`;
    setLoading(true);
    setError('');
    setMessages([]);
    setCurrent(null);
    setEditingId(null);
    setDeleteTarget(null);
    setNewMessages(false);
    setHasNewer(false);
    setHighlightedMessageId(null);
    setParticipants([]);
    Promise.all([
      api<{ conversation: Conversation }>(`/conversations/${selectedId}`),
      api<HistoryResponse>(historyPath),
    ]).then(([conversationResult, history]) => {
      if (cancelled || historyVersionRef.current !== historyVersion) return;
      for (const message of history.messages) rememberMessageId(seenMessageIdsRef.current, message.id);
      setCurrent(conversationResult.conversation);
      setMessages((items) => mergeMessages(items, history.messages));
      setHasMore(history.has_more);
      setNextBefore(history.next_before);
      setHasNewer(Boolean(history.has_newer));
      if (target) {
        setHighlightedMessageId(target.messageId);
      } else {
        scrollBottom();
      }
      const latest = history.messages[history.messages.length - 1];
      if (latest && !history.has_newer && !target && document.visibilityState === 'visible') markRead(selectedId, latest.id);
      if (conversationResult.conversation.access_type === 'participants') loadParticipants(selectedId);
    }).catch((reason) => { if (!cancelled && historyVersionRef.current === historyVersion) setError(reason.message); })
      .finally(() => { if (!cancelled && historyVersionRef.current === historyVersion) setLoading(false); });
    return () => { cancelled = true; };
  }, [selectedId, messageTarget, scrollBottom, markRead, loadParticipants]);

  useEffect(() => {
    if (loading || !messageTarget || messageTarget.conversationId !== selectedId ||
        highlightedMessageId !== messageTarget.messageId) return;
    const element = document.getElementById(`message-${messageTarget.messageId}`);
    if (!element) return;
    element.scrollIntoView({ block: 'center' });
    if (!messageTarget.mention) return;
    const readTarget = () => {
      if (document.visibilityState === 'visible') markRead(selectedId, messageTarget.messageId, true);
    };
    readTarget();
    document.addEventListener('visibilitychange', readTarget);
    return () => document.removeEventListener('visibilitychange', readTarget);
  }, [loading, messageTarget, highlightedMessageId, selectedId, markRead]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        markLatestRead();
        void refreshList().catch(() => undefined);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [markLatestRead, refreshList]);

  const syncCurrent = useCallback(async () => {
    const id = selectedRef.current;
    if (!id) return;
    const historyVersion = historyVersionRef.current;
    const target = messageTargetRef.current?.conversationId === id ? messageTargetRef.current : null;
    const historyPath = target
      ? `/conversations/${id}/messages?around=${encodeURIComponent(target.messageId)}&limit=50`
      : `/conversations/${id}/messages?limit=50`;
    const hadHistory = messagesRef.current.some((message) => message.conversation_id === id);
    const [conversationResult, history] = await Promise.all([
      api<{ conversation: Conversation }>(`/conversations/${id}`),
      api<HistoryResponse>(historyPath),
    ]);
    if (selectedRef.current !== id || historyVersionRef.current !== historyVersion) return;
    for (const message of history.messages) {
      if (!target && hadHistory && !seenMessageIdsRef.current.has(message.id)) receiveMessage(message);
      rememberMessageId(seenMessageIdsRef.current, message.id);
    }
    setCurrent(conversationResult.conversation);
    const latestAlreadyRead = readMessagesRef.current.get(id) === conversationResult.conversation.last_message?.id;
    setConversations((items) => items.map((item) => item.id === id ? {
      ...item,
      ...conversationResult.conversation,
      ...(latestAlreadyRead ? { unread_count: 0, has_unread_mention: false } : {}),
    } : item));
    setMessages((items) => {
      const merged = mergeMessages(items, history.messages);
      return conversationResult.conversation.type === 'general' ? merged.slice(-500) : merged;
    });
    if (!hadHistory || target) {
      setHasMore(history.has_more);
      setNextBefore(history.next_before);
    }
    setHasNewer(Boolean(history.has_newer));
    const element = scrollRef.current;
    const nearBottom = !element || element.scrollHeight - element.scrollTop - element.clientHeight < 100;
    const latest = history.messages[history.messages.length - 1];
    if (latest && !target && !history.has_newer && nearBottom && document.visibilityState === 'visible') markRead(id, latest.id);
  }, [markRead, receiveMessage]);
  useEffect(() => { syncRef.current = syncCurrent; }, [syncCurrent]);

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    const connect = () => {
      if (stopped) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(`${protocol}//${window.location.host}/api/v1/realtime`);
      socket.onopen = () => {
        setConnected(true);
        if (delay > 1000) {
          void refreshList().catch(reason => setError(reason.message));
          if (currentRef.current?.access_type === 'participants') loadParticipants(currentRef.current.id);
        }
        delay = 1000;
        void syncRef.current().catch(() => undefined);
      };
      socket.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.event === 'message.created') receiveMessage(data.message);
          if (data.event === 'message.read') applyReadEvent(data);
          if (data.event === 'message.reactions' && data.conversation_id === selectedRef.current) applyReactions(data);
          if (data.event === 'message.updated' || data.event === 'message.deleted') {
            applyMessageMutation({ message: data.message, conversation: data.conversation });
          }
          if (data.event === 'messages.pruned') applyMessagesPruned(data.conversation, data.message_ids);
          if (data.event === 'conversation.created') setConversations((items) => items.some((item) => item.id === data.conversation.id) ? items : [data.conversation, ...items]);
          if (data.event === 'conversation.renamed') {
            const update = (item: Conversation) => item.id === data.conversation_id
              ? { ...item, title: data.title, automatic_title: false } : item;
            setConversations(items => items.map(update));
            setCurrent(item => item && update(item));
          }
          if (data.event === 'participants.updated') {
            setConversations(items => items.map(item => item.id === data.conversation_id ? data.conversation : item));
            if (data.conversation_id === selectedRef.current) {
              setParticipants(data.participants);
              setCurrent(data.conversation);
              void syncRef.current().catch(() => undefined);
              if (!data.conversation.is_participant) {
                setMembersOpen(false);
                setInviteOpen(false);
                setCallOpen(false);
                setRenameTitle(null);
                setEditingId(null);
                setDeleteTarget(null);
              }
            }
          }
          if (data.event === 'conversation.deleted' || data.event === 'conversation.left') forgetChat(data.conversation_id);
          if (data.event === 'conversation.archived') {
            setConversations((items) => items.map((item) => item.id === data.conversation_id ? { ...item, archived_at: data.archived_at } : item));
            if (currentRef.current?.id === data.conversation_id) {
              setCurrent((value) => value ? { ...value, archived_at: data.archived_at } : value);
              setMembersOpen(false);
              setInviteOpen(false);
              setRenameTitle(null);
              setEditingId(null);
              setDeleteTarget(null);
            }
          }
        } catch { /* Ignore malformed realtime frames; history remains authoritative. */ }
      };
      socket.onclose = () => {
        if (stopped) return;
        setConnected(false);
        reconnectTimer = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 10000);
      };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      socket?.close();
    };
  }, [receiveMessage, applyReadEvent, applyReactions, applyMessageMutation, applyMessagesPruned, loadParticipants, forgetChat, refreshList]);

  async function sendMessage(body: string, entity?: { external_id: string }): Promise<void> {
    const normalized = body.trim();
    const conversationId = selectedId;
    const draftRevision = body === composerValueRef.current ? draftRevisionRef.current : null;
    const targetAtStart = messageTargetRef.current?.conversationId === conversationId ? messageTargetRef.current : null;
    const pending = pendingRef.current;
    const replyToId = replyTo?.conversation_id === conversationId ? replyTo.id : undefined;
    const mentionUserIds = composerMentions.map((mention) => mention.user_id);
    const sameEntity = JSON.stringify(pending?.entity) === JSON.stringify(entity);
    const sameMentions = JSON.stringify(pending?.mentionUserIds) === JSON.stringify(mentionUserIds);
    const id = pending && pending.conversationId === conversationId && pending.body === normalized && sameEntity && sameMentions && pending.replyToId === replyToId ? pending.id : crypto.randomUUID();
    pendingRef.current = { conversationId, body: normalized, entity, replyToId, mentionUserIds, id };
    setSending(true);
    setError('');
    try {
      const result = await api<{ message: Message }>(`/conversations/${conversationId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body: normalized, client_message_id: id, entity, reply_to_message_id: replyToId, mention_user_ids: mentionUserIds }),
      });
      receiveMessage(result.message);
      pendingRef.current = null;
      if (draftRevision !== null) {
        if (selectedRef.current === conversationId && draftRevisionRef.current === draftRevision) {
          clearUnchangedDraft(draftsRef.current, conversationId, draftRevision);
          draftRevisionRef.current = nextDraftRevisionRef.current++;
          composerValueRef.current = '';
          composerMentionsRef.current = [];
          setComposer('');
          setComposerMentions([]);
          setReplyTo(null);
        } else {
          clearUnchangedDraft(draftsRef.current, conversationId, draftRevision);
        }
      }
      if (selectedRef.current === conversationId) {
        const activeTarget = messageTargetRef.current;
        if (targetAtStart && activeTarget?.conversationId === targetAtStart.conversationId && activeTarget.messageId === targetAtStart.messageId) {
          setMessageTarget(null);
        } else if (!activeTarget) {
          scrollBottom();
        }
      }
    } catch (reason) {
      setError(reason instanceof Error ? `${reason.message}. Текст сохранён — можно повторить отправку.` : 'Не удалось подтвердить отправку. Повторите попытку');
      throw reason;
    } finally { setSending(false); }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!composer.trim() || sending || !canSend) return;
    try { await sendMessage(composer); } catch { /* Error and unsent text remain visible. */ }
  }

  function startReply(message: Message) {
    setReplyTo(message);
    setError('');
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  function openReply(reply: MessageReply) {
    if (reply.unavailable) return;
    setMessageTarget({ conversationId: selectedId, messageId: reply.id });
  }

  function startEditing(message: Message) {
    setEditingId(message.id);
    setEditBody(message.body);
    setEditMentions(message.mentions);
    setError('');
  }

  function cancelEditing() {
    if (savingEdit) return;
    setEditingId(null);
    setEditBody('');
    setEditMentions([]);
  }

  async function saveEdit() {
    const message = messagesRef.current.find((item) => item.id === editingId);
    if (!message || savingEdit) return;
    const body = editBody.trim();
    if (!body && !message.entity) {
      setError('Сообщение должно содержать от 1 до 4000 символов');
      return;
    }
    setSavingEdit(true);
    setError('');
    try {
      const result = await api<MessageMutation>(`/conversations/${message.conversation_id}/messages/${message.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ body: editBody, mention_user_ids: editMentions.map((mention) => mention.user_id) }),
      });
      applyMessageMutation(result);
      setEditingId((value) => value === message.id ? null : value);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось изменить сообщение');
    } finally { setSavingEdit(false); }
  }

  async function confirmDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setError('');
    try {
      const result = await api<MessageMutation>(`/conversations/${deleteTarget.conversation_id}/messages/${deleteTarget.id}`, { method: 'DELETE' });
      applyMessageMutation(result);
      setDeleteTarget(null);
      if (editingId === deleteTarget.id) cancelEditing();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось удалить сообщение');
    } finally { setDeleting(false); }
  }

  async function openChat(contract: Contract) {
    const result = await api<{ conversation_id: string }>(`/integrations/bplus/contracts/${encodeURIComponent(contract.id)}/chat`, { method: 'POST' });
    navigate(`/chats/${result.conversation_id}`);
  }

  async function renameChat(event: FormEvent) {
    event.preventDefault();
    if (!renameTitle?.trim() || renaming) return;
    setRenaming(true);
    try {
      const { conversation } = await api<{ conversation: Conversation }>(`/conversations/${selectedId}/title`, {
        method: 'PATCH', body: JSON.stringify({ title: renameTitle.trim() }),
      });
      setConversations(items => items.map(item => item.id === conversation.id ? conversation : item));
      if (selectedRef.current !== conversation.id) return;
      setCurrent(conversation);
      setRenameTitle(null);
    } catch (reason) {
      setRenameError(reason instanceof Error ? reason.message : 'Не удалось изменить название');
    } finally { setRenaming(false); }
  }

  async function createClosedChat(ids: string[], chatTitle: string) {
    setPickerBusyId('create');
    setError('');
    try {
      const result = await api<{ conversation: Conversation }>('/conversations', {
        method: 'POST',
        body: JSON.stringify({ participant_ids: ids, title: chatTitle || undefined }),
      });
      setConversations(items => items.some(item => item.id === result.conversation.id)
        ? items.map(item => item.id === result.conversation.id ? result.conversation : item) : [result.conversation, ...items]);
      setPickerOpen(false);
      setMessageTarget(null);
      openResult(result.conversation.id);
    } finally { setPickerBusyId(null); }
  }

  async function removeMember(id: string, successor?: string) {
    const result = await api<{ participants?: Participant[]; conversation?: Conversation }>(
      `/conversations/${selectedId}/participants/${id}`, {
        method: 'DELETE', body: JSON.stringify({ successor_id: successor }),
      });
    if (id === user?.id) {
      if (user.role !== 'admin') forgetChat(selectedId);
      else {
        void refreshList().catch(reason => setError(reason.message));
        if (selectedRef.current === selectedId) navigate('/', { replace: true });
      }
    } else if (result.conversation && result.participants) {
      const chat = result.conversation;
      setConversations(items => items.map(item => item.id === chat.id ? chat : item));
      if (selectedRef.current === chat.id) {
        setCurrent(chat);
        setParticipants(result.participants);
      }
    }
  }

  async function inviteEmployees(ids: string[]) {
    if (!selectedId) return;
    setPickerBusyId('invite');
    setError('');
    try {
      const result = await api<{ participants: Participant[] }>(`/conversations/${selectedId}/participants`, {
        method: 'POST',
        body: JSON.stringify({ user_ids: ids }),
      });
      if (selectedRef.current !== selectedId) return;
      setParticipants(result.participants);
      setInviteOpen(false);
    } finally { setPickerBusyId(null); }
  }

  async function callEmployee(employee: User) {
    const token = `@${employee.display_name}`;
    const separator = composer && !/\s$/.test(composer) ? ' ' : '';
    const nextComposer = composer.includes(token) ? composer : `${composer}${separator}${token} `;
    if (nextComposer.length > 4000) {
      setError('Сообщение не должно превышать 4000 символов');
      return;
    }
    updateComposer(nextComposer);
    updateComposerMentions([
      ...composerMentions.filter((item) => item.user_id !== employee.id),
      { user_id: employee.id, display_name: employee.display_name },
    ]);
    setCallOpen(false);
    setError('');
    requestAnimationFrame(() => {
      composerRef.current?.focus();
      composerRef.current?.setSelectionRange(nextComposer.length, nextComposer.length);
    });
  }

  function openMessageResult(message: Message) {
    setMessageTarget({ conversationId: message.conversation_id, messageId: message.id });
    setMessageSearchOpen(false);
  }

  function showLatest() {
    if (messageTargetRef.current) {
      setMessageTarget(null);
    } else {
      scrollBottom();
      markLatestRead();
    }
    setNewMessages(false);
  }

  async function openExternal(id: string) {
    try { await openContract(id); } catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось открыть договор'); }
  }

  async function loadMore() {
    if (!nextBefore || loadingMore || !hasMore) return;
    const conversationId = selectedId;
    const cursor = nextBefore;
    const historyVersion = historyVersionRef.current;
    const element = scrollRef.current;
    const oldHeight = element?.scrollHeight ?? 0;
    const oldTop = element?.scrollTop ?? 0;
    setLoadingMore(true);
    try {
      const result = await api<HistoryResponse>(`/conversations/${conversationId}/messages?before=${encodeURIComponent(cursor)}&limit=50`);
      if (selectedRef.current !== conversationId || historyVersionRef.current !== historyVersion) return;
      setMessages((items) => mergeMessages(items, result.messages));
      setHasMore(result.has_more);
      setNextBefore(result.next_before);
      requestAnimationFrame(() => {
        if (element && selectedRef.current === conversationId && historyVersionRef.current === historyVersion) {
          element.scrollTop = element.scrollHeight - oldHeight + oldTop;
        }
      });
    } catch (reason) {
      if (selectedRef.current === conversationId && historyVersionRef.current === historyVersion) {
        setError(reason instanceof Error ? reason.message : 'Не удалось загрузить историю');
      }
    } finally { setLoadingMore(false); }
  }

  function onScroll(event: UIEvent<HTMLDivElement>) {
    if (event.currentTarget.scrollTop < 50 && hasMore && !loadingMore) void loadMore();
    if (event.currentTarget.scrollHeight - event.currentTarget.scrollTop - event.currentTarget.clientHeight < 100) {
      setNewMessages(false);
      markLatestRead();
    }
  }

  const activeConversation = conversations.find((item) => item.id === selectedId);
  const displayCurrent = current ?? activeConversation ?? null;
  const canSend = Boolean(displayCurrent) && !displayCurrent?.archived_at
    && (displayCurrent?.access_type !== 'participants' || displayCurrent?.is_participant);
  const participantEmployees = useMemo(() => participants.filter((item) => item.is_active).map((item) => ({
    id: item.user_id,
    login: item.login,
    display_name: item.display_name,
    role: item.role,
    is_active: item.is_active,
  })), [participants]);
  const availableMentionEmployees = displayCurrent?.access_type === 'participants'
    ? participantEmployees : undefined;
  const participantNames = participants.map((item) => item.display_name).join(', ');
  const subtitle = displayCurrent?.type === 'general'
    ? 'Единый чат всех сотрудников'
    : [
        displayCurrent?.type === 'contract' ? displayCurrent.contract?.client_name || 'Чат договора' : 'Закрытый чат',
        displayCurrent?.access_type === 'participants' ? participantNames : undefined,
      ].filter(Boolean).join(' · ');

  return <Shell>
    <main className={`chat-layout ${mobileList ? 'show-mobile-list' : ''}`}>
      <aside className="chat-sidebar">
        <div className="sidebar-heading"><div><span className="eyebrow">РАБОЧЕЕ ПРОСТРАНСТВО</span><h1>Чаты</h1></div></div>
        {mobileList && error && <div className="chat-error" role="alert"><span>{error}</span><button onClick={() => setError('')}>×</button></div>}
        <div className="sidebar-actions">
          <button className="button button-primary" onClick={() => setPickerOpen(true)}><span className="plus">+</span> Новый чат</button>
          <button className="button button-secondary" onClick={() => setContractSearchOpen(true)}>Найти договор</button>
        </div>
        <div className="chat-filter" role="search" aria-label="Поиск чатов">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" /></svg>
          <input ref={chatSearchRef} type="search" aria-label="Поиск чатов" placeholder="Поиск чатов" autoComplete="off"
            value={chatQuery} onChange={event => setChatQuery(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape') setChatQuery('');
              if (event.key === 'Enter' && chatQuery.trim() && chatResults.length) openResult(chatResults[0].conversation.id);
            }} />
          {chatQuery && <button type="button" aria-label="Очистить поиск чатов" onClick={() => { setChatQuery(''); chatSearchRef.current?.focus(); }}>×</button>}
        </div>
        <div className="conversation-list">
          {conversations.length === 0 && <div className="sidebar-skeleton"><span /><span /><span /></div>}
          {!!conversations.length && !chatResults.length && <div className="empty-state compact" role="status"><strong>Чаты не найдены</strong><p>Проверьте название, имя участника, клиента или номер договора.</p></div>}
          {chatResults.map(({ conversation, hint }) => <div key={conversation.id} className="conversation-row"><button className={`conversation-item ${conversation.id === selectedId ? 'active' : ''} ${conversation.unread_count > 0 ? 'unread' : ''}`} onClick={() => { setMessageTarget(null); openResult(conversation.id); }}>
            <span className={`conversation-icon ${conversation.type}`}><ChatIcon chat={conversation} /></span>
            <span className="conversation-copy"><span className="conversation-title"><strong title={conversation.title}>{conversation.title}</strong><span className="conversation-meta"><time>{conversation.last_message ? chatStamp(conversation.last_message.created_at, today) : ''}</time>{conversation.unread_count > 0 && <span className="unread-badge" aria-label={`Непрочитанных сообщений: ${conversation.unread_count}`}>{conversation.unread_count > 99 ? '99+' : conversation.unread_count}</span>}</span></span><small>{hint || (conversation.last_message ? `${conversation.last_message.author_name}: ${conversation.last_message.deleted_at ? 'Сообщение удалено' : conversation.last_message.body || 'Карточка договора'}` : 'Сообщений пока нет')}</small>{conversation.archived_at && <span className="archive-label">Архив</span>}</span>
          </button>
          {conversation.has_unread_mention && conversation.first_unread_mention_id && <button
            className="mention-badge" aria-label={`К первому непрочитанному упоминанию в чате «${conversation.title}»`}
            title="К первому непрочитанному упоминанию" onClick={() => {
              setMessageTarget({ conversationId: conversation.id, messageId: conversation.first_unread_mention_id!, mention: true });
              openResult(conversation.id);
            }}>@</button>}
          </div>)}
        </div>
        <div className="sidebar-note">Договоры синхронизируются с B+ только по запросу.</div>
      </aside>

      <section className="chat-main">
        {!connected && <div className="connection-banner"><span className="loader" />Восстанавливаем соединение… История сохранена.</div>}
        <header className="chat-header">
          <button className="button button-secondary mobile-chats" onClick={() => navigate('/', { replace: true })}>Чаты</button>
          <div className="chat-header-icon">{displayCurrent && <ChatIcon chat={displayCurrent} />}</div>
          <div className="chat-header-copy">
            <div className="chat-title-row"><h2 title={displayCurrent?.title}>{displayCurrent?.title ?? 'Загрузка чата…'}</h2>
              {displayCurrent?.can_rename && canSend && <button className="icon-button" aria-label="Переименовать чат" title="Переименовать чат"
                onClick={() => { setRenameError(''); setRenameTitle(displayCurrent.automatic_title ? '' : displayCurrent.title); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="M4 16 16 4l4 4L8 20l-5 1zM13 7l4 4" /></svg>
              </button>}
            </div>
            <p title={subtitle}>{displayCurrent && subtitle}</p>
          </div>
          <div className="chat-header-actions">
            {displayCurrent?.access_type === 'participants' && canSend && <button className="button button-secondary" onClick={() => { loadParticipants(selectedId); setMembersOpen(true); }}>Участники</button>}
            {displayCurrent && <button className="button button-secondary" onClick={() => setMessageSearchOpen(true)}>Поиск</button>}
            {displayCurrent?.access_type === 'participants' && displayCurrent.is_participant && !displayCurrent.archived_at && <button className="button button-secondary" onClick={() => setInviteOpen(true)}>Пригласить</button>}
            {canSend && <button className="button button-secondary" onClick={() => setCallOpen(true)}>Позвать</button>}
            {displayCurrent?.contract && <button className="button button-secondary" onClick={() => openExternal(displayCurrent.contract!.external_id)}>Открыть договор ↗</button>}
          </div>
        </header>

        {error && <div className="chat-error" role="alert"><span>{error}</span><button onClick={() => setError('')}>×</button></div>}
        <div className="messages" ref={scrollRef} onScroll={onScroll}>
          {loading && <div className="center-state"><span className="loader" />Загружаем историю…</div>}
          {!loading && messages.length === 0 && <div className="empty-state"><div className="empty-symbol">Л</div><strong>Начните разговор</strong><p>Сообщение появится у всех участников чата.</p></div>}
          {!loading && hasMore && <button className="load-more" disabled={loadingMore} onClick={loadMore}>{loadingMore ? 'Загружаем…' : 'Загрузить более ранние сообщения'}</button>}
          {messages.map((message, index) => {
            const own = message.author.id === user?.id;
            const mentioned = message.mentions.some((mention) => mention.user_id === user?.id);
            const editing = editingId === message.id;
            const canViewReceipts = !message.deleted_at && displayCurrent?.type !== 'general'
              && (own || user?.role === 'admin');
            const showActions = !editing && (canSend || canViewReceipts);
            const groups = new Map<string, NonNullable<Message['reactions']>>();
            for (const reaction of message.reactions ?? []) {
              if (!groups.has(reaction.emoji)) groups.set(reaction.emoji, []);
              groups.get(reaction.emoji)!.push(reaction);
            }
            const reacting = pendingReactions.has(message.id);
            return <Fragment key={message.id}>
              {(index === 0 || new Date(messages[index - 1].created_at).toDateString() !== new Date(message.created_at).toDateString()) &&
                <div className="day-divider"><time dateTime={message.created_at}>{dayLabel(message.created_at, today)}</time></div>}
              <article id={`message-${message.id}`} className={`message ${own ? 'own' : ''} ${mentioned ? 'mentioned' : ''} ${message.deleted_at ? 'deleted' : ''} ${highlightedMessageId === message.id ? 'search-target' : ''}`} key={message.id}>
              <div className="message-avatar">{message.author.display_name.slice(0, 1).toUpperCase()}</div>
              <div className="message-content">
                <div className="message-meta">
                  <strong>{message.author.display_name}</strong>
                  <time>{formatTime(message.created_at)}</time>
                  {message.edited_at && !message.deleted_at && <span className="edited-label">изменено</span>}
                  {own && canViewReceipts && message.read_receipts && <button type="button" className="read-receipt" onClick={() => openReceiptReaders(message)}>{receiptSummary(message)}</button>}
                </div>
                {message.deleted_at ? <div className="message-text message-deleted">Сообщение удалено</div> : <>
                  {message.reply_to && <button type="button" className={`reply-quote ${message.reply_to.unavailable ? 'unavailable' : ''}`} disabled={message.reply_to.unavailable} onClick={() => openReply(message.reply_to!)} aria-label="Перейти к исходному сообщению">
                    <strong>{message.reply_to.author?.display_name ?? 'Исходное сообщение'}</strong>
                    <span>{replyPreview(message.reply_to)}</span>
                  </button>}
                  {editing ? <form className="message-edit" onSubmit={(event) => { event.preventDefault(); void saveEdit(); }}>
                    <MentionTextarea excludeId={user?.id} availableEmployees={availableMentionEmployees} value={editBody} onChange={setEditBody} mentions={editMentions} onMentionsChange={setEditMentions} rows={3} autoFocus ariaLabel="Редактирование сообщения" onKeyDown={(event) => {
                      if (event.key === 'Escape') { event.preventDefault(); cancelEditing(); }
                      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void saveEdit(); }
                    }} />
                    <div className="message-edit-actions">
                      <span>Enter — сохранить · Esc — отменить</span>
                      <button type="button" className="button button-secondary button-small" disabled={savingEdit} onClick={cancelEditing}>Отмена</button>
                      <button className="button button-primary button-small" disabled={savingEdit || (!editBody.trim() && !message.entity)}>{savingEdit ? 'Сохраняем…' : 'Сохранить'}</button>
                    </div>
                  </form> : message.body && <MessageBody message={message} userId={user?.id} />}
                  {message.entity && <div className="contract-card"><div className="contract-card-top"><span className="contract-source">КАРТОЧКА B+</span><span>ID {message.entity.external_id}</span></div><strong>{message.entity.display_number || 'Договор'}</strong><p>{message.entity.display_title}</p><div className="contract-card-actions"><button className="button button-secondary" onClick={() => openExternal(message.entity!.external_id)}>Открыть договор ↗</button><button className="button button-primary" onClick={() => openChat({ id: message.entity!.external_id, number: message.entity!.display_number, clientName: message.entity!.display_title })}>Чат договора</button></div></div>}
                  {!editing && groups.size > 0 && <div className="reaction-list">
                    {[...groups].map(([emoji, people]) => {
                      const mine = people.some(person => person.user_id === user?.id);
                      const names = people.map(person => person.display_name).join(', ');
                      return <button type="button" key={emoji} aria-pressed={mine} title={names}
                        aria-label={`${emoji}, ${people.length}: ${names}`} disabled={!canSend || reacting}
                        onClick={() => void reactTo(message, emoji)}>{emoji} <span>{people.length}</span></button>;
                    })}
                  </div>}
                  {showActions && <div className="message-actions">
                    {canSend && <EmojiPicker reaction disabled={reacting} insert={emoji => { void reactTo(message, emoji); return true; }} />}
                    {canSend && <button className="text-button" onClick={() => startReply(message)}>Ответить</button>}
                    {canViewReceipts && <button className="text-button" onClick={() => openReceiptReaders(message)}>Кто прочитал</button>}
                    {own && canSend && <button className="text-button" onClick={() => startEditing(message)}>Изменить</button>}
                    {own && canSend && <button className="text-button danger" onClick={() => setDeleteTarget(message)}>Удалить</button>}
                  </div>}
                </>}
              </div>
            </article></Fragment>;
          })}
          {(hasNewer || messageTarget?.mention) && <button className="load-more" onClick={showLatest}>К последним сообщениям ↓</button>}
          {newMessages && <button className="new-messages" onClick={showLatest}>Новые сообщения ↓</button>}
        </div>

        <footer className="composer-wrap">
          {replyTo && replyTo.conversation_id === selectedId && canSend && <div className="reply-composer">
            <div><strong>Ответ: {replyTo.author.display_name}</strong><span>{messagePreview(replyTo)}</span></div>
            <button type="button" className="icon-button" onClick={() => setReplyTo(null)} aria-label="Отменить ответ">×</button>
          </div>}
          {displayCurrent?.archived_at ? <div className="archived-notice">Чат переведён в архив. История доступна, отправка недоступна.</div> : displayCurrent?.access_type === 'participants' && !displayCurrent.is_participant ? <div className="readonly-notice">{displayCurrent.type === 'contract' ? 'Чат договора' : 'Закрытый чат'}: режим только чтения. Отправка станет доступна после приглашения.</div> : <form className="composer" onSubmit={submit}><MentionTextarea excludeId={user?.id} availableEmployees={availableMentionEmployees} inputRef={composerRef} value={composer} onChange={updateComposer} mentions={composerMentions} onMentionsChange={updateComposerMentions} placeholder="Напишите сообщение…" ariaLabel="Текст сообщения" onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit(e); } }} /><button className="send-button" disabled={sending || !composer.trim() || !selectedId} aria-label="Отправить сообщение">{sending ? <span className="loader loader-light" /> : '→'}</button></form>}
          <div className="composer-hint">{sending ? 'Отправляется…' : 'Enter — отправить · Shift + Enter — новая строка'}<span>{composer.length}/4000</span></div>
        </footer>
      </section>
    </main>
    {deleteTarget && <Modal title="Удалить сообщение?" onClose={() => { if (!deleting) setDeleteTarget(null); }}>
      <div className="modal-body">
        <p className="field-hint">Текст и карточка договора будут удалены у всех участников. В истории останется отметка «Сообщение удалено».</p>
        <div className="modal-actions">
          <button className="button button-secondary" disabled={deleting} onClick={() => setDeleteTarget(null)}>Отмена</button>
          <button className="button button-danger" disabled={deleting} onClick={() => void confirmDelete()}>{deleting ? 'Удаляем…' : 'Удалить'}</button>
        </div>
      </div>
    </Modal>}
    {receiptTarget && <Modal title="Кто прочитал" onClose={closeReceiptReaders}>
      <div className="modal-body receipt-details">
        <p className="receipt-message-preview">{messagePreview(receiptTarget)}</p>
        {receiptLoading && <div className="center-state"><span className="loader" />Загружаем список…</div>}
        {receiptError && <div className="alert alert-error">{receiptError}</div>}
        {receiptReaders && <>
          <section className="receipt-section">
            <h3>Прочитали <span>{receiptReaders.readers.length}</span></h3>
            <ReaderList people={receiptReaders.readers} empty="Пока никто не прочитал это сообщение." />
          </section>
          {displayCurrent?.access_type === 'participants' && <section className="receipt-section">
            <h3>Не прочитали <span>{receiptReaders.unread.length}</span></h3>
            <ReaderList people={receiptReaders.unread} empty="Все участники прочитали сообщение." />
          </section>}
          {displayCurrent?.type === 'contract' && (receiptReaders.mentioned_readers.length > 0 || receiptReaders.mentioned_unread.length > 0) && <section className="receipt-section">
            <h3>Упомянутые сотрудники</h3>
            <p className="field-hint">Прочитали: {receiptReaders.mentioned_readers.length} из {receiptReaders.mentioned_readers.length + receiptReaders.mentioned_unread.length}</p>
            <ReaderList people={receiptReaders.mentioned_unread} empty="Все упомянутые сотрудники прочитали сообщение." />
          </section>}
        </>}
      </div>
    </Modal>}
    {messageSearchOpen && displayCurrent && <MessageSearch conversationId={displayCurrent.id} conversationTitle={displayCurrent.title} onClose={() => setMessageSearchOpen(false)} onSelect={openMessageResult} />}
    {contractSearchOpen && <ContractSearch allowCard={displayCurrent?.type === 'general'} onClose={() => setContractSearchOpen(false)} onOpenChat={openChat} onSendCard={async (contract) => { await sendMessage('', { external_id: contract.id }); }} />}
    {membersOpen && user && displayCurrent?.access_type === 'participants' && canSend && <ChatMembers contract={displayCurrent.type === 'contract'} members={participants} userId={user.id} onClose={() => setMembersOpen(false)} onRemove={removeMember} />}
    {renameTitle !== null && <Modal title="Переименовать чат" onClose={() => setRenameTitle(null)}>
      <form className="modal-body" onSubmit={renameChat}>
        <label>Название чата<input autoFocus maxLength={255} value={renameTitle} placeholder="Например, Отдел продаж" onChange={event => setRenameTitle(event.target.value)} /></label>
        <p className="field-hint">Новое название увидят все участники.</p>
        {renameError && <p className="alert alert-error">{renameError}</p>}
        <div className="modal-actions">
          <button type="button" className="button button-secondary" onClick={() => setRenameTitle(null)}>Отмена</button>
          <button className="button button-primary" disabled={renaming || !renameTitle.trim()}>{renaming ? 'Сохраняем…' : 'Сохранить'}</button>
        </div>
      </form>
    </Modal>}
    {pickerOpen && <EmployeePicker title="Новый закрытый чат" actionLabel="Создать чат" busyLabel="Открываем…" allowTitle hint="Выберите одного сотрудника для личной переписки или нескольких для новой группы. С указанным названием всегда создаётся отдельный чат." busy={pickerBusyId} excludeUserIds={user ? [user.id] : []} onClose={() => setPickerOpen(false)} onPickMany={createClosedChat} />}
    {callOpen && <EmployeePicker title="Позвать в обсуждение" actionLabel="Позвать" busyLabel="Добавляем…" availableEmployees={availableMentionEmployees} hint="Выберите сотрудника, допишите сообщение и отправьте его в чат." busy={pickerBusyId} excludeUserIds={[...(user ? [user.id] : []), ...composerMentions.map((mention) => mention.user_id)]} onClose={() => setCallOpen(false)} onPick={callEmployee} />}
    {inviteOpen && <EmployeePicker title="Пригласить в чат" actionLabel="Пригласить" busyLabel="Приглашаем…" hint="Отметьте одного или нескольких сотрудников. Выбор сохраняется при поиске." busy={pickerBusyId} excludeUserIds={participants.map((item) => item.user_id)} onClose={() => setInviteOpen(false)} onPickMany={inviteEmployees} />}
  </Shell>;
}
