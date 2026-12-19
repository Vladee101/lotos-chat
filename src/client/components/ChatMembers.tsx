import { useState } from 'react';
import type { Participant } from '../api';
import Modal from './Modal';

export default function ChatMembers({ members, userId, contract, onClose, onRemove }: {
  contract: boolean;
  members: Participant[];
  userId: string;
  onClose: () => void;
  onRemove: (id: string, successor?: string) => Promise<void>;
}) {
  const [target, setTarget] = useState<Participant | null>(null);
  const [successor, setSuccessor] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const me = members.find(person => person.user_id === userId);
  const owner = me?.member_role === 'owner';
  const leaving = target?.user_id === userId;
  const others = members.filter(person => person.user_id !== userId && person.is_active);
  const transfer = leaving && owner && others.length > 0;

  async function confirm() {
    if (!target || busy) return;
    setBusy(true);
    setError('');
    try {
      await onRemove(target.user_id, transfer ? successor : undefined);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось изменить состав чата');
    } finally { setBusy(false); }
  }

  return <Modal title={target ? leaving ? 'Выйти из чата?' : 'Удалить участника?' : 'Участники чата'} onClose={() => { if (!busy) onClose(); }}>
    <div className="modal-body">
      {!target ? <>
        <div className="employee-list">
          {members.map(person => <div className="employee-item" key={person.user_id}>
            <div className="employee-copy">
              <strong>{person.display_name}{person.user_id === userId && ' (вы)'}</strong>
              <small>{person.member_role === 'owner' ? 'Владелец' : person.login}{!person.is_active && ' · Неактивен'}</small>
            </div>
            {owner && person.user_id !== userId && <button type="button" className="text-button danger" onClick={() => setTarget(person)}>Удалить</button>}
          </div>)}
        </div>
        {me ? <div className="modal-actions"><button className="button button-danger" onClick={() => setTarget(me)}>Выйти из чата</button></div>
          : <p role="alert">Не удалось загрузить состав чата. Откройте список повторно.</p>}
      </> : <>
        {!leaving && <strong>{target.display_name} · {target.login}</strong>}
        <p>{target.role === 'admin'
          ? 'После выхода администратор сохранит доступ к истории в режиме чтения.'
          : leaving ? others.length ? 'Вы потеряете доступ к переписке до повторного приглашения.' : 'Вы потеряете доступ к переписке.'
          : 'Сотрудник потеряет доступ к переписке до повторного приглашения.'} Сообщения сохранятся.</p>
        {transfer && <label>Новый владелец
          <select value={successor} onChange={event => setSuccessor(event.target.value)}>
            <option value="">Выберите участника</option>
            {others.map(person => <option key={person.user_id} value={person.user_id}>{person.display_name} ({person.login})</option>)}
          </select>
          <small>{contract ? 'Владелец сможет удалять участников. Название останется привязано к договору.' : 'Владелец сможет переименовывать чат и удалять участников.'}</small>
        </label>}
        {leaving && !others.length && <p>Вы последний активный участник. Чат перейдёт в архив.{contract && ' Повторное открытие договора через B+ не создаст новый чат.'}</p>}
        {error && <p role="alert" className="alert alert-error">{error}</p>}
        <div className="modal-actions member-confirm">
          <button className="button button-secondary" disabled={busy} onClick={() => { setTarget(null); setSuccessor(''); setError(''); }}>Отмена</button>
          <button className="button button-danger" disabled={busy || (transfer && !successor)} onClick={() => void confirm()}>
            {busy ? 'Сохраняем…' : leaving ? 'Выйти' : 'Удалить'}
          </button>
        </div>
      </>}
    </div>
  </Modal>;
}
