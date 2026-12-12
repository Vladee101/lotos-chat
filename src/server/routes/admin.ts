import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { audit } from '../audit.js';
import { requireAdmin, requireAuth, requireCsrf } from '../auth.js';
import { config } from '../config.js';
import { clearGeneralChat, listConversations } from '../conversations.js';
import { pool, withTransaction } from '../db/index.js';
import { errors } from '../errors.js';
import { asyncRoute } from '../http.js';
import { broadcastConversation, broadcastUser } from '../realtime.js';
import { requiredString, uuid } from '../validators.js';

export const adminRouter = Router();
adminRouter.use(requireAuth, requireAdmin);
adminRouter.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  return requireCsrf(req, res, next);
});

function userJson(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    login: row.login,
    display_name: row.display_name,
    role: row.role,
    is_active: row.is_active,
    last_login_at: row.last_login_at,
    created_at: row.created_at,
  };
}

adminRouter.get('/users', asyncRoute(async (_req, res) => {
  const result = await pool.query('SELECT * FROM users WHERE deleted_at IS NULL ORDER BY is_active DESC, display_name, id');
  res.json({ users: result.rows.map(userJson) });
}));

adminRouter.post('/users', asyncRoute(async (req, res) => {
  const login = requiredString(req.body?.login, 'login', 100);
  if (!/^[a-zA-Z0-9._-]{3,100}$/.test(login)) {
    throw errors.validation('Логин должен содержать от 3 до 100 символов: латинские буквы, цифры, точки, дефисы и подчёркивания');
  }
  const displayName = requiredString(req.body?.display_name, 'display_name', 150);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const role = req.body?.role ?? 'employee';
  if (password.length < 12 || password.length > 200) throw errors.validation('Временный пароль должен содержать от 12 до 200 символов');
  if (!['employee', 'admin'].includes(role)) throw errors.validation('Некорректная роль');
  const passwordHash = await bcrypt.hash(password, config.bcryptRounds);
  try {
    const result = await pool.query(
      `INSERT INTO users (login, display_name, password_hash, role)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [login, displayName, passwordHash, role],
    );
    await audit(req, 'admin.user_created', 'user', result.rows[0].id, { role });
    res.status(201).json({ user: userJson(result.rows[0]) });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') throw errors.conflict('Пользователь с таким логином уже существует');
    throw error;
  }
}));

adminRouter.patch('/users/:id', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'user_id');
  const targetResult = await pool.query('SELECT * FROM users WHERE id = $1 AND deleted_at IS NULL', [id]);
  const target = targetResult.rows[0];
  if (!target) throw errors.notFound('USER_NOT_FOUND', 'Пользователь не найден');
  const role = req.body?.role ?? target.role;
  const isActive = req.body?.is_active ?? target.is_active;
  const displayName = req.body?.display_name === undefined
    ? target.display_name : requiredString(req.body.display_name, 'display_name', 150);
  if (!['employee', 'admin'].includes(role) || typeof isActive !== 'boolean') throw errors.validation('Некорректные параметры пользователя');
  if (target.role === 'admin' && target.is_active && (role !== 'admin' || !isActive)) {
    const otherAdmins = await pool.query<{ count: string }>(
      `SELECT count(*) FROM users WHERE role = 'admin' AND is_active = true AND id <> $1`,
      [id],
    );
    if (Number(otherAdmins.rows[0].count) === 0) {
      throw errors.conflict('Нельзя заблокировать или понизить роль последнего активного администратора');
    }
  }
  let passwordHash = target.password_hash;
  const passwordChanged = req.body?.password !== undefined;
  if (passwordChanged) {
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (password.length < 12 || password.length > 200) throw errors.validation('Временный пароль должен содержать от 12 до 200 символов');
    passwordHash = await bcrypt.hash(password, config.bcryptRounds);
  }
  const result = await pool.query(
    `UPDATE users SET role = $1, is_active = $2, display_name = $3, password_hash = $4
     WHERE id = $5 RETURNING *`,
    [role, isActive, displayName, passwordHash, id],
  );
  const changes: string[] = [];
  if (role !== target.role) changes.push('role');
  if (isActive !== target.is_active) changes.push('is_active');
  if (displayName !== target.display_name) changes.push('display_name');
  if (passwordChanged) changes.push('password');
  await audit(req, 'admin.user_updated', 'user', id, { changes, role, is_active: isActive });
  if (!isActive || passwordChanged) {
    await pool.query('DELETE FROM sessions WHERE user_id = $1', [id]);
    broadcastUser('user.deactivated', id);
  }
  res.json({ user: userJson(result.rows[0]) });
}));

// Удаление сотрудника — необратимое обезличивание учётной записи. Физическое удаление строки
// невозможно: messages.author_id, admin_audit_log.actor_id и conversations.created_by связаны
// RESTRICT-внешними ключами, а история сообщений и журнал действий должны сохраняться.
adminRouter.delete('/users/:id', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'user_id');
  if (id === req.user!.id) throw errors.conflict('Нельзя удалить собственную учётную запись');
  const targetResult = await pool.query('SELECT * FROM users WHERE id = $1 AND deleted_at IS NULL', [id]);
  const target = targetResult.rows[0];
  if (!target) throw errors.notFound('USER_NOT_FOUND', 'Пользователь не найден');
  const passwordHash = await bcrypt.hash(randomBytes(24).toString('base64url'), config.bcryptRounds);
  const result = await pool.query(
    `UPDATE users
     SET login = 'deleted-' || $2::text,
         display_name = 'Удалённый сотрудник',
         password_hash = $3,
         is_active = false,
         last_login_at = NULL,
         deleted_at = now()
     WHERE id = $1 AND deleted_at IS NULL
     RETURNING *`,
    [id, id, passwordHash],
  );
  await pool.query('DELETE FROM sessions WHERE user_id = $1', [id]);
  await audit(req, 'admin.user_deleted', 'user', id, {
    login: target.login,
    display_name: target.display_name,
    role: target.role,
  });
  broadcastUser('user.deactivated', id);
  res.json({ user: userJson(result.rows[0]) });
}));

adminRouter.get('/conversations', asyncRoute(async (req, res) => {
  res.json({ conversations: await listConversations(req.user!) });
}));

adminRouter.patch('/conversations/:id', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'conversation_id');
  if (req.body?.archived !== true) throw errors.validation('Поддерживается только архивирование');
  const result = await pool.query(
    `UPDATE conversations SET archived_at = COALESCE(archived_at, now())
     WHERE id = $1 AND type = 'contract' RETURNING id, archived_at`,
    [id],
  );
  if (!result.rows[0]) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат договора не найден');
  await audit(req, 'admin.conversation_archived', 'conversation', id);
  await broadcastConversation('conversation.archived', id, { archived_at: result.rows[0].archived_at });
  res.json({ conversation_id: id, archived_at: result.rows[0].archived_at });
}));

adminRouter.delete('/conversations/:id', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'conversation_id');
  const deleted = await withTransaction(async (client) => {
    const conversationResult = await client.query(
      `SELECT c.id, c.type, c.access_type, c.title, cc.external_contract_id
       FROM conversations c
       LEFT JOIN contract_chats cc ON cc.conversation_id = c.id
       WHERE c.id = $1 FOR UPDATE OF c`,
      [id],
    );
    const conversation = conversationResult.rows[0];
    if (!conversation || conversation.type === 'general') {
      throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
    }
    const recipients = await client.query<{ id: string }>(
      `SELECT u.id FROM users u
       WHERE u.is_active = true AND (
         u.role = 'admin' OR $2 = 'all_employees' OR EXISTS (
           SELECT 1 FROM conversation_participants cp
           WHERE cp.conversation_id = $1 AND cp.user_id = u.id
         )
       )`,
      [id, conversation.access_type],
    );
    await client.query('DELETE FROM conversations WHERE id = $1', [id]);
    return { conversation, recipientIds: recipients.rows.map((row) => row.id) };
  });
  await audit(req, 'admin.conversation_deleted', 'conversation', id, {
    title: deleted.conversation.title,
    type: deleted.conversation.type,
    external_contract_id: deleted.conversation.external_contract_id,
  });
  for (const userId of deleted.recipientIds) broadcastUser('conversation.deleted', userId, { conversation_id: id });
  res.json({ conversation_id: id });
}));

// Очистка общего чата: безвозвратное удаление всех его сообщений. Только для type = 'general'.
adminRouter.post('/conversations/general/clear', asyncRoute(async (req, res) => {
  const result = await clearGeneralChat();
  await audit(req, 'admin.general_chat_cleared', 'conversation', result.conversationId, {
    message_count: result.messageCount,
  });
  res.json({ conversation_id: result.conversationId, message_count: result.messageCount });
}));

adminRouter.get('/audit-log', asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT a.id, a.action, a.target_type, a.target_id, a.metadata, a.created_at,
            u.display_name AS actor_name
     FROM admin_audit_log a LEFT JOIN users u ON u.id = a.actor_id
     ORDER BY a.created_at DESC, a.id DESC LIMIT 100`,
  );
  res.json({ entries: result.rows });
}));
