import { Router } from 'express';
import { requireAuth } from '../auth.js';
import { pool } from '../db/index.js';
import { asyncRoute } from '../http.js';

export const usersRouter = Router();
usersRouter.use(requireAuth);

// Каталог активных сотрудников для создания закрытых чатов и приглашений.
usersRouter.get('/', asyncRoute(async (req, res) => {
  const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const values: unknown[] = [];
  let condition = 'WHERE u.is_active = true';
  if (search) {
    values.push(`%${search.replace(/([\\%_])/g, '\\$1')}%`);
    condition += ` AND (u.display_name ILIKE $1 ESCAPE '\\' OR u.login ILIKE $1 ESCAPE '\\')`;
  }
  const result = await pool.query(
    `SELECT u.id, u.login, u.display_name, u.role FROM users u ${condition} ORDER BY u.display_name, u.id`,
    values,
  );
  res.json({ users: result.rows });
}));