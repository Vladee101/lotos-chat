import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../auth';
import { api, formatDateTime, type Conversation, type User } from '../api';
import Modal from './Modal';
import Shell from './Shell';

interface AuditEntry {
  id: string;
  action: string;
  target_type: string;
  target_id: string;
  actor_name: string | null;
  created_at: string;
}

const auditNames: Record<string, string> = {
  'admin.user_created': 'Создание пользователя',
  'admin.user_updated': 'Изменение пользователя',
  'admin.user_deleted': 'Удаление сотрудника',
  'admin.conversation_archived': 'Архивирование чата',
  'admin.conversation_deleted': 'Удаление чата',
  'admin.general_chat_cleared': 'Очистка общего чата',
  'user.password_changed': 'Смена пароля',
};

export default function AdminPage() {
  const { user: currentUser } = useAuth();
  const [tab, setTab] = useState<'users' | 'chats' | 'closed' | 'general' | 'audit'>('users');
  const [users, setUsers] = useState<User[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [closedChats, setClosedChats] = useState<Conversation[]>([]);
  const [generalChat, setGeneralChat] = useState<Conversation | null>(null);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState('');
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [success, setSuccess] = useState('');
  const [form, setForm] = useState({ login: '', display_name: '', password: '', role: 'employee' });

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      if (tab === 'users') {
        const result = await api<{ users: User[] }>('/admin/users');
        setUsers(result.users);
      } else if (tab === 'chats' || tab === 'closed' || tab === 'general') {
        const result = await api<{ conversations: Conversation[] }>('/admin/conversations');
        setConversations(result.conversations.filter((item) => item.type === 'contract'));
        setClosedChats(result.conversations.filter((item) => item.type === 'closed'));
        setGeneralChat(result.conversations.find((item) => item.type === 'general') ?? null);
      } else {
        const result = await api<{ entries: AuditEntry[] }>('/admin/audit-log');
        setEntries(result.entries);
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось загрузить данные'); }
    finally { setLoading(false); }
  }, [tab]);

  useEffect(() => { void load(); }, [load]);

  async function createUser(event: FormEvent) {
    event.preventDefault();
    // Предупреждение о формате логина показывается внутри окна, без обращения к серверу.
    if (!/^[a-zA-Z0-9._-]{3,100}$/.test(form.login.trim())) {
      setCreateError('Логин должен содержать от 3 до 100 символов: латинские буквы, цифры, точки, дефисы и подчёркивания');
      return;
    }
    setSaving(true);
    setError('');
    setCreateError('');
    try {
      await api('/admin/users', { method: 'POST', body: JSON.stringify(form) });
      setCreateOpen(false);
      setForm({ login: '', display_name: '', password: '', role: 'employee' });
      await load();
    } catch (reason) { setCreateError(reason instanceof Error ? reason.message : 'Не удалось создать пользователя'); }
    finally { setSaving(false); }
  }

  async function updateUser(user: User, changes: Record<string, unknown>) {
    setError('');
    try {
      await api(`/admin/users/${user.id}`, { method: 'PATCH', body: JSON.stringify(changes) });
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось изменить пользователя'); }
  }

  async function toggleUser(user: User) {
    const action = user.is_active ? 'заблокировать' : 'восстановить';
    if (!window.confirm(`Вы уверены, что хотите ${action} пользователя ${user.display_name}?`)) return;
    await updateUser(user, { is_active: !user.is_active });
  }

  async function resetPassword(user: User) {
    const password = window.prompt(`Новый временный пароль для ${user.display_name} (не менее 12 символов):`);
    if (!password) return;
    await updateUser(user, { password });
  }

  async function removeUser(target: User) {
    const confirmed = window.confirm(
      `Удалить сотрудника ${target.display_name}? Учётная запись будет удалена и обезличена: имя заменится на «Удалённый сотрудник», вход под его данными станет невозможен. Его сообщения и записи журнала сохранятся. Действие необратимо; чтобы временно отключить доступ, используйте блокировку.`,
    );
    if (!confirmed) return;
    setError('');
    try {
      await api(`/admin/users/${target.id}`, { method: 'DELETE' });
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось удалить сотрудника'); }
  }

  async function clearGeneral() {
    if (!window.confirm('Очистить общий чат? Все сообщения будут удалены у всех сотрудников безвозвратно. Действие нельзя отменить.')) return;
    setClearing(true);
    setError('');
    setSuccess('');
    try {
      const result = await api<{ conversation_id: string; message_count: number }>('/admin/conversations/general/clear', { method: 'POST' });
      setSuccess('Общий чат очищен: удалено сообщений — ' + result.message_count + '.');
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось очистить общий чат'); }
    finally { setClearing(false); }
  }

  async function archive(conversation: Conversation) {
    if (!window.confirm(`Архивировать «${conversation.title}»? История сохранится, отправка сообщений станет недоступна.`)) return;
    setError('');
    try {
      await api(`/admin/conversations/${conversation.id}`, { method: 'PATCH', body: JSON.stringify({ archived: true }) });
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось архивировать чат'); }
  }

  async function remove(conversation: Conversation) {
    const confirmed = conversation.type === 'closed'
      ? window.confirm(`Удалить закрытый чат «${conversation.title}» безвозвратно? Все сообщения будут удалены у участников. Действие необратимо.`)
      : window.confirm(`Удалить «${conversation.title}» безвозвратно? Все сообщения и карточки в этом чате будут удалены. При архивировании история сохраняется, при удалении — нет.`);
    if (!confirmed) return;
    setDeletingId(conversation.id);
    setError('');
    try {
      await api(`/admin/conversations/${conversation.id}`, { method: 'DELETE' });
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось удалить чат'); }
    finally { setDeletingId(null); }
  }

  return <Shell><main className="admin-page">
    <div className="admin-heading"><div><span className="eyebrow">УПРАВЛЕНИЕ СИСТЕМОЙ</span><h1>Администрирование</h1><p>Пользователи, чаты и журнал действий.</p></div>{tab === 'users' && <button className="button button-primary" onClick={() => { setCreateError(''); setCreateOpen(true); }}>+ Создать пользователя</button>}</div>
    <div className="admin-tabs"><button className={tab === 'users' ? 'active' : ''} onClick={() => setTab('users')}>Пользователи</button><button className={tab === 'chats' ? 'active' : ''} onClick={() => setTab('chats')}>Чаты договоров</button><button className={tab === 'closed' ? 'active' : ''} onClick={() => setTab('closed')}>Закрытые чаты</button><button className={tab === 'general' ? 'active' : ''} onClick={() => setTab('general')}>Общий чат</button><button className={tab === 'audit' ? 'active' : ''} onClick={() => setTab('audit')}>Журнал действий</button></div>
    {error && <div className="alert alert-error">{error}<button className="text-button" onClick={load}>Повторить</button></div>}
    {success && <div className="alert alert-success" role="status">{success}</div>}
    <section className="admin-card">
      {loading ? <div className="center-state"><span className="loader" />Загружаем данные…</div> : <>
        {tab === 'users' && <div className="table-wrap"><table className="data-table"><thead><tr><th>Сотрудник</th><th>Логин</th><th>Роль</th><th>Состояние</th><th>Последний вход</th><th>Действия</th></tr></thead><tbody>{users.map((user) => <tr key={user.id}><td><div className="user-cell"><span className="avatar">{user.display_name.slice(0, 1).toUpperCase()}</span><strong>{user.display_name}</strong></div></td><td>{user.login}</td><td><select aria-label={`Роль ${user.display_name}`} value={user.role} onChange={(e) => updateUser(user, { role: e.target.value })}><option value="employee">Сотрудник</option><option value="admin">Администратор</option></select></td><td><span className={`status-badge ${user.is_active ? 'active' : 'blocked'}`}>{user.is_active ? 'Активен' : 'Заблокирован'}</span></td><td>{formatDateTime(user.last_login_at)}</td><td><div className="table-actions"><button className="text-button" onClick={() => resetPassword(user)}>Сбросить пароль</button><button className={`text-button ${user.is_active ? 'danger' : ''}`} onClick={() => toggleUser(user)}>{user.is_active ? 'Заблокировать' : 'Восстановить'}</button>{user.id !== currentUser?.id && <button className="text-button danger" onClick={() => removeUser(user)}>Удалить</button>}</div></td></tr>)}</tbody></table></div>}
        {tab === 'chats' && (conversations.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th>Договор</th><th>Клиент</th><th>Последняя активность</th><th>Состояние</th><th /></tr></thead><tbody>{conversations.map((conversation) => <tr key={conversation.id}><td><strong>{conversation.contract?.number || conversation.title}</strong><small className="table-subline">ID {conversation.contract?.external_id}</small></td><td>{conversation.contract?.client_name}</td><td>{formatDateTime(conversation.last_activity_at)}</td><td><span className={`status-badge ${conversation.archived_at ? 'blocked' : 'active'}`}>{conversation.archived_at ? 'Архив' : 'Активен'}</span></td><td><div className="table-actions">{!conversation.archived_at && <button className="button button-secondary button-small" disabled={deletingId === conversation.id} onClick={() => archive(conversation)}>Архивировать</button>}<button className="button button-danger button-small" disabled={deletingId === conversation.id} onClick={() => remove(conversation)}>{deletingId === conversation.id ? 'Удаляем…' : 'Удалить'}</button></div></td></tr>)}</tbody></table></div> : <div className="empty-state compact"><strong>Чаты договоров появятся здесь</strong><p>Они создаются автоматически при первом обращении к договору.</p></div>)}
        {tab === 'closed' && (closedChats.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th>Название</th><th>Последняя активность</th><th>Состояние</th><th /></tr></thead><tbody>{closedChats.map((conversation) => <tr key={conversation.id}><td><strong>{conversation.title}</strong></td><td>{formatDateTime(conversation.last_activity_at)}</td><td><span className={`status-badge ${conversation.archived_at ? 'blocked' : 'active'}`}>{conversation.archived_at ? 'Архив' : 'Активен'}</span></td><td><div className="table-actions"><button className="button button-danger button-small" disabled={deletingId === conversation.id} onClick={() => remove(conversation)}>{deletingId === conversation.id ? 'Удаляем…' : 'Удалить'}</button></div></td></tr>)}</tbody></table></div> : <div className="empty-state compact"><strong>Закрытые чаты появятся здесь</strong><p>Они создаются сотрудниками из каталога коллег.</p></div>)}
        {tab === 'general' && <div className="general-chat-card">{generalChat ? <>
          <div className="user-cell"><span className="avatar">Л</span><div><strong>Общий чат</strong><small className="table-subline">Единый чат всех сотрудников · хранит последние 500 сообщений</small></div></div>
          <p>Последняя активность: {formatDateTime(generalChat.last_activity_at)}</p>
          <div className="general-chat-actions"><button className="button button-danger" disabled={clearing} onClick={() => clearGeneral()}>{clearing ? 'Очищаем…' : 'Очистить чат'}</button><p>Все сообщения будут удалены у всех сотрудников безвозвратно, включая карточки договоров. Сам чат останется, история начнётся заново. Действие фиксируется в журнале.</p></div>
        </> : <div className="empty-state compact"><strong>Общий чат не найден</strong></div>}</div>}
        {tab === 'audit' && <div className="audit-list">{entries.length === 0 && <div className="empty-state compact"><strong>Записей пока нет</strong></div>}{entries.map((entry) => <div className="audit-entry" key={entry.id}><div><strong>{auditNames[entry.action] ?? entry.action}</strong><span>{entry.actor_name ?? 'Система'} · {entry.target_type} {entry.target_id ?? ''}</span></div><time>{formatDateTime(entry.created_at)}</time></div>)}</div>}
      </>}
    </section>
    {createOpen && <Modal title="Новый пользователь" onClose={() => { setCreateError(''); setCreateOpen(false); }}><form className="modal-body form-stack" onSubmit={createUser}>{createError && <div className="alert alert-error" role="alert">{createError}<button className="text-button" onClick={() => setCreateError('')}>×</button></div>}<label>Имя сотрудника<input autoFocus value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} required maxLength={150} /></label><label>Логин<input autoComplete="off" value={form.login} onChange={(e) => setForm({ ...form, login: e.target.value })} required maxLength={100} /><small>От 3 символов: латинские буквы, цифры, точка, дефис, подчёркивание.</small></label><label>Временный пароль<input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required minLength={12} /><small>Не менее 12 символов. Передайте пароль сотруднику по защищённому каналу.</small></label><label>Роль<select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="employee">Сотрудник</option><option value="admin">Администратор</option></select></label><button className="button button-primary button-full" disabled={saving}>{saving ? 'Создаём…' : 'Создать пользователя'}</button></form></Modal>}
  </main></Shell>;
}
