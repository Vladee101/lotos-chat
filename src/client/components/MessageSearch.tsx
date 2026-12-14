import { useState, type FormEvent } from 'react';
import { api, formatDateTime, type Message } from '../api';
import Modal from './Modal';

interface SearchResponse {
  messages: Message[];
  has_more: boolean;
  next_before: string | null;
}

export default function MessageSearch({ conversationId, conversationTitle, onClose, onSelect }: {
  conversationId: string;
  conversationTitle: string;
  onClose: () => void;
  onSelect: (message: Message) => void;
}) {
  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [error, setError] = useState('');

  async function runSearch(value: string, before: string | null) {
    if (before) setLoadingMore(true); else setLoading(true);
    setError('');
    try {
      const cursor = before ? `&before=${encodeURIComponent(before)}` : '';
      const result = await api<SearchResponse>(`/conversations/${conversationId}/messages/search?q=${encodeURIComponent(value)}&limit=20${cursor}`);
      setMessages((current) => before ? [...current, ...result.messages] : result.messages);
      setActiveQuery(value);
      setHasMore(result.has_more);
      setNextBefore(result.next_before);
    } catch (reason) {
      if (!before) setMessages([]);
      setError(reason instanceof Error ? reason.message : 'Не удалось выполнить поиск');
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }

  function search(event: FormEvent) {
    event.preventDefault();
    const value = query.trim();
    if (!value || loading || loadingMore) return;
    setSearched(true);
    void runSearch(value, null);
  }

  return <Modal title="Поиск в чате" onClose={onClose} wide>
    <div className="modal-body">
      <form className="search-form" onSubmit={search}>
        <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} maxLength={200} placeholder="Ключевые слова" aria-label="Ключевые слова" />
        <button className="button button-primary" disabled={loading || loadingMore || !query.trim()}>{loading ? 'Ищем…' : 'Найти'}</button>
      </form>
      <p className="field-hint">Поиск без учёта регистра в чате «{conversationTitle}». Если указано несколько слов, сообщение должно содержать каждое из них.</p>
      {error && <div className="alert alert-error">{error}<button className="text-button" onClick={() => void runSearch(activeQuery || query.trim(), null)}>Повторить</button></div>}
      <div className="search-results">
        {loading && <div className="center-state"><span className="loader" />Ищем сообщения…</div>}
        {!loading && searched && !error && messages.length === 0 && <div className="empty-state compact"><strong>Сообщения не найдены</strong><p>Измените или сократите запрос.</p></div>}
        {!loading && messages.map((message) => <button type="button" className="message-search-result" key={message.id} onClick={() => onSelect(message)}>
          <span className="message-search-meta"><strong>{message.author.display_name}</strong><time>{formatDateTime(message.created_at)}</time></span>
          <span className="message-search-text">{message.body}</span>
          <span className="message-search-open">Перейти к сообщению →</span>
        </button>)}
        {!searched && <div className="empty-state compact"><strong>Найдите нужное сообщение</strong><p>Можно ввести слово, часть слова или несколько слов через пробел.</p></div>}
        {hasMore && !loading && <button className="button button-secondary button-full" disabled={loadingMore} onClick={() => void runSearch(activeQuery, nextBefore)}>{loadingMore ? 'Загружаем…' : 'Показать ещё'}</button>}
      </div>
    </div>
  </Modal>;
}
