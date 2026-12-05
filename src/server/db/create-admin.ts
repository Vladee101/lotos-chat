import bcrypt from 'bcryptjs';
import { pool } from './index.js';
import { config } from '../config.js';

async function createAdmin(): Promise<void> {
  const login = process.env.ADMIN_LOGIN?.trim();
  const password = process.env.ADMIN_PASSWORD;
  const displayName = process.env.ADMIN_DISPLAY_NAME?.trim() || 'Администратор';
  if (!login || !password || password.length < 12) {
    throw new Error('Set ADMIN_LOGIN and ADMIN_PASSWORD (at least 12 characters)');
  }
  const passwordHash = await bcrypt.hash(password, config.bcryptRounds);
  const result = await pool.query(
    `INSERT INTO users (login, display_name, password_hash, role)
     VALUES ($1, $2, $3, 'admin')
     ON CONFLICT (lower(login)) DO NOTHING
     RETURNING id, login, role`,
    [login, displayName, passwordHash],
  );
  if (result.rowCount === 0) {
    console.log('User already exists; no changes made');
  } else {
    console.log(`Administrator created: ${result.rows[0].login}`);
  }
  await pool.end();
}

createAdmin().catch(async (error) => {
  console.error(error.message);
  await pool.end();
  process.exitCode = 1;
});
