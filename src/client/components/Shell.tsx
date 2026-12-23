import { useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import ChangePassword from './ChangePassword';
import PushSettings from './PushSettings';
import Brand from './Brand';

export default function Shell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  async function signOut() {
    await logout();
    navigate('/login');
  }
  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand"><Brand /></Link>
        <nav className="main-nav"><NavLink to="/">Чаты</NavLink>{user?.role === 'admin' && <NavLink to="/admin">Администрирование</NavLink>}</nav>
        <div className="profile-wrap">
          <button className="profile-button" onClick={() => setMenuOpen(!menuOpen)} aria-expanded={menuOpen}><span className="avatar">{user?.display_name?.slice(0, 1).toUpperCase()}</span><span className="profile-name">{user?.display_name}</span><span className="chevron">⌄</span></button>
          {menuOpen && <div className="profile-menu"><strong>{user?.display_name}</strong><small>{user?.role === 'admin' ? 'Администратор' : 'Сотрудник'}</small><button onClick={() => { setPasswordOpen(true); setMenuOpen(false); }}>Сменить пароль</button><button onClick={() => { setPushOpen(true); setMenuOpen(false); }}>Уведомления</button><button onClick={signOut}>Выйти</button></div>}
        </div>
      </header>
      {children}
      {pushOpen && <PushSettings onClose={() => setPushOpen(false)} />}
      {passwordOpen && <ChangePassword onClose={() => setPasswordOpen(false)} />}
    </div>
  );
}
