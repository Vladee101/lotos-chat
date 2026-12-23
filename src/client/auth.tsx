import { syncBadge } from './badge';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, setCsrfToken, type User } from './api';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  startupError: boolean;
  retrySession: () => void;
  login: (login: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [startupError, setStartupError] = useState(false);
  const [sessionAttempt, setSessionAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setStartupError(false);
    const timeout = window.setTimeout(() => controller.abort(), 10_000);

    api<{ user: User; csrf_token: string }>('/auth/me', { signal: controller.signal })
      .then((result) => {
        if (!active) return;
        setUser(result.user);
        setCsrfToken(result.csrf_token);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setUser(null);
        setStartupError(!(reason instanceof ApiError && reason.status === 401));
      })
      .finally(() => {
        window.clearTimeout(timeout);
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [sessionAttempt]);

  useEffect(() => {
    const unauthorized = () => { syncBadge([]); setUser(null); };
    window.addEventListener('auth:unauthorized', unauthorized);
    return () => window.removeEventListener('auth:unauthorized', unauthorized);
  }, []);

  const value = useMemo<AuthContextValue>(() => ({
    user,
    loading,
    startupError,
    retrySession: () => setSessionAttempt((attempt) => attempt + 1),
    async login(login, password) {
      const result = await api<{ user: User; csrf_token: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ login, password }),
      });
      setCsrfToken(result.csrf_token);
      setUser(result.user);
    },
    async logout() {
      try { await api('/auth/logout', { method: 'POST' }); } finally {
        syncBadge([]);
        setCsrfToken('');
        setUser(null);
      }
    },
  }), [user, loading, startupError]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('AuthProvider is missing');
  return value;
}
