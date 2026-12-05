import { useState, type FormEvent } from 'react';
import { api } from '../api';
import Modal from './Modal';

export default function ChangePassword({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (next !== confirmation) return setError('Пароли не совпадают');
    setLoading(true);
    try {
      await api('/auth/change-password', { method: 'POST', body: JSON.stringify({ current_password: current, new_password: next }) });
      setDone(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось сменить пароль');
    } finally { setLoading(false); }
  }
  return <Modal title="Смена пароля" onClose={onClose}>{done ? <div className="modal-body"><div className="alert alert-success">Пароль изменён. Другие сеансы завершены.</div><button className="button button-primary button-full" onClick={onClose}>Готово</button></div> : <form className="modal-body form-stack" onSubmit={submit}><label>Текущий пароль<input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></label><label>Новый пароль<input type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} required /><small>Не менее 12 символов</small></label><label>Повторите новый пароль<input type="password" autoComplete="new-password" minLength={12} value={confirmation} onChange={(e) => setConfirmation(e.target.value)} required /></label>{error && <div className="alert alert-error">{error}</div>}<button className="button button-primary button-full" disabled={loading}>{loading ? 'Сохраняем…' : 'Сменить пароль'}</button></form>}</Modal>;
}
