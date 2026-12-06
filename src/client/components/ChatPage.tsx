import { useCallback, useEffect, useRef, useState, type FormEvent, type UIEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth';
import { api, formatTime, openContract, type Conversation, type Contract, type Message } from '../api';
import { playMessageNotification } from '../notificationSound';
import ContractSearch from './ContractSearch';
import Shell from './Shell';

function mergeMessages(current: Message[], incoming: Message[]): Message[] {
  const map = new Map<string, Message>();
  for (const message of [...current, ...incoming]) map.set(message.id, message);
  return Array.from(map.values()).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}

export default function ChatPage() {
  const params = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState(params.conversationId ?? '');
  const [current, setCurrent] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [connected, setConnected] = useState(true);
  const [composer, setComposer] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [newMessages, setNewMessages] = useState(false);
  const [mobileList, setMobileList] = useState(false);
  const selectedRef = useRef(selectedId);
  const currentRef = useRef(current);
  const messagesRef = useRef(messages);
  const seenMessageIdsRef = useRef(new Set<string>());
  const readMessagesRef = useRef(new Map<string, string>());
  const syncRef = useRef<() => Promise<void>>(async () => {});
  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef<{ body: string; entity?: unknown; id: string } | null>(null);

  useEffect(() => { selectedRef.current = selectedId; }, [selectedId]);
  useEffect(() => { currentRef.current = current; }, [current]);
  useEffect(() => { messagesRef.current = messages; }, [messages]);

  const scrollBottom = useCallback(() => {
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      setNewMessages(false);
    });
  }, []);

  const markRead = useCallback((conversationId: string, messageId: string) => {
    if (readMessagesRef.current.get(conversationId) === messageId) return;
    readMessagesRef.current.set(conversationId, messageId);
    setConversations((items) => items.map((item) => item.id === conversationId ? { ...item, unread_count: 0 } : item));
    void api(`/conversations/${conversationId}/read`, {
      method: 'POST',
      body: JSON.stringify({ message_id: messageId }),
    }).catch(() => {
      if (readMessagesRef.current.get(conversationId) === messageId) readMessagesRef.current.delete(conversationId);
    });
  }, []);

  const markLatestRead = useCallback(() => {
    const conversationId = selectedRef.current;
    const latest = messagesRef.current[messagesRef.current.length - 1];
    if (conversationId && latest?.conversation_id === conversationId) markRead(conversationId, latest.id);
  }, [markRead]);

  const receiveMessage = useCallback((message: Message) => {
    const isNew = !seenMessageIdsRef.current.has(message.id);
    const isOwn = message.author.id === user?.id;
    const isSelected = message.conversation_id === selectedRef.current;
    seenMessageIdsRef.current.add(message.id);
    if (isNew && !isOwn) playMessageNotification();
    const element = isSelected ? scrollRef.current : null;
    const nearBottom = !element || element.scrollHeight - element.scrollTop - element.clientHeight < 100;
    const shouldMarkRead = isNew && isSelected && nearBottom && document.visibilityState === 'visible';
    setConversations((items) => items.map((item) => item.id === message.conversation_id ? {
      ...item,
      last_activity_at: message.created_at,
      last_message: { body: message.body || 'Карточка договора', author_name: message.author.display_name, created_at: message.created_at },
      unread_count: shouldMarkRead ? 0 : (item.unread_count ?? 0) + (isNew && !isOwn ? 1 : 0),
    } : item));
    if (shouldMarkRead) markRead(message.conversation_id, message.id);
    if (!isSelected) return;
    setMessages((items) => mergeMessages(items, [message]));
    if (nearBottom) scrollBottom(); else setNewMessages(true);
  }, [markRead, scrollBottom, user?.id]);

  useEffect(() => {
    let cancelled = false;
    if (params.conversationId) {
      setSelectedId(params.conversationId);
      return;
    }
    setLoading(true);
    api<{ conversation: Conversation }>('/conversations/general')
      .then((result) => { if (!cancelled) setSelectedId(result.conversation.id); })
      .catch((reason) => setError(reason.message));
    return () => { cancelled = true; };
  }, [params.conversationId]);

  useEffect(() => {
    api<{ conversations: Conversation[] }>('/conversations')
      .then((result) => setConversations(result.conversations.map((item) => readMessagesRef.current.has(item.id) ? { ...item, unread_count: 0 } : item)))
      .catch((reason) => setError(reason.message));
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    setMessages([]);
    setCurrent(null);
    setNewMessages(false);
    Promise.all([
      api<{ conversation: Conversation }>(`/conversations/${selectedId}`),
      api<{ messages: Message[]; has_more: boolean; next_before: string | null }>(`/conversations/${selectedId}/messages?limit=50`),
    ]).then(([conversationResult, history]) => {
      if (cancelled) return;
      for (const message of history.messages) seenMessageIdsRef.current.add(message.id);
      setCurrent(conversationResult.conversation);
      setMessages(history.messages);
      setHasMore(history.has_more);
      setNextBefore(history.next_before);
      scrollBottom();
      const latest = history.messages[history.messages.length - 1];
      if (latest) markRead(selectedId, latest.id);
    }).catch((reason) => { if (!cancelled) setError(reason.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [selectedId, scrollBottom, markRead]);

  useEffect(() => {
    const onVisibilityChange = () => {
      const element = scrollRef.current;
      const nearBottom = !element || element.scrollHeight - element.scrollTop - element.clientHeight < 100;
      if (document.visibilityState === 'visible' && nearBottom) markLatestRead();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [markLatestRead]);

  const syncCurrent = useCallback(async () => {
    const id = selectedRef.current;
    if (!id) return;
    const latest = messagesRef.current[messagesRef.current.length - 1];
    if (!latest) return;
    const cursor = encodeURIComponent(`${latest.created_at}|${latest.id}`);
    const result = await api<{ messages: Message[] }>(`/conversations/${id}/messages?after=${cursor}&limit=100`);
    for (const message of result.messages) receiveMessage(message);
  }, [receiveMessage]);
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
        delay = 1000;
        void syncRef.current().catch(() => undefined);
      };
      socket.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.event === 'message.created') receiveMessage(data.message);
          if (data.event === 'conversation.created') setConversations((items) => items.some((item) => item.id === data.conversation.id) ? items : [data.conversation, ...items]);
          if (data.event === 'conversation.archived') {
            setConversations((items) => items.map((item) => item.id === data.conversation_id ? { ...item, archived_at: data.archived_at } : item));
            if (currentRef.current?.id === data.conversation_id) setCurrent((value) => value ? { ...value, archived_at: data.archived_at } : value);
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
  }, [receiveMessage]);

  async function sendMessage(body: string, entity?: { external_id: string }): Promise<void> {
    const normalized = body.trim();
    const pending = pendingRef.current;
    const sameEntity = JSON.stringify(pending?.entity) === JSON.stringify(entity);
    const id = pending && pending.body === normalized && sameEntity ? pending.id : crypto.randomUUID();
    pendingRef.current = { body: normalized, entity, id };
    setSending(true);
    setError('');
    try {
      const result = await api<{ message: Message }>(`/conversations/${selectedId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body: normalized, client_message_id: id, entity }),
      });
      receiveMessage(result.message);
      pendingRef.current = null;
      setComposer('');
      scrollBottom();
    } catch (reason) {
      setError(reason instanceof Error ? `${reason.message}. Текст сохранён — можно повторить отправку.` : 'Не удалось подтвердить отправку. Повторите попытку');
      throw reason;
    } finally { setSending(false); }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!composer.trim() || sending || current?.archived_at) return;
    try { await sendMessage(composer); } catch { /* Error and unsent text remain visible. */ }
  }

  async function openChat(contract: Contract) {
    const result = await api<{ conversation_id: string }>(`/integrations/bplus/contracts/${encodeURIComponent(contract.id)}/chat`, { method: 'POST' });
    navigate(`/chats/${result.conversation_id}`);
    setMobileList(false);
  }

  async function openExternal(id: string) {
    try { await openContract(id); } catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось открыть договор'); }
  }

  async function loadMore() {
    if (!nextBefore || loadingMore || !hasMore) return;
    const element = scrollRef.current;
    const oldHeight = element?.scrollHeight ?? 0;
    const oldTop = element?.scrollTop ?? 0;
    setLoadingMore(true);
    try {
      const result = await api<{ messages: Message[]; has_more: boolean; next_before: string | null }>(`/conversations/${selectedId}/messages?before=${encodeURIComponent(nextBefore)}&limit=50`);
      setMessages((items) => mergeMessages(result.messages, items));
      setHasMore(result.has_more);
      setNextBefore(result.next_before);
      requestAnimationFrame(() => { if (element) element.scrollTop = element.scrollHeight - oldHeight + oldTop; });
    } catch (reason) { setError(reason.message); } finally { setLoadingMore(false); }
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

  return <Shell>
    <main className={`chat-layout ${mobileList ? 'show-mobile-list' : ''}`}>
      <aside className="chat-sidebar">
        <div className="sidebar-heading"><div><span className="eyebrow">РАБОЧЕЕ ПРОСТРАНСТВО</span><h1>Чаты</h1></div><button className="icon-button mobile-close" onClick={() => setMobileList(false)}>×</button></div>
        <button className="button button-primary button-full find-contract" onClick={() => setSearchOpen(true)}><span className="plus">+</span> Найти договор</button>
        <div className="conversation-list">
          {conversations.length === 0 && <div className="sidebar-skeleton"><span /><span /><span /></div>}
          {conversations.map((conversation) => <button key={conversation.id} className={`conversation-item ${conversation.id === selectedId ? 'active' : ''} ${conversation.unread_count > 0 ? 'unread' : ''}`} onClick={() => { navigate(`/chats/${conversation.id}`); setMobileList(false); }}>
            <span className={`conversation-icon ${conversation.type}`}>{conversation.type === 'general' ? 'Л' : 'Д'}</span>
            <span className="conversation-copy"><span className="conversation-title"><strong>{conversation.title}</strong><span className="conversation-meta"><time>{conversation.last_message ? formatTime(conversation.last_message.created_at) : ''}</time>{conversation.unread_count > 0 && <span className="unread-badge" aria-label={`Непрочитанных сообщений: ${conversation.unread_count}`}>{conversation.unread_count > 99 ? '99+' : conversation.unread_count}</span>}</span></span><small>{conversation.last_message ? `${conversation.last_message.author_name}: ${conversation.last_message.body}` : 'Сообщений пока нет'}</small>{conversation.archived_at && <span className="archive-label">Архив</span>}</span>
          </button>)}
        </div>
        <div className="sidebar-note">Договоры синхронизируются с B+ только по запросу.</div>
      </aside>

      <section className="chat-main">
        {!connected && <div className="connection-banner"><span className="loader" />Восстанавливаем соединение… История сохранена.</div>}
        <header className="chat-header">
          <button className="button button-secondary mobile-chats" onClick={() => setMobileList(true)}>Чаты</button>
          <div className="chat-header-icon">{displayCurrent?.type === 'contract' ? 'Д' : 'Л'}</div>
          <div className="chat-header-copy"><h2>{displayCurrent?.title ?? 'Загрузка чата…'}</h2><p>{displayCurrent?.type === 'contract' ? displayCurrent.contract?.client_name : 'Единый чат всех сотрудников'}</p></div>
          {displayCurrent?.contract && <button className="button button-secondary" onClick={() => openExternal(displayCurrent.contract!.external_id)}>Открыть договор ↗</button>}
        </header>

        {error && <div className="chat-error" role="alert"><span>{error}</span><button onClick={() => setError('')}>×</button></div>}
        <div className="messages" ref={scrollRef} onScroll={onScroll}>
          {loading && <div className="center-state"><span className="loader" />Загружаем историю…</div>}
          {!loading && messages.length === 0 && <div className="empty-state"><div className="empty-symbol">Л</div><strong>Начните разговор</strong><p>Сообщение появится у всех участников чата.</p></div>}
          {!loading && hasMore && <button className="load-more" disabled={loadingMore} onClick={loadMore}>{loadingMore ? 'Загружаем…' : 'Загрузить более ранние сообщения'}</button>}
          {messages.map((message) => <article className={`message ${message.author.id === user?.id ? 'own' : ''}`} key={message.id}>
            <div className="message-avatar">{message.author.display_name.slice(0, 1).toUpperCase()}</div>
            <div className="message-content"><div className="message-meta"><strong>{message.author.display_name}</strong><time>{formatTime(message.created_at)}</time></div>{message.body && <div className="message-text">{message.body}</div>}{message.entity && <div className="contract-card"><div className="contract-card-top"><span className="contract-source">КАРТОЧКА B+</span><span>ID {message.entity.external_id}</span></div><strong>{message.entity.display_number || 'Договор'}</strong><p>{message.entity.display_title}</p><div className="contract-card-actions"><button className="button button-secondary" onClick={() => openExternal(message.entity!.external_id)}>Открыть договор ↗</button><button className="button button-primary" onClick={() => openChat({ id: message.entity!.external_id, number: message.entity!.display_number, clientName: message.entity!.display_title })}>Чат договора</button></div></div>}</div>
          </article>)}
          {newMessages && <button className="new-messages" onClick={() => { scrollBottom(); markLatestRead(); }}>Новые сообщения ↓</button>}
        </div>

        <footer className="composer-wrap">
          {current?.archived_at ? <div className="archived-notice">Чат переведён в архив. История доступна, отправка недоступна.</div> : <form className="composer" onSubmit={submit}><textarea value={composer} onChange={(e) => setComposer(e.target.value)} placeholder="Напишите сообщение…" maxLength={4000} rows={1} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit(e); } }} /><button className="send-button" disabled={sending || !composer.trim() || !selectedId} aria-label="Отправить сообщение">{sending ? <span className="loader loader-light" /> : '→'}</button></form>}
          <div className="composer-hint">{sending ? 'Отправляется…' : 'Enter — отправить · Shift + Enter — новая строка'}<span>{composer.length}/4000</span></div>
        </footer>
      </section>
    </main>
    {searchOpen && <ContractSearch allowCard={displayCurrent?.type === 'general'} onClose={() => setSearchOpen(false)} onOpenChat={openChat} onSendCard={async (contract) => { await sendMessage('', { external_id: contract.id }); }} />}
  </Shell>;
}
