import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import Brand, { VolcanoIcon } from './Brand';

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
        <div className="login-brand-lockup"><Brand large /></div>
        <VolcanoIcon className="login-landscape" />
        <div className="login-copy"><div className="eyebrow">ЛОТОС ГРУПП · ВНУТРЕННЯЯ СИСТЕМА</div><h1>Работа движется.<br />Команда — на связи.</h1><p>Общий чат, обсуждения договоров и закрытые переписки — в одном надёжном пространстве.</p></div>
        <div className="login-features"><span>Единая история</span><span>Живые обсуждения</span><span>Контроль доступа</span></div>
      </section>
      <section className="login-form-wrap">
        <form className="login-form" onSubmit={submit}>
          <div className="mobile-login-logo"><Brand /></div>
          <div className="eyebrow">ДОБРО ПОЖАЛОВАТЬ</div>
          <h2>С возвращением</h2>
          <p>Войдите в корпоративный мессенджер с помощью своей учётной записи.</p>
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
