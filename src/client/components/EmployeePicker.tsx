import { useEffect, useState } from 'react';
import { api, type User } from '../api';
import Modal from './Modal';

export default function EmployeePicker({ title, actionLabel, busyLabel, allowTitle = false, busy, excludeUserIds = [], availableEmployees, hint = 'В каталоге только активные сотрудники. Выберите того, кого нужно пригласить в закрытый чат.', onClose, onPick }: {
  title: string;
  actionLabel: string;
  busyLabel: string;
  allowTitle?: boolean;
  busy: string | null;
  excludeUserIds?: string[];
  availableEmployees?: User[];
  hint?: string;
  onClose: () => void;
  onPick: (employee: User, chatTitle: string) => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [chatTitle, setChatTitle] = useState('');
  const [employees, setEmployees] = useState<User[]>(availableEmployees ?? []);
  const [loading, setLoading] = useState(!availableEmployees);
  const [error, setError] = useState('');

  useEffect(() => {
    if (availableEmployees) {
      setEmployees(availableEmployees);
      setLoading(false);
      setError('');
      return;
    }
    let cancelled = false;
    api<{ users: User[] }>('/users')
      .then((result) => { if (!cancelled) setEmployees(result.users); })
      .catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'Не удалось загрузить каталог сотрудников'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [availableEmployees]);

  const excluded = new Set(excludeUserIds);
  const normalized = query.trim().toLowerCase();
  // Поля страхуются от undefined: отсутствие данных сотрудника не должно ломать весь интерфейс.
  const filtered = employees
    .filter((employee) => !excluded.has(employee.id))
    .filter((employee) => !normalized
      || (employee.display_name ?? '').toLowerCase().includes(normalized)
      || (employee.login ?? '').toLowerCase().includes(normalized));

  return <Modal title={title} onClose={onClose} wide>
    <div className="modal-body employee-picker">
      {allowTitle && <label>Название чата<input value={chatTitle} onChange={(event) => setChatTitle(event.target.value)} maxLength={255} placeholder="Оставьте пустым — «Чат с …»" aria-label="Название закрытого чата" /></label>}
      <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Имя или логин сотрудника" aria-label="Поиск сотрудника" />
      <p className="field-hint">{hint}</p>
      {error && <div className="alert alert-error">{error}<button className="text-button" onClick={() => setError('')}>×</button></div>}
      <div className="search-results employee-list">
        {loading && <div className="center-state"><span className="loader" />Загружаем каталог…</div>}
        {!loading && filtered.length === 0 && <div className="empty-state compact"><strong>Сотрудники не найдены</strong><p>Измените запрос или уточните имя сотрудника.</p></div>}
        {!loading && filtered.map((employee) => <article className="employee-item" key={employee.id}>
          <span className="avatar">{(employee.display_name ?? employee.login ?? '?').slice(0, 1).toUpperCase()}</span>
          <div className="employee-copy"><strong>{employee.display_name}</strong><small>{employee.login ?? ''}{employee.role === 'admin' ? ' · Администратор' : ''}</small></div>
          <button className="button button-primary button-small" disabled={Boolean(busy)} onClick={() => void onPick(employee, chatTitle.trim())}>{busy === employee.id ? busyLabel : actionLabel}</button>
        </article>)}
      </div>
    </div>
  </Modal>;
}