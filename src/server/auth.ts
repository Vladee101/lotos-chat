import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { config } from './config.js';
import { pool } from './db/index.js';
import { errors } from './errors.js';
import type { AuthSession, AuthUser } from './types.js';

export const sessionCookie = 'lotos_session';

interface SessionRow {
  id: string;
  csrf_token: string;
  expires_at: Date;
  user_id: string;
  login: string;
  display_name: string;
  role: 'employee' | 'admin';
  is_active: boolean;
}

export function hashSessionToken(token: string): string {
  return createHmac('sha256', config.sessionSecret).update(token).digest('hex');
}

export function parseCookies(header = ''): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const item of header.split(';')) {
    const separator = item.indexOf('=');
    if (separator < 1) continue;
    try {
      cookies[item.slice(0, separator).trim()] = decodeURIComponent(item.slice(separator + 1).trim());
    } catch {
      continue;
    }
  }
  return cookies;
}

export function setSessionCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(sessionCookie, token, {
    httpOnly: true,
    secure: config.env === 'production',
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(sessionCookie, {
    httpOnly: true,
    secure: config.env === 'production',
    sameSite: 'lax',
    path: '/',
  });
}

export async function createSession(userId: string): Promise<{ token: string; session: AuthSession }> {
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + config.sessionTtlHours * 3_600_000);
  await pool.query('DELETE FROM sessions WHERE expires_at <= now()');
  const result = await pool.query<{ id: string }>(
    `INSERT INTO sessions (token_hash, csrf_token, user_id, expires_at)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [hashSessionToken(token), csrfToken, userId, expiresAt],
  );
  return { token, session: { id: result.rows[0].id, csrfToken, expiresAt } };
}

export async function resolveSession(token?: string): Promise<{ user: AuthUser; session: AuthSession } | null> {
  if (!token) return null;
  const result = await pool.query<SessionRow>(
    `SELECT s.id, s.csrf_token, s.expires_at, u.id AS user_id,
            u.login, u.display_name, u.role, u.is_active
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashSessionToken(token)],
  );
  const row = result.rows[0];
  if (!row) return null;
  if (!row.is_active) {
    await pool.query('DELETE FROM sessions WHERE user_id = $1', [row.user_id]);
    return null;
  }
  return {
    user: {
      id: row.user_id,
      login: row.login,
      displayName: row.display_name,
      role: row.role,
      isActive: row.is_active,
    },
    session: { id: row.id, csrfToken: row.csrf_token, expiresAt: row.expires_at },
  };
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const resolved = await resolveSession(parseCookies(req.headers.cookie)[sessionCookie]);
    if (!resolved) throw errors.auth();
    req.user = resolved.user;
    req.session = resolved.session;
    next();
  } catch (error) {
    next(error);
  }
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (req.user?.role !== 'admin') return next(errors.access());
  next();
}

export function requireCsrf(req: Request, _res: Response, next: NextFunction): void {
  const expected = req.session?.csrfToken;
  const received = req.get('x-csrf-token');
  if (!expected || !received) return next(errors.access());
  const expectedBuffer = Buffer.from(expected);
  const receivedBuffer = Buffer.from(received);
  if (expectedBuffer.length !== receivedBuffer.length || !timingSafeEqual(expectedBuffer, receivedBuffer)) {
    return next(errors.access());
  }
  next();
}

export function verifyOrigin(req: Request, _res: Response, next: NextFunction): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next();
  try {
    if (new URL(origin).origin !== new URL(config.appOrigin).origin) return next(errors.access());
    next();
  } catch {
    next(errors.access());
  }
}
