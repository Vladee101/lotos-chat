import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { audit } from '../audit.js';
import { clearSessionCookie, createSession, requireAuth, requireCsrf, setSessionCookie } from '../auth.js';
import { config } from '../config.js';
import { pool } from '../db/index.js';
import { AppError, errors } from '../errors.js';
import { asyncRoute } from '../http.js';
import { broadcastUser, closeOtherRealtimeSessions, closeRealtimeSession } from '../realtime.js';

export const authRouter = Router();
const dummyHash = bcrypt.hashSync('invalid-password', 12);

const loginLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (_req, _res, _next, options) => {
    throw new AppError(options.statusCode, 'RATE_LIMITED', 'Слишком много попыток. Повторите позже');
  },
});

function publicUser(row: Record<string, unknown>): Record<string, unknown> {
  return { id: row.id, login: row.login, display_name: row.display_name, role: row.role };
}

authRouter.post('/login', loginLimiter, asyncRoute(async (req, res) => {
  const login = typeof req.body?.login === 'string' ? req.body.login.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!login || login.length > 100 || !password || password.length > 200) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Неверный логин или пароль');
  }
  const result = await pool.query(
    `SELECT * FROM users WHERE lower(login) = lower($1)`,
    [login],
  );
  const row = result.rows[0];
  const valid = await bcrypt.compare(password, row?.password_hash ?? dummyHash);
  if (!row || !valid) throw new AppError(401, 'INVALID_CREDENTIALS', 'Неверный логин или пароль');
  if (!row.is_active) throw new AppError(403, 'ACCOUNT_DISABLED', 'Учётная запись недоступна. Обратитесь к администратору');
  const { token, session } = await createSession(row.id);
  await pool.query('UPDATE users SET last_login_at = now() WHERE id = $1', [row.id]);
  setSessionCookie(res, token, session.expiresAt);
  res.json({ user: publicUser(row), csrf_token: session.csrfToken, expires_at: session.expiresAt.toISOString() });
}));

authRouter.get('/me', requireAuth, (req, res) => {
  const user = req.user!;
  res.json({
    user: { id: user.id, login: user.login, display_name: user.displayName, role: user.role },
    csrf_token: req.session?.csrfToken,
    expires_at: req.session?.expiresAt,
  });
});

authRouter.post('/logout', requireAuth, requireCsrf, asyncRoute(async (req, res) => {
  await pool.query('DELETE FROM sessions WHERE id = $1', [req.session?.id]);
  closeRealtimeSession(req.session?.id ?? '');
  clearSessionCookie(res);
  res.json({ ok: true });
}));

authRouter.post('/change-password', requireAuth, requireCsrf, asyncRoute(async (req, res) => {
  const currentPassword = typeof req.body?.current_password === 'string' ? req.body.current_password : '';
  const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';
  if (newPassword.length < 12 || newPassword.length > 200) {
    throw errors.validation('Новый пароль должен содержать от 12 до 200 символов');
  }
  const result = await pool.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [req.user?.id]);
  if (!result.rows[0] || !(await bcrypt.compare(currentPassword, result.rows[0].password_hash))) {
    throw errors.validation('Неверный текущий пароль');
  }
  const passwordHash = await bcrypt.hash(newPassword, config.bcryptRounds);
  await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, req.user?.id]);
  await pool.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [req.user?.id, req.session?.id]);
  broadcastUser('user.password_changed', req.user?.id ?? '');
  closeOtherRealtimeSessions(req.user?.id ?? '', req.session?.id ?? '');
  await audit(req, 'user.password_changed', 'user', req.user?.id ?? null);
  res.json({ ok: true });
}));
