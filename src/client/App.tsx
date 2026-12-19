import HolidayTrim from './components/HolidayTrim';
import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth';
import ChatPage from './components/ChatPage';
import AdminPage from './components/AdminPage';
import ErrorBoundary from './components/ErrorBoundary';
import LoginPage from './components/LoginPage';

function Protected({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="app-loading"><span className="loader" />Загружаем приложение…</div>;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return children;
}

function RoutesView() {
  const { user, loading, startupError, retrySession } = useAuth();
  if (startupError) return (
    <main className="app-loading">
      <div className="error-boundary" role="alert">
        <strong>Не удалось проверить соединение</strong>
        <p>Проверьте подключение к интернету и попробуйте ещё раз.</p>
        <button className="button button-primary" onClick={retrySession}>Повторить</button>
      </div>
    </main>
  );
  return (
    <Routes>
      <Route path="/login" element={!loading && user ? <Navigate to="/" replace /> : <LoginPage />} />
      <Route path="/" element={<Protected><ChatPage /></Protected>} />
      <Route path="/chats/:conversationId" element={<Protected><ChatPage /></Protected>} />
      <Route path="/admin" element={<Protected><AdminPage /></Protected>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  return <ErrorBoundary><AuthProvider><HolidayTrim /><RoutesView /></AuthProvider></ErrorBoundary>;
}
