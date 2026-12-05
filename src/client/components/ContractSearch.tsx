import { useState, type FormEvent } from 'react';
import { api, type Contract } from '../api';
import Modal from './Modal';

export default function ContractSearch({ onClose, onOpenChat, onSendCard, allowCard }: {
  onClose: () => void;
  onOpenChat: (contract: Contract) => Promise<void>;
  onSendCard: (contract: Contract) => Promise<void>;
  allowCard: boolean;
}) {
  const [query, setQuery] = useState('');
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');

  async function search(event?: FormEvent) {
    event?.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    setError('');
    setSearched(true);
    try {
      const result = await api<{ contracts: Contract[] }>(`/integrations/bplus/contracts?q=${encodeURIComponent(query.trim())}&limit=10`);
      setContracts(result.contracts);
    } catch (reason) {
      setContracts([]);
      setError(reason instanceof Error ? reason.message : 'Не удалось выполнить поиск');
    } finally { setLoading(false); }
  }

  async function action(contract: Contract, kind: 'chat' | 'card') {
    setBusyId(`${contract.id}-${kind}`);
    setError('');
    try {
      if (kind === 'chat') await onOpenChat(contract);
      else await onSendCard(contract);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось выполнить действие');
    } finally { setBusyId(''); }
  }

  return <Modal title="Найти договор в B+" onClose={onClose} wide>
    <div className="modal-body">
      <form className="search-form" onSubmit={search}><input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Номер договора или имя клиента" /><button className="button button-primary" disabled={loading || !query.trim()}>{loading ? 'Ищем…' : 'Найти'}</button></form>
      <p className="field-hint">Если номер повторяется, выберите нужную запись по внутреннему ID и клиенту.</p>
      {error && <div className="alert alert-error">{error}<button className="text-button" onClick={() => search()}>Повторить</button></div>}
      <div className="search-results">
        {loading && <div className="center-state"><span className="loader" />Запрашиваем актуальные данные B+…</div>}
        {!loading && searched && !error && contracts.length === 0 && <div className="empty-state"><strong>Договоры не найдены</strong><p>Измените запрос и попробуйте снова.</p></div>}
        {!loading && contracts.map((contract) => <article className="contract-result" key={contract.id}>
          <div className="contract-result-main"><span className="contract-source">B+ · ID {contract.id}</span><strong>{contract.number || 'Без номера'}</strong><span>{contract.clientName}</span>{contract.amount !== undefined && <small>Сумма: {contract.amount} · Оплачено: {contract.paid ?? '—'} · Остаток: {contract.rest ?? '—'}</small>}</div>
          <div className="contract-result-actions">{allowCard && <button className="button button-secondary" disabled={Boolean(busyId)} onClick={() => action(contract, 'card')}>{busyId === `${contract.id}-card` ? 'Отправляем…' : 'В общий чат'}</button>}<button className="button button-primary" disabled={Boolean(busyId)} onClick={() => action(contract, 'chat')}>{busyId === `${contract.id}-chat` ? 'Открываем…' : 'Чат договора'}</button></div>
        </article>)}
        {!searched && <div className="empty-state compact"><strong>Начните с номера или клиента</strong><p>Данные запрашиваются напрямую через серверную интеграцию.</p></div>}
      </div>
    </div>
  </Modal>;
}
