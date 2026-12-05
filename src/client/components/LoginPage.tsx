import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [loginValue, setLoginValue] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      await login(loginValue, password);
      navigate(location.state?.from ?? '/', { replace: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось войти');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-brand">
        <div className="brand-mark brand-mark-large">Л</div>
        <div><div className="eyebrow">ЛОТОС · ВНУТРЕННЯЯ СИСТЕМА</div><h1>Рабочие разговоры.<br />Всё в нужном месте.</h1><p>Общайтесь с командой и обсуждайте договоры с сохранением общей истории.</p></div>
        <div className="login-feature"><span>01</span><div><strong>Единое пространство</strong><small>Общий чат сотрудников</small></div></div>
        <div className="login-feature"><span>02</span><div><strong>Договор — свой чат</strong><small>Постоянная связь с карточкой B+</small></div></div>
      </section>
      <section className="login-form-wrap">
        <form className="login-form" onSubmit={submit}>
          <div className="mobile-login-logo"><div className="brand-mark">Л</div><strong>Лотос</strong></div>
          <div className="eyebrow">ДОБРО ПОЖАЛОВАТЬ</div>
          <h2>Войти в чат</h2>
          <p>Используйте учётную запись корпоративного чата.</p>
          <label>Логин<input autoComplete="username" autoFocus value={loginValue} onChange={(e) => setLoginValue(e.target.value)} placeholder="Введите логин" required /></label>
          <label>Пароль<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Введите пароль" required /></label>
          {error && <div className="alert alert-error" role="alert">{error}</div>}
          <button className="button button-primary button-full" disabled={loading}>{loading ? <><span className="loader loader-light" />Выполняется вход…</> : 'Войти'}</button>
          <small className="login-help">Нет доступа? Обратитесь к администратору.</small>
        </form>
      </section>
    </main>
  );
}
