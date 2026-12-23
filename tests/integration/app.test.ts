import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http, { type Server } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { WebSocket } from 'ws';

const databaseUrl = process.env.DATABASE_URL ?? 'postgresql://lotoschat:lotoschat@127.0.0.1:55432/lotoschat_test';
const parsedDatabaseUrl = new URL(databaseUrl);
if (!['127.0.0.1', 'localhost'].includes(parsedDatabaseUrl.hostname) || !parsedDatabaseUrl.pathname.endsWith('_test')) {
  throw new Error('Интеграционные тесты запускаются только на локальной базе с суффиксом _test');
}
process.env.DATABASE_URL = databaseUrl;
process.env.NODE_ENV = 'development';
const vapid = (await import('web-push')).generateVAPIDKeys();
process.env.VAPID_SUBJECT = 'https://example.org';
process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
process.env.APP_ORIGIN = 'http://127.0.0.1:5173';
process.env.SESSION_SECRET = 'integration-tests-only-session-secret';
process.env.BPLUS_MOCK = 'true';
process.env.BPLUS_OPEN_URL_TEMPLATE = 'https://lotos.b-plus.pro/view_line2.php?table=181&line={id}&back_url=41gvwqAf';

const { createApp } = await import('../../src/server/app.js');
const { pool } = await import('../../src/server/db/index.js');
const { closeRealtime, handleUpgrade } = await import('../../src/server/realtime.js');
const { createSession } = await import('../../src/server/auth.js');

const adminId = 'a1d5a7f5-19b0-403d-a0a9-28d98eb109a7';
const employeeId = '4c60f206-2e35-4f4a-b0db-c8c7402f0c6f';
const blockedUserId = '5b18b566-27c4-4c58-97ca-6c652f16a631';
const passwordUserId = '3a56cd0e-b168-4a43-a697-fb093cd04b6a';
const colleagueId = '7b2e5f11-3c24-4a5d-9e8f-1a2b3c4d5e6f';
const password = 'IntegrationPass!2026';
let server: Server;
let adminAgent: ReturnType<typeof request.agent>;
let employeeAgent: ReturnType<typeof request.agent>;
let colleagueAgent: ReturnType<typeof request.agent>;
let adminCsrf = '';
let employeeCsrf = '';
let colleagueCsrf = '';
let generalId = '';

async function login(agent: ReturnType<typeof request.agent>, loginValue: string) {
  const response = await agent.post('/api/v1/auth/login').send({ login: loginValue, password });
  assert.equal(response.status, 200);
  assert.equal(response.body.user.login, loginValue);
  assert.equal(response.body.user.password_hash, undefined);
  assert.ok(response.body.csrf_token);
  return response.body.csrf_token as string;
}

async function fetchLogin(loginValue: string) {
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const response = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: loginValue, password }),
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  const payload = await response.json();
  assert.ok(cookie);
  assert.ok(payload.csrf_token);
  return { baseUrl, cookie, csrfToken: payload.csrf_token as string };
}

async function openRealtime(cookie: string) {
  const address = server.address() as AddressInfo;
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/v1/realtime`, {
    headers: { Cookie: cookie, Origin: process.env.APP_ORIGIN! },
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return socket;
}

function realtimeClosed(socket: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Тайм-аут закрытия WebSocket')), 3000);
    socket.once('close', (code, reason) => {
      clearTimeout(timeout);
      resolve({ code, reason: reason.toString() });
    });
  });
}

function waitForRealtime<T>(socket: WebSocket, matches: (payload: T) => boolean): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off('message', onMessage);
      reject(new Error('Тайм-аут WebSocket'));
    }, 3000);
    const onMessage = (data: import('ws').RawData) => {
      const payload = JSON.parse(data.toString()) as T;
      if (!matches(payload)) return;
      clearTimeout(timeout);
      socket.off('message', onMessage);
      resolve(payload);
    };
    socket.on('message', onMessage);
  });
}

before(async () => {
  await pool.query('DROP SCHEMA public CASCADE');
  await pool.query('CREATE SCHEMA public');
  for (const name of ['001_initial.sql', '002_unread.sql', '003_message_editing.sql', '004_general_message_retention.sql', '005_conversation_deletion.sql', '006_closed_chats.sql', '007_user_deletion.sql', '008_replies_mentions.sql', '009_private_contract_chats.sql', '010_message_reactions.sql', '011_closed_chat_titles.sql', '012_closed_chat_membership.sql', '013_read_checkpoints.sql', '014_web_push.sql']) {
    const migration = await readFile(path.resolve('migrations', name), 'utf8');
    if (name === '011_closed_chat_titles.sql') {
      await pool.query(`INSERT INTO users (id, login, display_name, password_hash) VALUES
        ($1, 'legacy-owner', 'Создатель', 'unused'), ($2, 'legacy-member', 'Иванов', 'unused')`,
        [employeeId, colleagueId]);
      await pool.query(`WITH chats AS (
        INSERT INTO conversations (type, access_type, title, created_by) VALUES
          ('closed', 'participants', 'Чат с Иванов', $1),
          ('closed', 'participants', 'Чат с отделом продаж', $1) RETURNING id
        ) INSERT INTO conversation_participants (conversation_id, user_id, member_role)
          SELECT id, $1, 'owner' FROM chats UNION ALL SELECT id, $2::uuid, 'member' FROM chats`,
        [employeeId, colleagueId]);
    }
    await pool.query(migration);
    if (name === '011_closed_chat_titles.sql') {
      const legacy = await pool.query("SELECT title, automatic_title FROM conversations WHERE created_by = $1", [employeeId]);
      assert.deepEqual(Object.fromEntries(legacy.rows.map(row => [row.title, row.automatic_title])), {
        'Чат с Иванов': true, 'Чат с отделом продаж': false,
      });
      await pool.query('DELETE FROM conversations WHERE created_by = $1', [employeeId]);
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[employeeId, colleagueId]]);
    }
    if (name === '003_message_editing.sql') {
      await pool.query(
        "INSERT INTO users (id, login, display_name, password_hash) VALUES ($1, 'migration-user', 'Проверка миграции', 'unused')",
        [adminId],
      );
      const seeded = await pool.query<{ id: string; body: string }>(
        `INSERT INTO messages (conversation_id, author_id, body, client_message_id, created_at)
         SELECT c.id, $1, 'Миграция ' || n, 'migration-overflow-' || n,
                now() - ((506 - n) * interval '1 millisecond')
         FROM conversations c, generate_series(1, 505) AS n
         WHERE c.type = 'general'
         RETURNING id, body`,
        [adminId],
      );
      const oldest = seeded.rows.find((row) => row.body === 'Миграция 1');
      assert.ok(oldest);
      const general = await pool.query<{ id: string }>("SELECT id FROM conversations WHERE type = 'general'");
      generalId = general.rows[0].id;
      await pool.query(
        `INSERT INTO message_entity_links
           (message_id, source, entity_type, external_entity_id, display_number, display_title)
         VALUES ($1, 'bplus', 'contract', '1001', 'ЛТ-2026/001', 'Клиент')`,
        [oldest.id],
      );
      await pool.query(
        'INSERT INTO conversation_reads (user_id, conversation_id, last_read_message_id) VALUES ($1, $2, $3)',
        [adminId, generalId, oldest.id],
      );
    }
    if (name === '004_general_message_retention.sql') {
      const retained = await pool.query<{ count: string }>(
        'SELECT count(*) FROM messages WHERE conversation_id = $1',
        [generalId],
      );
      assert.equal(Number(retained.rows[0].count), 500);
      const first = await pool.query<{ body: string }>(
        'SELECT body FROM messages WHERE conversation_id = $1 ORDER BY created_at, id LIMIT 1',
        [generalId],
      );
      assert.equal(first.rows[0].body, 'Миграция 6');
      const marker = await pool.query<{ last_read_message_id: string | null }>(
        'SELECT last_read_message_id FROM conversation_reads WHERE user_id = $1 AND conversation_id = $2',
        [adminId, generalId],
      );
      assert.equal(marker.rows[0].last_read_message_id, null);
      assert.equal((await pool.query("SELECT 1 FROM message_entity_links WHERE display_number = 'ЛТ-2026/001'")).rowCount, 0);
      await pool.query('DELETE FROM messages WHERE conversation_id = $1', [generalId]);
      await pool.query('DELETE FROM users WHERE id = $1', [adminId]);
      generalId = '';
    }
    if (name === '008_replies_mentions.sql') {
      await pool.query(
        `INSERT INTO users (id, login, display_name, password_hash)
         VALUES ($1, 'migration-contract-owner', 'Создатель договора', 'unused'),
                ($2, 'migration-contract-author', 'Автор договора', 'unused')`,
        [adminId, employeeId],
      );
      const legacy = await pool.query<{ id: string }>(
        `INSERT INTO conversations (type, access_type, title, created_by)
         VALUES ('contract', 'all_employees', 'Договор до миграции', $1) RETURNING id`,
        [adminId],
      );
      const legacyId = legacy.rows[0].id;
      await pool.query(
        `INSERT INTO contract_chats (conversation_id, source, external_contract_id)
         VALUES ($1, 'bplus', 'migration-contract')`,
        [legacyId],
      );
      await pool.query(
        `INSERT INTO messages (conversation_id, author_id, body, client_message_id)
         VALUES ($1, $2, 'Сообщение создателя', 'migration-contract-owner-1'),
                ($1, $3, 'Сообщение автора', 'migration-contract-author-1')`,
        [legacyId, adminId, employeeId],
      );
    }
    if (name === '009_private_contract_chats.sql') {
      const migrated = await pool.query<{ id: string; access_type: string }>(
        "SELECT id, access_type FROM conversations WHERE title = 'Договор до миграции'",
      );
      assert.equal(migrated.rows[0].access_type, 'participants');
      const participants = await pool.query<{ user_id: string; member_role: string }>(
        'SELECT user_id, member_role FROM conversation_participants WHERE conversation_id = $1',
        [migrated.rows[0].id],
      );
      assert.deepEqual(Object.fromEntries(participants.rows.map((row) => [row.user_id, row.member_role])), {
        [adminId]: 'owner',
        [employeeId]: 'member',
      });
      await pool.query('DELETE FROM messages WHERE conversation_id = $1', [migrated.rows[0].id]);
      await pool.query('DELETE FROM contract_chats WHERE conversation_id = $1', [migrated.rows[0].id]);
      await pool.query('DELETE FROM conversations WHERE id = $1', [migrated.rows[0].id]);
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[adminId, employeeId]]);
    }
  }
  const passwordHash = await bcrypt.hash(password, 4);
  await pool.query(
    `INSERT INTO users (id, login, display_name, password_hash, role)
     VALUES ($1, 'admin', 'Администратор', $4, 'admin'),
            ($2, 'employee', 'Сотрудник', $4, 'employee'),
            ($3, 'blocked', 'Блокируемый сотрудник', $4, 'employee'),
            ($5, 'password-user', 'Смена пароля', $4, 'employee'),
            ($6, 'colleague', 'Коллега', $4, 'employee')`,
    [adminId, employeeId, blockedUserId, passwordHash, passwordUserId, colleagueId],
  );

  server = http.createServer(createApp());
  server.on('upgrade', (req, socket, head) => { void handleUpgrade(req, socket, head); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  adminAgent = request.agent(server);
  employeeAgent = request.agent(server);
  adminCsrf = await login(adminAgent, 'admin');
  employeeCsrf = await login(employeeAgent, 'employee');
  // Сессия коллеги создаётся напрямую, чтобы не расходовать лимит попыток входа.
  const colleagueSession = await createSession(colleagueId);
  colleagueAgent = request.agent(server);
  colleagueAgent.set('Cookie', `lotos_session=${colleagueSession.token}`);
  colleagueCsrf = colleagueSession.session.csrfToken;
  const general = await employeeAgent.get('/api/v1/conversations/general');
  assert.equal(general.status, 200);
  generalId = general.body.conversation.id;
});

after(async () => {
  await closeRealtime();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
  await pool.end();
});

test('health, обязательная авторизация и ограничение Origin', async () => {
  const health = await request(server).get('/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, { status: 'ok', database: 'up' });
  assert.equal((await request(server).get('/api/v1/conversations')).status, 401);
  assert.equal((await request(server).post('/api/v1/auth/login').send({ login: 'admin', password: 'wrong' })).status, 401);
  const wrongOrigin = await request(server).post('/api/v1/auth/login')
    .set('Origin', 'https://attacker.example').send({ login: 'admin', password });
  assert.equal(wrongOrigin.status, 403);
  const restored = await employeeAgent.get('/api/v1/auth/me');
  assert.equal(restored.status, 200);
  assert.equal(restored.body.user.display_name, 'Сотрудник');
  assert.equal(restored.body.user.displayName, undefined);
});

test('CSRF обязателен для изменения данных', async () => {
  const response = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .send({ body: 'Без CSRF', client_message_id: 'missing-csrf-1' });
  assert.equal(response.status, 403);
  const wrongToken = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', 'wrong').send({ body: 'Без CSRF', client_message_id: 'missing-csrf-2' });
  assert.equal(wrongToken.status, 403);
});

test('повторная отправка с тем же client_message_id не создаёт дубликат', async () => {
  const payload = { body: '  <img src=x onerror=alert(1)>  ', client_message_id: 'employee-message-1' };
  const first = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf).send(payload);
  assert.equal(first.status, 201);
  assert.equal(first.body.message.body, '<img src=x onerror=alert(1)>');
  const repeated = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf).send(payload);
  assert.equal(repeated.status, 201);
  assert.equal(repeated.body.message.id, first.body.message.id);
  const count = await pool.query('SELECT count(*) FROM messages WHERE author_id = $1 AND client_message_id = $2', [employeeId, payload.client_message_id]);
  assert.equal(Number(count.rows[0].count), 1);
});

test('Web Push: подписка, очередь, пропуск прочитанного и отписка', async () => {
  const path = '/api/v1/push';
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/test', keys: { p256dh: vapid.publicKey, auth: 'A'.repeat(22) } };
  assert.equal((await employeeAgent.put(path).send(sub)).status, 403);
  assert.equal((await employeeAgent.put(path).set('X-CSRF-Token', employeeCsrf).send({ ...sub, endpoint: 'https://example.org/bad' })).status, 422);
  assert.equal((await employeeAgent.put(path).set('X-CSRF-Token', employeeCsrf).send(sub)).status, 200);
  assert.equal((await employeeAgent.get(path)).body.endpoint, sub.endpoint);
  const chat = await adminAgent.post('/api/v1/conversations').set('X-CSRF-Token', adminCsrf)
    .send({ participant_id: employeeId, title: 'Push test' });
  const base = '/api/v1/conversations/' + chat.body.conversation.id;
  const sent = await adminAgent.post(base + '/messages').set('X-CSRF-Token', adminCsrf)
    .send({ client_message_id: 'push-queue-test', body: 'Тест' });
  const id = sent.body.message.id;
  assert.equal((await pool.query('UPDATE push_jobs SET due_at=now() WHERE message_id=$1', [id])).rowCount, 1);
  assert.equal((await employeeAgent.post(base + '/read').set('X-CSRF-Token', employeeCsrf).send({ message_id: id })).status, 200);
  await pool.query("UPDATE push_jobs SET due_at=now()+interval '1 hour' WHERE message_id IS NULL");
  await (await import('../../src/server/push.js')).runPushBatch();
  assert.equal((await pool.query('SELECT * FROM push_jobs WHERE message_id=$1', [id])).rowCount, 0);
  assert.equal((await employeeAgent.delete(path).set('X-CSRF-Token', employeeCsrf)).status, 200);
  assert.equal((await pool.query('SELECT * FROM push_jobs')).rowCount, 0);
});
test('непрочитанные сообщения учитываются для каждого пользователя и не откатываются старым маркером', async () => {
  const first = await pool.query<{ id: string }>(
    "SELECT id FROM messages WHERE author_id = $1 AND client_message_id = 'employee-message-1'",
    [employeeId],
  );
  const initialRead = await adminAgent.post(`/api/v1/conversations/${generalId}/read`)
    .set('X-CSRF-Token', adminCsrf).send({ message_id: first.rows[0].id });
  assert.equal(initialRead.status, 200);
  assert.equal(initialRead.body.conversation.unread_count, 0);

  const incoming = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Непрочитанное сообщение', client_message_id: 'unread-message-1' });
  assert.equal(incoming.status, 201);
  const adminList = await adminAgent.get('/api/v1/conversations');
  assert.equal(adminList.body.conversations.find((item: { id: string }) => item.id === generalId).unread_count, 1);
  const employeeList = await employeeAgent.get('/api/v1/conversations');
  assert.equal(employeeList.body.conversations.find((item: { id: string }) => item.id === generalId).unread_count, 0);

  const latestId = incoming.body.message.id as string;
  const repeatedRead = await adminAgent.post(`/api/v1/conversations/${generalId}/read`)
    .set('X-CSRF-Token', adminCsrf).send({ message_id: latestId });
  assert.equal(repeatedRead.body.conversation.unread_count, 0);
  const olderRead = await adminAgent.post(`/api/v1/conversations/${generalId}/read`)
    .set('X-CSRF-Token', adminCsrf).send({ message_id: first.rows[0].id });
  assert.equal(olderRead.body.conversation.unread_count, 0);

  const otherChat = await employeeAgent.post('/api/v1/integrations/bplus/contracts/1002/chat')
    .set('X-CSRF-Token', employeeCsrf).send();
  const foreignMarker = await adminAgent.post(`/api/v1/conversations/${otherChat.body.conversation_id}/read`)
    .set('X-CSRF-Token', adminCsrf).send({ message_id: latestId });
  assert.equal(foreignMarker.status, 422);

  const own = await adminAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', adminCsrf)
    .send({ body: 'Собственное сообщение', client_message_id: 'unread-own-message-1' });
  assert.equal(own.status, 201);
  const adminAfterOwn = await adminAgent.get(`/api/v1/conversations/${generalId}`);
  assert.equal(adminAfterOwn.body.conversation.unread_count, 0);
  const employeeAfterOwn = await employeeAgent.get(`/api/v1/conversations/${generalId}`);
  assert.equal(employeeAfterOwn.body.conversation.unread_count, 1);
});

test('закрытый чат показывает автору прочитавших и ожидающих участников через API и realtime', async () => {
  const opened = await employeeAgent.post('/api/v1/conversations')
    .set('X-CSRF-Token', employeeCsrf)
    .send({ participant_id: colleagueId, title: 'Отметки прочтения' });
  assert.equal(opened.status, 201);
  const conversationId = opened.body.conversation.id as string;
  const sent = await employeeAgent.post(`/api/v1/conversations/${conversationId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Подтвердите получение', client_message_id: 'closed-receipt-message-1' });
  assert.equal(sent.status, 201);
  const messageId = sent.body.message.id as string;
  assert.deepEqual(sent.body.message.read_receipts, { reader_ids: [], expected_count: 1 });

  const colleagueHistory = await colleagueAgent.get(`/api/v1/conversations/${conversationId}/messages`);
  assert.equal(colleagueHistory.body.messages[0].read_receipts, undefined);
  assert.equal((await colleagueAgent.get(`/api/v1/conversations/${conversationId}/messages/${messageId}/readers`)).status, 403);
  const outsiderSession = await createSession(passwordUserId);
  const outsiderAgent = request.agent(server);
  outsiderAgent.set('Cookie', `lotos_session=${outsiderSession.token}`);
  assert.equal((await outsiderAgent.get(`/api/v1/conversations/${conversationId}/messages/${messageId}/readers`)).status, 404);

  const adminRead = await adminAgent.post(`/api/v1/conversations/${conversationId}/read`)
    .set('X-CSRF-Token', adminCsrf).send({ message_id: messageId });
  assert.equal(adminRead.status, 200);
  const adminView = await adminAgent.get(`/api/v1/conversations/${conversationId}/messages/${messageId}/readers`);
  assert.equal(adminView.status, 200);
  assert.deepEqual(adminView.body.readers, []);
  assert.deepEqual(adminView.body.unread.map((person: { user_id: string }) => person.user_id), [colleagueId]);

  const employeeSession = await createSession(employeeId);
  const socket = await openRealtime(`lotos_session=${employeeSession.token}`);
  const readEventPromise = waitForRealtime<{
    event: string;
    conversation_id: string;
    reader_id: string;
    message_id: string;
    message_created_at: string;
  }>(socket, (payload) => payload.event === 'message.read' && payload.message_id === messageId);
  const read = await colleagueAgent.post(`/api/v1/conversations/${conversationId}/read`)
    .set('X-CSRF-Token', colleagueCsrf).send({ message_id: messageId });
  assert.equal(read.status, 200);
  const readEvent = await readEventPromise;
  assert.equal(readEvent.conversation_id, conversationId);
  assert.equal(readEvent.reader_id, colleagueId);
  assert.ok(readEvent.message_created_at);

  const details = await employeeAgent.get(`/api/v1/conversations/${conversationId}/messages/${messageId}/readers`);
  assert.deepEqual(details.body.readers.map((person: { user_id: string }) => person.user_id), [colleagueId]);
  assert.deepEqual(details.body.unread, []);
  const history = await employeeAgent.get(`/api/v1/conversations/${conversationId}/messages`);
  assert.deepEqual(history.body.messages[0].read_receipts, { reader_ids: [colleagueId], expected_count: 1 });
  const firstTime = details.body.readers[0].read_at;
  assert.ok(Number.isFinite(Date.parse(firstTime)));
  const next = await employeeAgent.post(`/api/v1/conversations/${conversationId}/messages`)
    .set('X-CSRF-Token', employeeCsrf).send({ body: 'Ещё одно', client_message_id: 'checkpoint-next' });
  const nextRead = await colleagueAgent.post(`/api/v1/conversations/${conversationId}/read`)
    .set('X-CSRF-Token', colleagueCsrf).send({ message_id: next.body.message.id });
  assert.equal(nextRead.status, 200);
  const again = await employeeAgent.get(`/api/v1/conversations/${conversationId}/messages/${messageId}/readers`);
  assert.equal(again.body.readers[0].read_at, firstTime);
  await new Promise<void>((resolve) => {
    socket.once('close', () => resolve());
    socket.close();
  });
});

test('закрытый чат договора показывает прочитавших участников и отдельно упомянутых сотрудников', async () => {
  const opened = await employeeAgent.post('/api/v1/integrations/bplus/contracts/1002/chat')
    .set('X-CSRF-Token', employeeCsrf).send();
  const conversationId = opened.body.conversation_id as string;
  const invited = await employeeAgent.post(`/api/v1/conversations/${conversationId}/participants`)
    .set('X-CSRF-Token', employeeCsrf).send({ user_id: colleagueId });
  assert.equal(invited.status, 201);
  const sent = await employeeAgent.post(`/api/v1/conversations/${conversationId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({
      body: '@Коллега, проверьте условия',
      client_message_id: 'contract-receipt-message-1',
      mention_user_ids: [colleagueId],
    });
  assert.equal(sent.status, 201);
  const messageId = sent.body.message.id as string;
  assert.deepEqual(sent.body.message.read_receipts, { reader_ids: [], expected_count: 1 });
  const initial = await employeeAgent.get(`/api/v1/conversations/${conversationId}/messages/${messageId}/readers`);
  assert.deepEqual(initial.body.unread.map((person: { user_id: string }) => person.user_id), [colleagueId]);
  assert.deepEqual(initial.body.mentioned_unread.map((person: { user_id: string }) => person.user_id), [colleagueId]);
  assert.equal((await colleagueAgent.get(`/api/v1/conversations/${conversationId}/messages/${messageId}/readers`)).status, 403);

  assert.equal((await adminAgent.post(`/api/v1/conversations/${conversationId}/read`)
    .set('X-CSRF-Token', adminCsrf).send({ message_id: messageId })).status, 200);
  assert.equal((await colleagueAgent.post(`/api/v1/conversations/${conversationId}/read`)
    .set('X-CSRF-Token', colleagueCsrf).send({ message_id: messageId })).status, 200);
  const details = await adminAgent.get(`/api/v1/conversations/${conversationId}/messages/${messageId}/readers`);
  assert.equal(details.status, 200);
  assert.deepEqual(details.body.readers.map((person: { user_id: string }) => person.user_id), [colleagueId]);
  assert.deepEqual(details.body.unread, []);
  assert.deepEqual(details.body.mentioned_readers.map((person: { user_id: string }) => person.user_id), [colleagueId]);
  assert.deepEqual(details.body.mentioned_unread, []);
  const history = await employeeAgent.get(`/api/v1/conversations/${conversationId}/messages?limit=1`);
  assert.deepEqual(history.body.messages[0].read_receipts, { reader_ids: [colleagueId], expected_count: 1 });

  const generalMessage = await pool.query<{ id: string }>('SELECT id FROM messages WHERE conversation_id = $1 LIMIT 1', [generalId]);
  const unsupported = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages/${generalMessage.rows[0].id}/readers`);
  assert.equal(unsupported.status, 422);
});

test('чат договора скрыт от посторонних, а приглашение открывает полный доступ участнику', async () => {
  const opened = await employeeAgent.post('/api/v1/integrations/bplus/contracts/1001/chat')
    .set('X-CSRF-Token', employeeCsrf).send();
  assert.equal(opened.status, 200);
  const conversationId = opened.body.conversation_id as string;
  assert.equal(opened.body.conversation.access_type, 'participants');
  assert.equal(opened.body.conversation.is_participant, true);
  const owner = await pool.query(
    "SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2 AND member_role = 'owner'",
    [conversationId, employeeId],
  );
  assert.equal(owner.rowCount, 1);

  const sent = await employeeAgent.post(`/api/v1/conversations/${conversationId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Конфиденциальные условия договора', client_message_id: 'private-contract-message-1' });
  assert.equal(sent.status, 201);
  const messageId = sent.body.message.id as string;
  assert.deepEqual(sent.body.message.read_receipts, { reader_ids: [], expected_count: 0 });

  const outsiderList = await colleagueAgent.get('/api/v1/conversations');
  assert.equal(outsiderList.body.conversations.some((item: { id: string }) => item.id === conversationId), false);
  assert.equal((await colleagueAgent.post('/api/v1/integrations/bplus/contracts/1001/chat')
    .set('X-CSRF-Token', colleagueCsrf).send()).status, 404);
  for (const path of [
    `/api/v1/conversations/${conversationId}`,
    `/api/v1/conversations/${conversationId}/messages`,
    `/api/v1/conversations/${conversationId}/messages/search?q=условия`,
    `/api/v1/conversations/${conversationId}/participants`,
    `/api/v1/conversations/${conversationId}/messages/${messageId}/readers`,
  ]) {
    assert.equal((await colleagueAgent.get(path)).status, 404);
  }
  const outsiderSend = await colleagueAgent.post(`/api/v1/conversations/${conversationId}/messages`)
    .set('X-CSRF-Token', colleagueCsrf)
    .send({ body: 'Постороннее сообщение', client_message_id: 'private-contract-outsider-1' });
  assert.equal(outsiderSend.status, 404);

  const adminView = await adminAgent.get(`/api/v1/conversations/${conversationId}`);
  assert.equal(adminView.status, 200);
  assert.equal(adminView.body.conversation.is_participant, false);
  assert.equal((await adminAgent.get(`/api/v1/conversations/${conversationId}/messages`)).status, 200);
  assert.equal((await adminAgent.get(`/api/v1/conversations/${conversationId}/messages/search?q=условия`)).status, 200);
  assert.equal((await adminAgent.get(`/api/v1/conversations/${conversationId}/messages/${messageId}/readers`)).status, 200);
  const adminSend = await adminAgent.post(`/api/v1/conversations/${conversationId}/messages`)
    .set('X-CSRF-Token', adminCsrf)
    .send({ body: 'Отправка без приглашения', client_message_id: 'private-contract-admin-1' });
  assert.equal(adminSend.status, 403);
  const adminInvite = await adminAgent.post(`/api/v1/conversations/${conversationId}/participants`)
    .set('X-CSRF-Token', adminCsrf).send({ user_id: adminId });
  assert.equal(adminInvite.status, 403);

  const outsiderMention = await employeeAgent.post(`/api/v1/conversations/${conversationId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: '@Коллега', client_message_id: 'private-contract-mention-1', mention_user_ids: [colleagueId] });
  assert.equal(outsiderMention.status, 422);
  const invited = await employeeAgent.post(`/api/v1/conversations/${conversationId}/participants`)
    .set('X-CSRF-Token', employeeCsrf).send({ user_ids: [colleagueId, adminId] });
  assert.equal(invited.status, 201);
  assert.ok(invited.body.participants.some((item: { user_id: string }) => item.user_id === adminId));
  assert.ok(invited.body.participants.every((item: { login: string; is_active: boolean }) => item.login && item.is_active));
  assert.equal((await colleagueAgent.get(`/api/v1/conversations/${conversationId}`)).body.conversation.is_participant, true);
  const participantSend = await colleagueAgent.post(`/api/v1/conversations/${conversationId}/messages`)
    .set('X-CSRF-Token', colleagueCsrf)
    .send({ body: 'Ответ приглашённого участника', client_message_id: 'private-contract-participant-1' });
  assert.equal(participantSend.status, 201);
});

test('реакции в закрытом чате: доступ, замена, счётчик, снятие и удаление', async () => {
  const chat = await employeeAgent.post('/api/v1/conversations')
    .set('X-CSRF-Token', employeeCsrf).send({ participant_id: colleagueId, title: 'Тест реакций' });
  const path = `/api/v1/conversations/${chat.body.conversation.id}/messages`;
  const chats = await employeeAgent.get('/api/v1/conversations');
  const listed = chats.body.conversations.find((item: { id: string }) => item.id === chat.body.conversation.id);
  assert.ok(listed.participant_names.includes('Коллега'));
  const sent = await employeeAgent.post(path).set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Готово', client_message_id: 'reaction-test-01' });
  const url = path + '/' + sent.body.message.id;
  const react = (emoji: string | null) => colleagueAgent.put(url + '/reaction').set('X-CSRF-Token', colleagueCsrf).send({ emoji });
  assert.equal((await adminAgent.put(url + '/reaction').set('X-CSRF-Token', adminCsrf).send({ emoji: '👍' })).status, 403);
  assert.equal((await react('текст')).status, 422);
  assert.equal((await react('👍')).status, 200);
  assert.equal((await react('❤️')).body.reactions.length, 1);
  await employeeAgent.put(url + '/reaction').set('X-CSRF-Token', employeeCsrf).send({ emoji: '❤️' });
  const history = await employeeAgent.get(path);
  assert.deepEqual(history.body.messages[0].reactions.map((r: { emoji: string }) => r.emoji), ['❤️', '❤️']);
  assert.equal((await react(null)).body.reactions.length, 1);
  await employeeAgent.delete(url).set('X-CSRF-Token', employeeCsrf);
  assert.equal((await react('👍')).status, 404);
});

test('валидация сообщений и курсоров не приводит к внутренним ошибкам', async () => {
  for (const payload of [
    { body: '', client_message_id: 'empty-message-1' },
    { body: 'x'.repeat(4001), client_message_id: 'long-message-1' },
    { body: 'Текст', client_message_id: 'short' },
  ]) {
    const response = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
      .set('X-CSRF-Token', employeeCsrf).send(payload);
    assert.equal(response.status, 422);
  }
  const malformedCursor = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages`)
    .query({ after: '2026-12-05T10:00:00.000Z|------------------------------------' });
  assert.equal(malformedCursor.status, 422);
});

test('автор редактирует только своё сообщение с нормализацией текста', async () => {
  const created = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Исходный текст', client_message_id: 'edit-message-1' });
  assert.equal(created.status, 201);
  const messageId = created.body.message.id as string;

  const withoutCsrf = await employeeAgent.patch(`/api/v1/conversations/${generalId}/messages/${messageId}`)
    .send({ body: 'Без CSRF' });
  assert.equal(withoutCsrf.status, 403);
  const foreignEdit = await adminAgent.patch(`/api/v1/conversations/${generalId}/messages/${messageId}`)
    .set('X-CSRF-Token', adminCsrf).send({ body: 'Чужое изменение' });
  assert.equal(foreignEdit.status, 403);
  const foreignDelete = await adminAgent.delete(`/api/v1/conversations/${generalId}/messages/${messageId}`)
    .set('X-CSRF-Token', adminCsrf);
  assert.equal(foreignDelete.status, 403);

  const edited = await employeeAgent.patch(`/api/v1/conversations/${generalId}/messages/${messageId}`)
    .set('X-CSRF-Token', employeeCsrf).send({ body: '  Изменено\r\nстрока  ' });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.message.id, messageId);
  assert.equal(edited.body.message.body, 'Изменено\nстрока');
  assert.ok(edited.body.message.edited_at);
  assert.equal(edited.body.message.deleted_at, null);
  assert.equal(edited.body.conversation.id, generalId);
  assert.equal(edited.body.conversation.last_message.body, 'Изменено\nстрока');

  const empty = await employeeAgent.patch(`/api/v1/conversations/${generalId}/messages/${messageId}`)
    .set('X-CSRF-Token', employeeCsrf).send({ body: '   ' });
  assert.equal(empty.status, 422);
  const tooLong = await employeeAgent.patch(`/api/v1/conversations/${generalId}/messages/${messageId}`)
    .set('X-CSRF-Token', employeeCsrf).send({ body: 'x'.repeat(4001) });
  assert.equal(tooLong.status, 422);

  const history = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages`).query({ limit: 100 });
  assert.equal(history.body.messages.find((item: { id: string }) => item.id === messageId).body, 'Изменено\nстрока');
});

test('ответы и упоминания работают во всех чатах и синхронизируются с оригиналом', async () => {
  const original = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Исходное сообщение для ответа', client_message_id: 'reply-original-1' });
  assert.equal(original.status, 201);

  const reply = await adminAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', adminCsrf)
    .send({
      body: 'Ответ @Сотрудник',
      client_message_id: 'reply-with-mention-1',
      reply_to_message_id: original.body.message.id,
      mention_user_ids: [employeeId, employeeId],
    });
  assert.equal(reply.status, 201);
  assert.equal(reply.body.message.reply_to.id, original.body.message.id);
  assert.equal(reply.body.message.reply_to.body, 'Исходное сообщение для ответа');
  assert.equal(reply.body.message.reply_to.unavailable, false);
  assert.deepEqual(reply.body.message.mentions, [{ user_id: employeeId, display_name: 'Сотрудник' }]);

  const mentionedView = await employeeAgent.get(`/api/v1/conversations/${generalId}`);
  assert.equal(mentionedView.body.conversation.has_unread_mention, true);
  const authorView = await adminAgent.get(`/api/v1/conversations/${generalId}`);
  assert.equal(authorView.body.conversation.has_unread_mention, false);

  const hiddenMention = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Без видимого упоминания', client_message_id: 'hidden-mention-1', mention_user_ids: [adminId] });
  assert.equal(hiddenMention.status, 201);
  assert.deepEqual(hiddenMention.body.message.mentions, []);
  const missingUser = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: '@Отсутствующий', client_message_id: 'missing-mention-1', mention_user_ids: ['99999999-9999-9999-9999-999999999999'] });
  assert.equal(missingUser.status, 422);

  const otherChat = await employeeAgent.post('/api/v1/integrations/bplus/contracts/1002/chat')
    .set('X-CSRF-Token', employeeCsrf).send();
  const otherMessage = await employeeAgent.post(`/api/v1/conversations/${otherChat.body.conversation_id}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Сообщение другого чата', client_message_id: 'reply-other-chat-1' });
  const crossChat = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Недопустимый ответ', client_message_id: 'reply-cross-chat-1', reply_to_message_id: otherMessage.body.message.id });
  assert.equal(crossChat.status, 422);
  const contractAdminInvite = await employeeAgent.post(`/api/v1/conversations/${otherChat.body.conversation_id}/participants`)
    .set('X-CSRF-Token', employeeCsrf).send({ user_id: adminId });
  assert.equal(contractAdminInvite.status, 201);
  const contractReply = await adminAgent.post(`/api/v1/conversations/${otherChat.body.conversation_id}/messages`)
    .set('X-CSRF-Token', adminCsrf)
    .send({
      body: 'Ответ в договоре @Сотрудник',
      client_message_id: 'reply-contract-1',
      reply_to_message_id: otherMessage.body.message.id,
      mention_user_ids: [employeeId],
    });
  assert.equal(contractReply.status, 201);
  assert.equal(contractReply.body.message.reply_to.id, otherMessage.body.message.id);
  assert.deepEqual(contractReply.body.message.mentions, [{ user_id: employeeId, display_name: 'Сотрудник' }]);
  const contractMentionedView = await employeeAgent.get(`/api/v1/conversations/${otherChat.body.conversation_id}`);
  assert.equal(contractMentionedView.body.conversation.has_unread_mention, true);
  const editedContractReply = await adminAgent.patch(`/api/v1/conversations/${otherChat.body.conversation_id}/messages/${contractReply.body.message.id}`)
    .set('X-CSRF-Token', adminCsrf)
    .send({ body: 'Ответ в договоре без упоминания', mention_user_ids: [] });
  assert.equal(editedContractReply.status, 200);
  assert.deepEqual(editedContractReply.body.message.mentions, []);
  const contractAfterEdit = await employeeAgent.get(`/api/v1/conversations/${otherChat.body.conversation_id}`);
  assert.equal(contractAfterEdit.body.conversation.has_unread_mention, false);

  const closedChat = await employeeAgent.post('/api/v1/conversations')
    .set('X-CSRF-Token', employeeCsrf)
    .send({ participant_id: adminId, title: 'Проверка ограничений ответов' });
  assert.equal(closedChat.status, 201);
  const closedOriginal = await employeeAgent.post(`/api/v1/conversations/${closedChat.body.conversation.id}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Сообщение закрытого чата', client_message_id: 'reply-closed-original-1' });
  const closedReply = await adminAgent.post(`/api/v1/conversations/${closedChat.body.conversation.id}/messages`)
    .set('X-CSRF-Token', adminCsrf)
    .send({ body: 'Ответ в закрытом чате', client_message_id: 'reply-closed-1', reply_to_message_id: closedOriginal.body.message.id });
  assert.equal(closedReply.status, 201);
  assert.equal(closedReply.body.message.reply_to.id, closedOriginal.body.message.id);
  assert.equal(closedReply.body.message.reply_to.author.id, employeeId);
  const closedMessages = `/api/v1/conversations/${closedChat.body.conversation.id}/messages`;
  const history = await employeeAgent.get(closedMessages);
  const saved = history.body.messages.find((item: { id: string }) => item.id === closedReply.body.message.id);
  assert.equal(saved.reply_to.body, closedOriginal.body.message.body);
  const closedCrossChat = await employeeAgent.post(closedMessages).set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Чужая цитата', client_message_id: 'reply-closed-cross', reply_to_message_id: original.body.message.id });
  assert.equal(closedCrossChat.status, 422);
  const closedMention = await employeeAgent.post(`/api/v1/conversations/${closedChat.body.conversation.id}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: '@Сотрудник', client_message_id: 'mention-closed-1', mention_user_ids: [employeeId] });
  assert.equal(closedMention.status, 422);
  const closedPath = '/api/v1/conversations/' + closedChat.body.conversation.id;
  const mention = (id: string, name: string, key: string) => employeeAgent.post(closedPath + '/messages')
    .set('X-CSRF-Token', employeeCsrf).send({ body: '@' + name, client_message_id: key, mention_user_ids: [id] });
  assert.equal((await mention(colleagueId, 'Коллега', 'closed-outsider-at')).status, 422);
  const first = await mention(adminId, 'Администратор', 'closed-first-at');
  const second = await mention(adminId, 'Администратор', 'closed-second-at');
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  const view = await adminAgent.get(closedPath);
  assert.equal(view.body.conversation.first_unread_mention_id, first.body.message.id);
  const read = await adminAgent.post(closedPath + '/read').set('X-CSRF-Token', adminCsrf).send({ message_id: first.body.message.id });
  assert.equal(read.body.conversation.first_unread_mention_id, second.body.message.id);
  const edit = await employeeAgent.patch(closedPath + '/messages/' + second.body.message.id)
    .set('X-CSRF-Token', employeeCsrf).send({ body: 'Без упоминания', mention_user_ids: [] });
  assert.equal(edit.status, 200);
  assert.equal((await adminAgent.get(closedPath)).body.conversation.has_unread_mention, false);

  const editedReply = await adminAgent.patch(`/api/v1/conversations/${generalId}/messages/${reply.body.message.id}`)
    .set('X-CSRF-Token', adminCsrf)
    .send({ body: 'Ответ без упоминания', mention_user_ids: [] });
  assert.equal(editedReply.status, 200);
  assert.deepEqual(editedReply.body.message.mentions, []);
  assert.equal((await pool.query('SELECT 1 FROM message_mentions WHERE message_id = $1', [reply.body.message.id])).rowCount, 0);

  const editedOriginal = await employeeAgent.patch(`/api/v1/conversations/${generalId}/messages/${original.body.message.id}`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Изменённый оригинал' });
  assert.equal(editedOriginal.status, 200);
  let context = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages`)
    .query({ around: reply.body.message.id, limit: 3 });
  assert.equal(context.body.messages.find((message: { id: string }) => message.id === reply.body.message.id).reply_to.body, 'Изменённый оригинал');

  const deletedOriginal = await employeeAgent.delete(`/api/v1/conversations/${generalId}/messages/${original.body.message.id}`)
    .set('X-CSRF-Token', employeeCsrf);
  assert.equal(deletedOriginal.status, 200);
  context = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages`)
    .query({ around: reply.body.message.id, limit: 3 });
  const replyAfterDelete = context.body.messages.find((message: { id: string }) => message.id === reply.body.message.id);
  assert.equal(replyAfterDelete.reply_to.body, '');
  assert.equal(replyAfterDelete.reply_to.unavailable, false);
  assert.ok(replyAfterDelete.reply_to.deleted_at);
});

test('мягкое удаление очищает карточку, сохраняет историю и пересчитывает непрочитанные', async () => {
  const card = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Комментарий @Администратор', client_message_id: 'delete-card-1', entity: { external_id: '1001' }, mention_user_ids: [adminId] });
  assert.equal(card.status, 201);
  const cardId = card.body.message.id as string;
  const removed = await employeeAgent.delete(`/api/v1/conversations/${generalId}/messages/${cardId}`)
    .set('X-CSRF-Token', employeeCsrf);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.message.body, '');
  assert.equal(removed.body.message.entity, null);
  assert.ok(removed.body.message.deleted_at);
  assert.equal(removed.body.conversation.last_message.id, cardId);
  assert.equal(removed.body.conversation.last_message.body, '');
  assert.ok(removed.body.conversation.last_message.deleted_at);

  const stored = await pool.query('SELECT body, deleted_at FROM messages WHERE id = $1', [cardId]);
  assert.equal(stored.rows[0].body, '');
  assert.ok(stored.rows[0].deleted_at);
  const links = await pool.query('SELECT count(*) FROM message_entity_links WHERE message_id = $1', [cardId]);
  assert.equal(Number(links.rows[0].count), 0);
  const mentions = await pool.query('SELECT count(*) FROM message_mentions WHERE message_id = $1', [cardId]);
  assert.equal(Number(mentions.rows[0].count), 0);
  const history = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages`).query({ limit: 100 });
  const tombstone = history.body.messages.find((item: { id: string }) => item.id === cardId);
  assert.equal(tombstone.body, '');
  assert.equal(tombstone.entity, null);
  assert.ok(tombstone.deleted_at);

  const repeatedDelete = await employeeAgent.delete(`/api/v1/conversations/${generalId}/messages/${cardId}`)
    .set('X-CSRF-Token', employeeCsrf);
  assert.equal(repeatedDelete.status, 404);
  const editDeleted = await employeeAgent.patch(`/api/v1/conversations/${generalId}/messages/${cardId}`)
    .set('X-CSRF-Token', employeeCsrf).send({ body: 'Восстановление' });
  assert.equal(editDeleted.status, 404);

  const before = await adminAgent.get(`/api/v1/conversations/${generalId}`);
  const unread = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Удаляемое непрочитанное', client_message_id: 'delete-unread-1' });
  const afterCreate = await adminAgent.get(`/api/v1/conversations/${generalId}`);
  assert.equal(afterCreate.body.conversation.unread_count, before.body.conversation.unread_count + 1);
  const deletedUnread = await employeeAgent.delete(`/api/v1/conversations/${generalId}/messages/${unread.body.message.id}`)
    .set('X-CSRF-Token', employeeCsrf);
  assert.equal(deletedUnread.status, 200);
  const afterDelete = await adminAgent.get(`/api/v1/conversations/${generalId}`);
  assert.equal(afterDelete.body.conversation.unread_count, before.body.conversation.unread_count);
});

test('пагинация истории не дублирует и не пропускает сообщения', async () => {
  const initial = await pool.query('SELECT count(*) FROM messages WHERE conversation_id = $1', [generalId]);
  await pool.query(
    `INSERT INTO messages (conversation_id, author_id, body, client_message_id, created_at)
     SELECT $1, $2, 'Сообщение ' || n, 'pagination-' || n,
            now() + (n * interval '1 millisecond') FROM generate_series(1, 55) AS n`,
    [generalId, employeeId],
  );
  const ids = new Set<string>();
  let beforeCursor: string | null = null;
  let pages = 0;
  do {
    const response = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages`)
      .query(beforeCursor ? { limit: 20, before: beforeCursor } : { limit: 20 });
    assert.equal(response.status, 200);
    assert.ok(response.body.messages.length <= 20);
    for (const message of response.body.messages) {
      assert.equal(ids.has(message.id), false);
      ids.add(message.id);
    }
    beforeCursor = response.body.has_more ? response.body.next_before : null;
    pages += 1;
  } while (beforeCursor && pages < 10);
  assert.equal(beforeCursor, null);
  assert.equal(ids.size, Number(initial.rows[0].count) + 55);
  assert.equal(pages, Math.ceil(ids.size / 20));
});

test('поиск внутри чата учитывает слова, регистр, пагинацию, удаления и права доступа', async () => {
  const first = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-Csrf-Token', employeeCsrf)
    .send({ body: 'Отчёт по договору: ключевой Лотос', client_message_id: 'message-search-first-1' });
  const second = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-Csrf-Token', employeeCsrf)
    .send({ body: 'Отчёт по продаже', client_message_id: 'message-search-second-1' });
  const removed = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-Csrf-Token', employeeCsrf)
    .send({ body: 'Отчёт со словом Лотос для удаления', client_message_id: 'message-search-deleted-1' });
  const percent = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-Csrf-Token', employeeCsrf)
    .send({ body: 'Скидка 100% согласована', client_message_id: 'message-search-percent-1' });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(removed.status, 201);
  assert.equal(percent.status, 201);
  assert.equal((await employeeAgent.delete(`/api/v1/conversations/${generalId}/messages/${removed.body.message.id}`)
    .set('X-Csrf-Token', employeeCsrf)).status, 200);

  assert.equal((await request(server).get(`/api/v1/conversations/${generalId}/messages/search`).query({ q: 'Отчёт' })).status, 401);
  assert.equal((await employeeAgent.get(`/api/v1/conversations/${generalId}/messages/search`)).status, 422);
  assert.equal((await employeeAgent.get(`/api/v1/conversations/${generalId}/messages/search`).query({ q: 'x'.repeat(201) })).status, 422);
  assert.equal((await employeeAgent.get(`/api/v1/conversations/${generalId}/messages/search`).query({ q: 'Отчёт', limit: 0 })).status, 422);

  const multipleWords = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages/search`)
    .query({ q: 'отчёт ЛОТОС' });
  assert.equal(multipleWords.status, 200);
  assert.deepEqual(multipleWords.body.messages.map((message: { id: string }) => message.id), [first.body.message.id]);

  const firstPage = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages/search`)
    .query({ q: 'ОТЧЁТ', limit: 1 });
  assert.equal(firstPage.status, 200);
  assert.deepEqual(firstPage.body.messages.map((message: { id: string }) => message.id), [second.body.message.id]);
  assert.equal(firstPage.body.has_more, true);
  const secondPage = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages/search`)
    .query({ q: 'ОТЧЁТ', limit: 1, before: firstPage.body.next_before });
  assert.equal(secondPage.status, 200);
  assert.deepEqual(secondPage.body.messages.map((message: { id: string }) => message.id), [first.body.message.id]);
  assert.equal(secondPage.body.has_more, false);

  const literal = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages/search`).query({ q: '%' });
  assert.deepEqual(literal.body.messages.map((message: { id: string }) => message.id), [percent.body.message.id]);

  const otherChat = await employeeAgent.post('/api/v1/integrations/bplus/contracts/1003/chat')
    .set('X-Csrf-Token', employeeCsrf).send();
  assert.equal(otherChat.status, 200);
  const otherMessage = await employeeAgent.post(`/api/v1/conversations/${otherChat.body.conversation_id}/messages`)
    .set('X-Csrf-Token', employeeCsrf)
    .send({ body: 'Лотос в другом чате', client_message_id: 'message-search-other-chat-1' });
  const onlyCurrent = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages/search`).query({ q: 'Лотос' });
  assert.deepEqual(onlyCurrent.body.messages.map((message: { id: string }) => message.id), [first.body.message.id]);

  const around = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages`)
    .query({ around: first.body.message.id, limit: 5 });
  assert.equal(around.status, 200);
  assert.equal(around.body.messages.length, 5);
  const aroundIds = around.body.messages.map((message: { id: string }) => message.id);
  assert.equal(new Set(aroundIds).size, aroundIds.length);
  assert.equal(aroundIds.filter((id: string) => id === first.body.message.id).length, 1);
  assert.equal(around.body.has_more, true);
  assert.equal(around.body.has_newer, true);
  assert.equal((await employeeAgent.get(`/api/v1/conversations/${generalId}/messages`)
    .query({ around: first.body.message.id, before: around.body.next_before })).status, 422);
  assert.equal((await employeeAgent.get(`/api/v1/conversations/${generalId}/messages`)
    .query({ around: 'invalid' })).status, 422);
  assert.equal((await employeeAgent.get(`/api/v1/conversations/${generalId}/messages`)
    .query({ around: otherMessage.body.message.id })).status, 404);

  const closed = await employeeAgent.post('/api/v1/conversations')
    .set('X-Csrf-Token', employeeCsrf).send({ participant_id: colleagueId, title: 'Поиск в закрытом чате' });
  const closedMessage = await employeeAgent.post(`/api/v1/conversations/${closed.body.conversation.id}/messages`)
    .set('X-Csrf-Token', employeeCsrf)
    .send({ body: 'Кодовое слово Фиалка', client_message_id: 'message-search-closed-1' });
  const adminClosed = await adminAgent.get(`/api/v1/conversations/${closed.body.conversation.id}/messages/search`)
    .query({ q: 'фиалка' });
  assert.equal(adminClosed.status, 200);
  assert.deepEqual(adminClosed.body.messages.map((message: { id: string }) => message.id), [closedMessage.body.message.id]);
  assert.equal((await adminAgent.get(`/api/v1/conversations/${closed.body.conversation.id}/messages`)
    .query({ around: closedMessage.body.message.id })).status, 200);

  const outsiderSession = await createSession(passwordUserId);
  const outsiderAgent = request.agent(server);
  outsiderAgent.set('Cookie', `lotos_session=${outsiderSession.token}`);
  assert.equal((await outsiderAgent.get(`/api/v1/conversations/${closed.body.conversation.id}/messages/search`)
    .query({ q: 'Фиалка' })).status, 404);
  assert.equal((await outsiderAgent.get(`/api/v1/conversations/${closed.body.conversation.id}/messages`)
    .query({ around: closedMessage.body.message.id })).status, 404);
});

test('общий чат хранит последние 500 сообщений, а чат договора сохраняет полную историю', async () => {
  await pool.query('DELETE FROM messages WHERE conversation_id = $1', [generalId]);
  const seeded = await pool.query<{ id: string; body: string }>(
    `INSERT INTO messages (conversation_id, author_id, body, client_message_id, created_at)
     SELECT $1, $2, 'Сообщение ' || n, 'retention-seed-' || n,
            now() - ((501 - n) * interval '1 millisecond') FROM generate_series(1, 500) AS n
     RETURNING id, body`,
    [generalId, employeeId],
  );
  const oldest = seeded.rows.find((row) => row.body === 'Сообщение 1');
  const replyHolder = seeded.rows.find((row) => row.body === 'Сообщение 500');
  assert.ok(oldest);
  assert.ok(replyHolder);
  await pool.query('UPDATE messages SET reply_to_message_id = $1 WHERE id = $2', [oldest.id, replyHolder.id]);
  await pool.query(
    `INSERT INTO message_entity_links
       (message_id, source, entity_type, external_entity_id, display_number, display_title)
     VALUES ($1, 'bplus', 'contract', '1001', 'ЛТ-2026/001', 'Клиент')`,
    [oldest.id],
  );
  await pool.query(
    `INSERT INTO conversation_reads (user_id, conversation_id, last_read_message_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, conversation_id) DO UPDATE
     SET last_read_message_id = EXCLUDED.last_read_message_id`,
    [adminId, generalId, oldest.id],
  );

  type PrunedEvent = {
    event: string;
    message_ids: string[];
    conversation: { unread_count: number };
  };
  const { cookie } = await fetchLogin('admin');
  const socket = await openRealtime(cookie);
  const prunedPromise = waitForRealtime<PrunedEvent>(socket, (payload) => (
    payload.event === 'messages.pruned' && payload.message_ids?.includes(oldest.id)
  ));
  const sent = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'Сообщение сверх лимита', client_message_id: 'retention-new-message-1' });
  assert.equal(sent.status, 201);
  const pruned = await prunedPromise;
  assert.deepEqual(pruned.message_ids, [oldest.id]);
  assert.equal(pruned.conversation.unread_count, 500);

  const remaining = await pool.query<{ count: string }>(
    'SELECT count(*) FROM messages WHERE conversation_id = $1',
    [generalId],
  );
  assert.equal(Number(remaining.rows[0].count), 500);
  assert.equal((await pool.query('SELECT 1 FROM messages WHERE id = $1', [oldest.id])).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM messages WHERE id = $1', [sent.body.message.id])).rowCount, 1);
  const firstRetained = await pool.query<{ body: string }>(
    'SELECT body FROM messages WHERE conversation_id = $1 ORDER BY created_at, id LIMIT 1',
    [generalId],
  );
  assert.equal(firstRetained.rows[0].body, 'Сообщение 2');
  assert.equal((await pool.query('SELECT 1 FROM message_entity_links WHERE message_id = $1', [oldest.id])).rowCount, 0);
  const replyContext = await employeeAgent.get(`/api/v1/conversations/${generalId}/messages`)
    .query({ around: replyHolder.id, limit: 3 });
  const retainedReply = replyContext.body.messages.find((message: { id: string }) => message.id === replyHolder.id);
  assert.equal(retainedReply.reply_to.id, oldest.id);
  assert.equal(retainedReply.reply_to.unavailable, true);
  assert.equal(retainedReply.reply_to.body, '');
  const marker = await pool.query<{ last_read_message_id: string | null }>(
    'SELECT last_read_message_id FROM conversation_reads WHERE user_id = $1 AND conversation_id = $2',
    [adminId, generalId],
  );
  assert.equal(marker.rows[0].last_read_message_id, null);
  const read = await adminAgent.post(`/api/v1/conversations/${generalId}/read`)
    .set('X-CSRF-Token', adminCsrf).send({ message_id: sent.body.message.id });
  assert.equal(read.status, 200);
  assert.equal(read.body.conversation.unread_count, 0);

  const opened = await employeeAgent.post('/api/v1/integrations/bplus/contracts/1002/chat')
    .set('X-CSRF-Token', employeeCsrf).send();
  assert.equal(opened.status, 200);
  const contractId = opened.body.conversation_id as string;
  await pool.query('DELETE FROM messages WHERE conversation_id = $1', [contractId]);
  await pool.query(
    `INSERT INTO messages (conversation_id, author_id, body, client_message_id, created_at)
     SELECT $1, $2, 'Договор ' || n, 'retention-contract-seed-' || n,
            now() + (n * interval '1 millisecond') FROM generate_series(1, 501) AS n`,
    [contractId, employeeId],
  );
  const contractMessage = await employeeAgent.post(`/api/v1/conversations/${contractId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'История договора не ограничена', client_message_id: 'retention-contract-new-1' });
  assert.equal(contractMessage.status, 201);
  const contractCount = await pool.query<{ count: string }>(
    'SELECT count(*) FROM messages WHERE conversation_id = $1',
    [contractId],
  );
  assert.equal(Number(contractCount.rows[0].count), 502);
  await new Promise<void>((resolve) => {
    socket.once('close', () => resolve());
    socket.close();
  });
});

test('поиск B+, внешняя ссылка и карточка договора', async () => {
  const search = await employeeAgent.get('/api/v1/integrations/bplus/contracts').query({ q: 'ЛТ-2026/001' });
  assert.equal(search.status, 200);
  assert.deepEqual(search.body.contracts.map((contract: { id: string }) => contract.id), ['1001', '1002']);
  const openUrl = await employeeAgent.get('/api/v1/integrations/bplus/contracts/1001/open-url');
  assert.equal(openUrl.body.url, 'https://lotos.b-plus.pro/view_line2.php?table=181&line=1001&back_url=41gvwqAf');
  const card = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: '', client_message_id: 'contract-card-1', entity: { external_id: '1001' } });
  assert.equal(card.status, 201);
  assert.equal(card.body.message.entity.external_id, '1001');
  assert.equal(card.body.message.entity.display_number, 'ЛТ-2026/001');
});

test('параллельное открытие договора создаёт ровно один чат', async () => {
  const requests = Array.from({ length: 5 }, () => employeeAgent.post('/api/v1/integrations/bplus/contracts/1001/chat')
    .set('X-CSRF-Token', employeeCsrf).send());
  const responses = await Promise.all(requests);
  for (const response of responses) assert.equal(response.status, 200);
  const conversationId = responses[0].body.conversation_id;
  assert.ok(responses.every((response) => response.body.conversation_id === conversationId));
  const count = await pool.query("SELECT count(*) FROM contract_chats WHERE source = 'bplus' AND external_contract_id = '1001'");
  assert.equal(Number(count.rows[0].count), 1);
  const other = await employeeAgent.post('/api/v1/integrations/bplus/contracts/1002/chat')
    .set('X-CSRF-Token', employeeCsrf).send();
  assert.notEqual(other.body.conversation_id, conversationId);
});

test('архивирование сохраняет историю и запрещает отправку', async () => {
  const opened = await employeeAgent.post('/api/v1/integrations/bplus/contracts/1003/chat')
    .set('X-CSRF-Token', employeeCsrf).send();
  const id = opened.body.conversation_id as string;
  const sent = await employeeAgent.post(`/api/v1/conversations/${id}/messages`)
    .set('X-CSRF-Token', employeeCsrf).send({ body: 'До архива', client_message_id: 'before-archive-1' });
  assert.equal(sent.status, 201);
  const archived = await adminAgent.patch(`/api/v1/admin/conversations/${id}`)
    .set('X-CSRF-Token', adminCsrf).send({ archived: true });
  assert.equal(archived.status, 200);
  assert.ok(archived.body.archived_at);
  assert.equal((await employeeAgent.get(`/api/v1/conversations/${id}/messages`)).status, 200);
  const rejected = await employeeAgent.post(`/api/v1/conversations/${id}/messages`)
    .set('X-CSRF-Token', employeeCsrf).send({ body: 'После архива', client_message_id: 'after-archive-1' });
  assert.equal(rejected.status, 409);
  const rejectedEdit = await employeeAgent.patch(`/api/v1/conversations/${id}/messages/${sent.body.message.id}`)
    .set('X-CSRF-Token', employeeCsrf).send({ body: 'Изменение в архиве' });
  assert.equal(rejectedEdit.status, 409);
  const rejectedDelete = await employeeAgent.delete(`/api/v1/conversations/${id}/messages/${sent.body.message.id}`)
    .set('X-CSRF-Token', employeeCsrf);
  assert.equal(rejectedDelete.status, 409);
  const rejectedInvite = await employeeAgent.post(`/api/v1/conversations/${id}/participants`)
    .set('X-CSRF-Token', employeeCsrf).send({ user_id: colleagueId });
  assert.equal(rejectedInvite.status, 409);
});

test('администратор безвозвратно удаляет чат договора, но не общий чат', async () => {
  const existing = await pool.query<{ conversation_id: string }>(
    "SELECT conversation_id FROM contract_chats WHERE external_contract_id = '1003'",
  );
  const id = existing.rows[0].conversation_id;
  const message = await pool.query<{ id: string }>(
    "SELECT id FROM messages WHERE conversation_id = $1 AND client_message_id = 'before-archive-1'",
    [id],
  );
  await pool.query(
    `INSERT INTO message_entity_links
       (message_id, source, entity_type, external_entity_id, display_number, display_title)
     VALUES ($1, 'bplus', 'contract', '1003', 'ЛТ-2026/003', 'Клиент')`,
    [message.rows[0].id],
  );
  await pool.query(
    `INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)
     ON CONFLICT (conversation_id, user_id) DO NOTHING`,
    [id, employeeId],
  );

  const forbidden = await employeeAgent.delete(`/api/v1/admin/conversations/${id}`)
    .set('X-CSRF-Token', employeeCsrf);
  assert.equal(forbidden.status, 403);
  const withoutCsrf = await adminAgent.delete(`/api/v1/admin/conversations/${id}`);
  assert.equal(withoutCsrf.status, 403);
  const generalDelete = await adminAgent.delete(`/api/v1/admin/conversations/${generalId}`)
    .set('X-CSRF-Token', adminCsrf);
  assert.equal(generalDelete.status, 404);

  const { token } = await createSession(employeeId);
  const socket = await openRealtime(`lotos_session=${encodeURIComponent(token)}`);
  type DeletedEvent = { event: string; conversation_id: string };
  const deletedPromise = waitForRealtime<DeletedEvent>(socket, (payload) => (
    payload.event === 'conversation.deleted' && payload.conversation_id === id
  ));
  const removed = await adminAgent.delete(`/api/v1/admin/conversations/${id}`)
    .set('X-CSRF-Token', adminCsrf);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.conversation_id, id);
  const deletedEvent = await deletedPromise;
  assert.equal(deletedEvent.conversation_id, id);

  assert.equal((await pool.query('SELECT 1 FROM conversations WHERE id = $1', [id])).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM messages WHERE conversation_id = $1', [id])).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM message_entity_links WHERE message_id = $1', [message.rows[0].id])).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM contract_chats WHERE conversation_id = $1', [id])).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM conversation_reads WHERE conversation_id = $1', [id])).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM conversation_participants WHERE conversation_id = $1', [id])).rowCount, 0);
  assert.equal((await employeeAgent.get(`/api/v1/conversations/${id}`)).status, 404);
  const auditEntry = await pool.query(
    "SELECT 1 FROM admin_audit_log WHERE action = 'admin.conversation_deleted' AND target_id = $1",
    [id],
  );
  assert.equal(auditEntry.rowCount, 1);
  await new Promise<void>((resolve) => {
    socket.once('close', () => resolve());
    socket.close();
  });

  const reopened = await employeeAgent.post('/api/v1/integrations/bplus/contracts/1003/chat')
    .set('X-CSRF-Token', employeeCsrf).send();
  assert.equal(reopened.status, 200);
  assert.notEqual(reopened.body.conversation_id, id);
  const history = await employeeAgent.get(`/api/v1/conversations/${reopened.body.conversation_id}/messages`);
  assert.equal(history.status, 200);
  assert.deepEqual(history.body.messages, []);
});

test('администрирование, защита последнего администратора и блокировка сессий', async () => {
  const forbidden = await employeeAgent.post('/api/v1/admin/users').set('X-CSRF-Token', employeeCsrf).send({});
  assert.equal(forbidden.status, 403);
  // Регрессия: дубликат логина без учёта регистра даёт конфликт, а не запись в БД.
  const duplicate = await adminAgent.post('/api/v1/admin/users')
    .set('X-CSRF-Token', adminCsrf)
    .send({ login: 'Employee', display_name: 'Дубль', password, role: 'employee' });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error.code, 'CONFLICT');
  // Формат логина: 3-100 символов, латиница/цифры/точка/дефис/подчёркивание.
  for (const badLogin of ['ab', 'bad login', 'кириллица', 'bad!login']) {
    const invalid = await adminAgent.post('/api/v1/admin/users')
      .set('X-CSRF-Token', adminCsrf)
      .send({ login: badLogin, display_name: 'Некорректный логин', password, role: 'employee' });
    assert.equal(invalid.status, 422);
  }
  const numeric = await adminAgent.post('/api/v1/admin/users')
    .set('X-CSRF-Token', adminCsrf)
    .send({ login: 12345, display_name: 'Числовой логин', password, role: 'employee' });
  assert.equal(numeric.status, 422);
  const formatted = await adminAgent.post('/api/v1/admin/users')
    .set('X-CSRF-Token', adminCsrf)
    .send({ login: 'new.employee-01', display_name: 'Форматный логин', password, role: 'employee' });
  assert.equal(formatted.status, 201);
  assert.equal(formatted.body.user.login, 'new.employee-01');
  const lastAdmin = await adminAgent.patch(`/api/v1/admin/users/${adminId}`)
    .set('X-CSRF-Token', adminCsrf).send({ is_active: false });
  assert.equal(lastAdmin.status, 409);
  const blockedAgent = request.agent(server);
  await login(blockedAgent, 'blocked');
  const blocked = await adminAgent.patch(`/api/v1/admin/users/${blockedUserId}`)
    .set('X-CSRF-Token', adminCsrf).send({ is_active: false });
  assert.equal(blocked.status, 200);
  assert.equal((await blockedAgent.get('/api/v1/auth/me')).status, 401);
  const sessions = await pool.query('SELECT count(*) FROM sessions WHERE user_id = $1', [blockedUserId]);
  assert.equal(Number(sessions.rows[0].count), 0);
  const audit = await adminAgent.get('/api/v1/admin/audit-log');
  assert.equal(audit.status, 200);
  assert.ok(audit.body.entries.some((entry: { action: string }) => entry.action === 'admin.user_updated'));
});

test('групповое приглашение в закрытый чат атомарно и исключает дубли', async () => {
  const created = await employeeAgent.post('/api/v1/conversations')
    .set('X-CSRF-Token', employeeCsrf).send({ participant_id: colleagueId, title: 'Группа' });
  const invite = (user_ids: string[]) => employeeAgent.post(`/api/v1/conversations/${created.body.conversation.id}/participants`)
    .set('X-CSRF-Token', employeeCsrf).send({ user_ids });
  assert.equal((await invite([])).status, 422);
  assert.equal((await invite([adminId, blockedUserId])).status, 422);
  assert.equal((await invite([adminId, colleagueId])).status, 409);
  const result = await invite([adminId, passwordUserId, adminId]);
  assert.equal(result.status, 201);
  assert.equal(result.body.participants.length, 4);
});

test('каталог сотрудников содержит только активных и доступен каждому сотруднику', async () => {
  const catalog = await employeeAgent.get('/api/v1/users');
  assert.equal(catalog.status, 200);
  const ids = catalog.body.users.map((item: { id: string }) => item.id);
  assert.ok(ids.includes(adminId));
  assert.ok(ids.includes(colleagueId));
  assert.ok(!ids.includes(blockedUserId));
  // Регрессия: каталог обязан отдавать login — клиент ищет сотрудников и по логину.
  for (const item of catalog.body.users) assert.equal(typeof item.login, 'string');
  const search = await employeeAgent.get('/api/v1/users').query({ q: 'Коллега' });
  assert.deepEqual(search.body.users.map((item: { id: string }) => item.id), [colleagueId]);
  assert.equal(search.body.users[0].login, 'colleague');
  assert.equal(search.body.users[0].display_name, 'Коллега');
  const foreign = await employeeAgent.get('/api/v1/admin/users');
  assert.equal(foreign.status, 403);
});

test('закрытый чат: создание по приглашению, видимость участникам и админам, read-only для неприглашённого админа', async () => {
  const withoutCsrf = await employeeAgent.post('/api/v1/conversations').send({ participant_id: colleagueId });
  assert.equal(withoutCsrf.status, 403);
  const self = await employeeAgent.post('/api/v1/conversations')
    .set('X-CSRF-Token', employeeCsrf).send({ participant_id: employeeId });
  assert.equal(self.status, 422);
  const missing = await employeeAgent.post('/api/v1/conversations')
    .set('X-CSRF-Token', employeeCsrf).send({ participant_id: '00000000-0000-4000-8000-0000000000ff' });
  assert.equal(missing.status, 404);
  const inactive = await employeeAgent.post('/api/v1/conversations')
    .set('X-CSRF-Token', employeeCsrf).send({ participant_id: blockedUserId });
  assert.equal(inactive.status, 422);

  const created = await employeeAgent.post('/api/v1/conversations')
    .set('X-CSRF-Token', employeeCsrf).send({ participant_id: colleagueId });
  assert.equal(created.status, 201);
  const closedId = created.body.conversation.id as string;
  assert.equal(created.body.conversation.type, 'closed');
  assert.equal(created.body.conversation.access_type, 'participants');
  assert.equal(created.body.conversation.title, 'Коллега');
  assert.equal(created.body.conversation.is_participant, true);

  const rows = await pool.query<{ user_id: string; member_role: string }>(
    'SELECT user_id, member_role FROM conversation_participants WHERE conversation_id = $1 ORDER BY member_role DESC',
    [closedId],
  );
  assert.deepEqual(rows.rows.map((row) => [row.user_id, row.member_role]), [
    [employeeId, 'owner'],
    [colleagueId, 'member'],
  ]);

  const inviteeView = await colleagueAgent.get(`/api/v1/conversations/${closedId}`);
  assert.equal(inviteeView.status, 200);
  assert.equal(inviteeView.body.conversation.is_participant, true);
  assert.equal(inviteeView.body.conversation.title, 'Сотрудник');
  assert.equal(inviteeView.body.conversation.peer_name, 'Сотрудник');
  assert.equal(inviteeView.body.conversation.can_rename, false);
  const reopened = await colleagueAgent.post('/api/v1/conversations')
    .set('X-CSRF-Token', colleagueCsrf).send({ participant_id: employeeId });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.body.conversation.id, closedId);
  const employeeList = await employeeAgent.get('/api/v1/conversations');
  assert.equal(employeeList.body.conversations.some((item: { id: string }) => item.id === closedId), true);
  const colleagueList = await colleagueAgent.get('/api/v1/conversations');
  assert.equal(colleagueList.body.conversations.some((item: { id: string }) => item.id === closedId), true);

  const adminView = await adminAgent.get(`/api/v1/conversations/${closedId}`);
  assert.equal(adminView.status, 200);
  assert.equal(adminView.body.conversation.is_participant, false);
  const adminList = await adminAgent.get('/api/v1/conversations');
  assert.equal(adminList.body.conversations.some((item: { id: string }) => item.id === closedId), true);

  const outsiderSession = await createSession(passwordUserId);
  const outsiderAgent = request.agent(server);
  outsiderAgent.set('Cookie', `lotos_session=${outsiderSession.token}`);
  const outsiderCsrf = outsiderSession.session.csrfToken;
  assert.equal((await outsiderAgent.get(`/api/v1/conversations/${closedId}`)).status, 404);
  const outsiderList = await outsiderAgent.get('/api/v1/conversations');
  assert.equal(outsiderList.body.conversations.some((item: { id: string }) => item.id === closedId), false);

  const message = await employeeAgent.post(`/api/v1/conversations/${closedId}/messages`)
    .set('X-CSRF-Token', employeeCsrf).send({ body: 'Закрытое сообщение', client_message_id: 'closed-message-1' });
  assert.equal(message.status, 201);
  const messageId = message.body.message.id as string;

  const adminSend = await adminAgent.post(`/api/v1/conversations/${closedId}/messages`)
    .set('X-CSRF-Token', adminCsrf).send({ body: 'Админ без приглашения', client_message_id: 'closed-admin-1' });
  assert.equal(adminSend.status, 403);
  assert.equal(adminSend.body.error.code, 'ACCESS_DENIED');
  const adminEdit = await adminAgent.patch(`/api/v1/conversations/${closedId}/messages/${messageId}`)
    .set('X-CSRF-Token', adminCsrf).send({ body: 'Попытка изменения' });
  assert.equal(adminEdit.status, 403);
  const adminDelete = await adminAgent.delete(`/api/v1/conversations/${closedId}/messages/${messageId}`)
    .set('X-CSRF-Token', adminCsrf);
  assert.equal(adminDelete.status, 403);
  const adminHistory = await adminAgent.get(`/api/v1/conversations/${closedId}/messages`);
  assert.equal(adminHistory.status, 200);
  assert.equal(adminHistory.body.messages.length, 1);

  const outsiderInvite = await outsiderAgent.post(`/api/v1/conversations/${closedId}/participants`)
    .set('X-CSRF-Token', outsiderCsrf).send({ user_id: adminId });
  assert.equal(outsiderInvite.status, 404);
  const adminInvite = await adminAgent.post(`/api/v1/conversations/${closedId}/participants`)
    .set('X-CSRF-Token', adminCsrf).send({ user_id: adminId });
  assert.equal(adminInvite.status, 403);
  const inactiveInvite = await colleagueAgent.post(`/api/v1/conversations/${closedId}/participants`)
    .set('X-CSRF-Token', colleagueCsrf).send({ user_id: blockedUserId });
  assert.equal(inactiveInvite.status, 422);
  const invited = await colleagueAgent.post(`/api/v1/conversations/${closedId}/participants`)
    .set('X-CSRF-Token', colleagueCsrf).send({ user_id: adminId });
  assert.equal(invited.status, 201);
  const duplicate = await colleagueAgent.post(`/api/v1/conversations/${closedId}/participants`)
    .set('X-CSRF-Token', colleagueCsrf).send({ user_id: adminId });
  assert.equal(duplicate.status, 409);

  const adminAfterInvite = await adminAgent.get(`/api/v1/conversations/${closedId}`);
  assert.equal(adminAfterInvite.body.conversation.is_participant, true);
  const adminSendAfterInvite = await adminAgent.post(`/api/v1/conversations/${closedId}/messages`)
    .set('X-CSRF-Token', adminCsrf).send({ body: 'Админ приглашён', client_message_id: 'closed-admin-2' });
  assert.equal(adminSendAfterInvite.status, 201);

  const participants = await employeeAgent.get(`/api/v1/conversations/${closedId}/participants`);
  assert.equal(participants.status, 200);
  assert.deepEqual(participants.body.participants.map((item: { display_name: string }) => item.display_name).sort(), ['Администратор', 'Коллега', 'Сотрудник']);
  assert.equal((await outsiderAgent.get(`/api/v1/conversations/${closedId}/participants`)).status, 404);

  const outsiderSend = await outsiderAgent.post(`/api/v1/conversations/${closedId}/messages`)
    .set('X-CSRF-Token', outsiderCsrf).send({ body: 'Посторонний', client_message_id: 'closed-outsider-1' });
  assert.equal(outsiderSend.status, 404);
});

test('личный чат создаётся один раз, группа получает персональные названия, переименовывает создатель', async () => {
  const create = (title?: string) => employeeAgent.post('/api/v1/conversations')
    .set('X-CSRF-Token', employeeCsrf).send({ participant_id: adminId, title });
  const pair = await Promise.all([create(), create()]);
  assert.deepEqual(pair.map(r => r.status).sort(), [200, 201]);
  const id = pair[0].body.conversation.id;
  assert.equal(pair[1].body.conversation.id, id);
  const path = '/api/v1/conversations/' + id;
  assert.equal((await employeeAgent.post(path + '/participants').set('X-CSRF-Token', employeeCsrf)
    .send({ user_ids: [colleagueId, passwordUserId] })).status, 201);
  const group = (await employeeAgent.get(path)).body.conversation;
  assert.match(group.title, / и ещё 1$/);
  assert.ok(!group.title.includes('Сотрудник'));
  assert.equal(group.peer_name, null);
  assert.equal(group.can_rename, true);
  const next = await create();
  assert.equal(next.status, 201);
  assert.notEqual(next.body.conversation.id, id);
  assert.equal((await adminAgent.patch(path + '/title').set('X-CSRF-Token', adminCsrf).send({ title: 'Другой' })).status, 403);
  const rename = await employeeAgent.patch(path + '/title').set('X-CSRF-Token', employeeCsrf).send({ title: ' Проект ' });
  assert.equal(rename.status, 200);
  assert.equal((await colleagueAgent.get(path)).body.conversation.title, 'Проект');
  const named = await create('Чат с Администратор');
  assert.equal(named.status, 201);
  assert.equal(named.body.conversation.automatic_title, false);
  assert.equal((await create()).body.conversation.id, next.body.conversation.id);
});

test('создание группы не меняет личную переписку и проверяет весь состав', async () => {
  const create = (participant_ids: string[], title?: string) => employeeAgent.post('/api/v1/conversations')
    .set('X-CSRF-Token', employeeCsrf).send({ participant_ids, title });
  assert.equal((await create([])).status, 422);
  assert.equal((await create([adminId, blockedUserId], 'Отменённая группа')).status, 422);
  assert.equal((await pool.query("SELECT id FROM conversations WHERE title = 'Отменённая группа'")).rowCount, 0);
  const personal = await create([colleagueId]);
  const group = await create([colleagueId, adminId, colleagueId]);
  assert.equal(group.status, 201);
  assert.notEqual(group.body.conversation.id, personal.body.conversation.id);
  assert.equal(group.body.conversation.automatic_title, true);
  assert.equal(group.body.conversation.participant_names.length, 3);
  assert.equal(group.body.conversation.peer_name, null);
  assert.equal(group.body.conversation.can_rename, true);
  const named = await create([adminId, colleagueId], 'Отдел');
  assert.equal(named.body.conversation.title, 'Отдел');
  assert.equal((await create([colleagueId])).body.conversation.id, personal.body.conversation.id);
});

test('владелец исключает участника, передаёт права при выходе, последний выход архивирует чат', async () => {
  const chat = await employeeAgent.post('/api/v1/conversations').set('X-CSRF-Token', employeeCsrf)
    .send({ participant_ids: [colleagueId, adminId] });
  const id = chat.body.conversation.id;
  const path = '/api/v1/conversations/' + id;
  const members = path + '/participants/';
  const socket = await openRealtime('lotos_session=' + encodeURIComponent((await createSession(colleagueId)).token));
  try {
    assert.equal((await colleagueAgent.delete(members + employeeId).set('X-CSRF-Token', colleagueCsrf)).status, 403);
    assert.equal((await adminAgent.delete(members + colleagueId).set('X-CSRF-Token', adminCsrf)).status, 403);
    const left = waitForRealtime<{event: string; conversation_id: string}>(socket,
      payload => payload.event === 'conversation.left' && payload.conversation_id === id);
    assert.equal((await employeeAgent.delete(members + colleagueId).set('X-CSRF-Token', employeeCsrf)).status, 200);
    await left;
    assert.equal((await colleagueAgent.get(path + '/messages')).status, 404);
    assert.equal((await colleagueAgent.post(path + '/messages').set('X-CSRF-Token', colleagueCsrf)
      .send({ body: 'Тест', client_message_id: 'left-message-01' })).status, 404);
    const personal = await employeeAgent.post('/api/v1/conversations').set('X-CSRF-Token', employeeCsrf).send({ participant_id: adminId });
    assert.notEqual(personal.body.conversation.id, id);
    assert.equal((await employeeAgent.post(path + '/participants').set('X-CSRF-Token', employeeCsrf).send({ user_id: colleagueId })).status, 201);
    assert.equal((await colleagueAgent.delete(members + colleagueId).set('X-CSRF-Token', colleagueCsrf)).status, 200);
    assert.equal((await employeeAgent.delete(members + employeeId).set('X-CSRF-Token', employeeCsrf)).status, 422);
    assert.equal((await employeeAgent.delete(members + employeeId).set('X-CSRF-Token', employeeCsrf).send({ successor_id: adminId })).status, 200);
    assert.equal((await adminAgent.patch(path + '/title').set('X-CSRF-Token', adminCsrf).send({ title: 'После передачи' })).status, 200);
    assert.equal((await adminAgent.delete(members + adminId).set('X-CSRF-Token', adminCsrf)).status, 200);
    const archived = (await adminAgent.get(path)).body.conversation;
    assert.ok(archived.archived_at);
    assert.equal(archived.is_participant, false);
    assert.equal((await employeeAgent.delete('/api/v1/conversations/' + generalId + '/participants/' + employeeId)
      .set('X-CSRF-Token', employeeCsrf)).status, 403);
  } finally { socket.close(); }
});

test('чат договора: исключение, повторное приглашение, выход и передача прав без смены договора', async () => {
  const inserted = await pool.query(`INSERT INTO conversations (type, access_type, title, created_by)
    VALUES ('contract', 'participants', 'Договор Тест', $1) RETURNING id`, [employeeId]);
  const id = inserted.rows[0].id;
  const path = '/api/v1/conversations/' + id;
  const members = path + '/participants';
  const open = '/api/v1/integrations/bplus/contracts/90001/chat';
  await pool.query("INSERT INTO contract_chats (conversation_id, source, external_contract_id) VALUES ($1, 'bplus', '90001')", [id]);
  await pool.query("INSERT INTO conversation_participants (conversation_id, user_id, member_role) VALUES ($1, $2, 'owner')", [id, employeeId]);
  const invite = () => employeeAgent.post(members).set('X-CSRF-Token', employeeCsrf).send({ user_id: colleagueId });
  const leave = (successor_id?: string) => employeeAgent.delete(members + '/' + employeeId)
    .set('X-CSRF-Token', employeeCsrf).send({ successor_id });
  const exit = () => colleagueAgent.delete(members + '/' + colleagueId).set('X-CSRF-Token', colleagueCsrf);
  assert.equal((await invite()).status, 201);
  assert.equal((await colleagueAgent.delete(members + '/' + employeeId).set('X-CSRF-Token', colleagueCsrf)).status, 403);
  assert.equal((await employeeAgent.delete(members + '/' + colleagueId).set('X-CSRF-Token', employeeCsrf)).status, 200);
  assert.equal((await colleagueAgent.get(path + '/messages')).status, 404);
  assert.equal((await colleagueAgent.post(open).set('X-CSRF-Token', colleagueCsrf)).status, 404);
  assert.equal((await invite()).status, 201);
  assert.equal((await exit()).status, 200);
  assert.equal((await invite()).status, 201);
  assert.equal((await leave()).status, 422);
  assert.equal((await leave(colleagueId)).status, 200);
  assert.equal((await colleagueAgent.get(members)).body.participants[0].member_role, 'owner');
  assert.equal((await colleagueAgent.patch(path + '/title').set('X-CSRF-Token', colleagueCsrf).send({ title: 'Другое' })).status, 403);
  assert.equal((await exit()).status, 200);
  const archived = (await adminAgent.get(path)).body.conversation;
  assert.ok(archived.archived_at);
  assert.equal(archived.contract.external_id, '90001');
  assert.equal((await employeeAgent.post(open).set('X-CSRF-Token', employeeCsrf)).status, 404);
});

test('WebSocket доставляет закрытый чат участникам и администратору-неучастнику', async () => {
  const adminSession = await createSession(adminId);
  const adminSocket = await openRealtime(`lotos_session=${encodeURIComponent(adminSession.token)}`);
  const colleagueSession = await createSession(colleagueId);
  const colleagueSocket = await openRealtime(`lotos_session=${encodeURIComponent(colleagueSession.token)}`);
  const outsiderSession = await createSession(passwordUserId);
  const outsiderSocket = await openRealtime(`lotos_session=${encodeURIComponent(outsiderSession.token)}`);

  type ConversationEvent = { event: string; conversation: { id: string; is_participant: boolean } };
  type MessageEvent = { event: string; message: { id: string } };
  let outsiderReceived = false;
  const onOutsiderMessage = (data: import('ws').RawData) => {
    const payload = JSON.parse(data.toString()) as { conversation_id?: string };
    if (payload.conversation_id) outsiderReceived = true;
  };
  outsiderSocket.on('message', onOutsiderMessage);

  const adminCreatedPromise = waitForRealtime<ConversationEvent>(adminSocket, (payload) => (
    payload.event === 'conversation.created' && payload.conversation?.title === 'Аудит'
  ));
  const colleagueCreatedPromise = waitForRealtime<ConversationEvent>(colleagueSocket, (payload) => (
    payload.event === 'conversation.created' && payload.conversation?.title === 'Аудит'
  ));
  const created = await employeeAgent.post('/api/v1/conversations')
    .set('X-CSRF-Token', employeeCsrf).send({ participant_id: colleagueId, title: 'Аудит' });
  assert.equal(created.status, 201);
  const closedId = created.body.conversation.id as string;

  const adminCreated = await adminCreatedPromise;
  assert.equal(adminCreated.conversation.id, closedId);
  assert.equal(adminCreated.conversation.is_participant, false);
  const colleagueCreated = await colleagueCreatedPromise;
  assert.equal(colleagueCreated.conversation.id, closedId);
  assert.equal(colleagueCreated.conversation.is_participant, true);

  const adminMessagePromise = waitForRealtime<MessageEvent>(adminSocket, (payload) => (
    payload.event === 'message.created' && payload.message?.body === 'Сообщение для администратора'
  ));
  const sent = await employeeAgent.post(`/api/v1/conversations/${closedId}/messages`)
    .set('X-CSRF-Token', employeeCsrf).send({ body: 'Сообщение для администратора', client_message_id: 'closed-realtime-1' });
  assert.equal(sent.status, 201);
  const adminMessage = await adminMessagePromise;
  assert.equal(adminMessage.message.id, sent.body.message.id);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(outsiderReceived, false);

  outsiderSocket.off('message', onOutsiderMessage);
  await new Promise<void>((resolve) => { adminSocket.once('close', () => resolve()); adminSocket.close(); });
  await new Promise<void>((resolve) => { colleagueSocket.once('close', () => resolve()); colleagueSocket.close(); });
  await new Promise<void>((resolve) => { outsiderSocket.once('close', () => resolve()); outsiderSocket.close(); });
});

test('администратор удаляет закрытый чат, участники получают уведомление', async () => {
  const created = await employeeAgent.post('/api/v1/conversations')
    .set('X-CSRF-Token', employeeCsrf).send({ participant_id: passwordUserId });
  assert.equal(created.status, 201);
  const closedId = created.body.conversation.id as string;
  const sent = await employeeAgent.post(`/api/v1/conversations/${closedId}/messages`)
    .set('X-CSRF-Token', employeeCsrf).send({ body: 'Сообщение в удаляемом чате', client_message_id: 'closed-delete-1' });
  assert.equal(sent.status, 201);

  const employeeSession = await createSession(employeeId);
  const socket = await openRealtime(`lotos_session=${encodeURIComponent(employeeSession.token)}`);
  type DeletedEvent = { event: string; conversation_id: string };
  const deletedPromise = waitForRealtime<DeletedEvent>(socket, (payload) => (
    payload.event === 'conversation.deleted' && payload.conversation_id === closedId
  ));

  const removed = await adminAgent.delete(`/api/v1/admin/conversations/${closedId}`)
    .set('X-CSRF-Token', adminCsrf);
  assert.equal(removed.status, 200);
  const deletedEvent = await deletedPromise;
  assert.equal(deletedEvent.conversation_id, closedId);

  assert.equal((await pool.query('SELECT 1 FROM conversations WHERE id = $1', [closedId])).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM messages WHERE conversation_id = $1', [closedId])).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM conversation_participants WHERE conversation_id = $1', [closedId])).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM conversation_reads WHERE conversation_id = $1', [closedId])).rowCount, 0);
  assert.equal((await employeeAgent.get(`/api/v1/conversations/${closedId}`)).status, 404);
  const employeeList = await employeeAgent.get('/api/v1/conversations');
  assert.equal(employeeList.body.conversations.some((item: { id: string }) => item.id === closedId), false);

  const auditEntry = await pool.query(
    "SELECT metadata FROM admin_audit_log WHERE action = 'admin.conversation_deleted' AND target_id = $1",
    [closedId],
  );
  assert.equal(auditEntry.rowCount, 1);
  assert.equal((auditEntry.rows[0].metadata as { type?: string }).type, 'closed');

  await new Promise<void>((resolve) => { socket.once('close', () => resolve()); socket.close(); });
});

test('администратор очищает общий чат', async () => {
  const before = await pool.query<{ count: string }>('SELECT count(*) FROM messages WHERE conversation_id = $1', [generalId]);
  assert.ok(Number(before.rows[0].count) > 0);

  const forbidden = await employeeAgent.post('/api/v1/admin/conversations/general/clear')
    .set('X-CSRF-Token', employeeCsrf);
  assert.equal(forbidden.status, 403);
  const withoutCsrf = await adminAgent.post('/api/v1/admin/conversations/general/clear');
  assert.equal(withoutCsrf.status, 403);

  const employeeSession = await createSession(employeeId);
  const socket = await openRealtime('lotos_session=' + encodeURIComponent(employeeSession.token));
  type PrunedEvent = { event: string; message_ids: string[]; conversation: { unread_count: number } };
  const prunedPromise = waitForRealtime<PrunedEvent>(socket, (payload) => payload.event === 'messages.pruned');

  const cleared = await adminAgent.post('/api/v1/admin/conversations/general/clear')
    .set('X-CSRF-Token', adminCsrf);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.conversation_id, generalId);
  assert.equal(cleared.body.message_count, Number(before.rows[0].count));

  const pruned = await prunedPromise;
  assert.equal(pruned.message_ids.length, Number(before.rows[0].count));

  assert.equal(Number((await pool.query<{ count: string }>('SELECT count(*) FROM messages WHERE conversation_id = $1', [generalId])).rows[0].count), 0);
  assert.equal(Number((await pool.query<{ count: string }>(
    'SELECT count(*) FROM message_entity_links l JOIN messages m ON m.id = l.message_id WHERE m.conversation_id = $1',
    [generalId],
  )).rows[0].count), 0);
  const markers = await pool.query<{ last_read_message_id: string | null }>(
    'SELECT last_read_message_id FROM conversation_reads WHERE conversation_id = $1',
    [generalId],
  );
  assert.ok(markers.rows.length > 0);
  for (const marker of markers.rows) assert.equal(marker.last_read_message_id, null);

  const history = await employeeAgent.get('/api/v1/conversations/' + generalId + '/messages');
  assert.equal(history.status, 200);
  assert.deepEqual(history.body.messages, []);

  const after = await employeeAgent.post('/api/v1/conversations/' + generalId + '/messages')
    .set('X-CSRF-Token', employeeCsrf).send({ body: 'После очистки', client_message_id: 'after-clear-1' });
  assert.equal(after.status, 201);
  const adminView = await adminAgent.get('/api/v1/conversations/' + generalId);
  assert.equal(adminView.body.conversation.unread_count, 1);

  const auditLog = await pool.query(
    "SELECT metadata FROM admin_audit_log WHERE action = 'admin.general_chat_cleared' AND target_id = $1",
    [generalId],
  );
  assert.equal(auditLog.rowCount, 1);
  assert.equal((auditLog.rows[0].metadata as { message_count?: number }).message_count, Number(before.rows[0].count));

  await new Promise<void>((resolve) => { socket.once('close', () => resolve()); socket.close(); });
});

test('администратор удаляет сотрудника: обезличивание, сессии, каталог и журнал', async () => {
  const created = await adminAgent.post('/api/v1/admin/users')
    .set('X-CSRF-Token', adminCsrf)
    .send({ login: 'deletable', display_name: 'Удаляемый сотрудник', password, role: 'employee' });
  assert.equal(created.status, 201);
  const deletableId = created.body.user.id as string;
  await createSession(deletableId); // активная сессия должна исчезнуть при удалении

  const forbidden = await employeeAgent.delete(`/api/v1/admin/users/${deletableId}`)
    .set('X-CSRF-Token', employeeCsrf);
  assert.equal(forbidden.status, 403);
  const withoutCsrf = await adminAgent.delete(`/api/v1/admin/users/${deletableId}`);
  assert.equal(withoutCsrf.status, 403);
  const self = await adminAgent.delete(`/api/v1/admin/users/${adminId}`)
    .set('X-CSRF-Token', adminCsrf);
  assert.equal(self.status, 409);

  const removed = await adminAgent.delete(`/api/v1/admin/users/${deletableId}`)
    .set('X-CSRF-Token', adminCsrf);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.user.display_name, 'Удалённый сотрудник');
  assert.equal(removed.body.user.is_active, false);

  const row = await pool.query<{ login: string; display_name: string; is_active: boolean; deleted_at: Date | null; last_login_at: Date | null }>(
    'SELECT login, display_name, is_active, deleted_at, last_login_at FROM users WHERE id = $1',
    [deletableId],
  );
  assert.match(row.rows[0].login, /^deleted-/);
  assert.equal(row.rows[0].display_name, 'Удалённый сотрудник');
  assert.equal(row.rows[0].is_active, false);
  assert.ok(row.rows[0].deleted_at);
  assert.equal(row.rows[0].last_login_at, null);
  const sessions = await pool.query<{ count: string }>('SELECT count(*) FROM sessions WHERE user_id = $1', [deletableId]);
  assert.equal(Number(sessions.rows[0].count), 0);

  const list = await adminAgent.get('/api/v1/admin/users');
  assert.equal(list.body.users.some((item: { id: string }) => item.id === deletableId), false);
  const patched = await adminAgent.patch(`/api/v1/admin/users/${deletableId}`)
    .set('X-CSRF-Token', adminCsrf).send({ display_name: 'Восстановление' });
  assert.equal(patched.status, 404);
  const repeated = await adminAgent.delete(`/api/v1/admin/users/${deletableId}`)
    .set('X-CSRF-Token', adminCsrf);
  assert.equal(repeated.status, 404);
  const catalog = await employeeAgent.get('/api/v1/users');
  assert.equal(catalog.body.users.some((item: { id: string }) => item.id === deletableId), false);

  // Удаление сотрудника с историей: сообщения и участие в закрытом чате сохраняются обезличенно.
  const colleagueChats = await pool.query<{ conversation_id: string }>(
    `SELECT cp.conversation_id FROM conversation_participants cp
     JOIN conversations c ON c.id = cp.conversation_id
     WHERE cp.user_id = $1 AND c.type = 'closed'
     ORDER BY cp.conversation_id LIMIT 1`,
    [colleagueId],
  );
  const chatId = colleagueChats.rows[0].conversation_id;
  const authored = await colleagueAgent.post(`/api/v1/conversations/${chatId}/messages`)
    .set('X-CSRF-Token', colleagueCsrf).send({ body: 'Сообщение перед удалением', client_message_id: 'deletion-message-1' });
  assert.equal(authored.status, 201);
  const messageId = authored.body.message.id as string;

  const colleagueRemoved = await adminAgent.delete(`/api/v1/admin/users/${colleagueId}`)
    .set('X-CSRF-Token', adminCsrf);
  assert.equal(colleagueRemoved.status, 200);
  assert.equal((await colleagueAgent.get('/api/v1/auth/me')).status, 401);

  const history = await employeeAgent.get(`/api/v1/conversations/${chatId}/messages`);
  assert.equal(history.status, 200);
  const preserved = history.body.messages.find((item: { id: string }) => item.id === messageId);
  assert.ok(preserved);
  assert.equal(preserved.body, 'Сообщение перед удалением');
  assert.equal(preserved.author.display_name, 'Удалённый сотрудник');
  const participants = await employeeAgent.get(`/api/v1/conversations/${chatId}/participants`);
  assert.ok(participants.body.participants.some((item: { display_name: string }) => item.display_name === 'Удалённый сотрудник'));

  const auditLog = await adminAgent.get('/api/v1/admin/audit-log');
  assert.ok(auditLog.body.entries.some((entry: { action: string }) => entry.action === 'admin.user_deleted'));
});

test('команда create-admin сохраняет имя и хеш пароля в правильных полях', async () => {
  await promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/server/db/create-admin.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      ADMIN_LOGIN: 'created-admin',
      ADMIN_PASSWORD: password,
      ADMIN_DISPLAY_NAME: 'Созданный администратор',
    },
  });
  const result = await pool.query("SELECT * FROM users WHERE login = 'created-admin'");
  assert.equal(result.rowCount, 1);
  assert.equal(result.rows[0].display_name, 'Созданный администратор');
  assert.equal(result.rows[0].role, 'admin');
  assert.notEqual(result.rows[0].password_hash, 'Созданный администратор');
  assert.equal(await bcrypt.compare(password, result.rows[0].password_hash), true);
});

test('WebSocket доставляет новое сообщение авторизованному сотруднику', async () => {
  const { cookie } = await fetchLogin('employee');
  const socket = await openRealtime(cookie);
  const received = new Promise<{ event: string; message: { client_message_id: string } }>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Тайм-аут WebSocket')), 3000);
    socket.on('message', (data) => {
      const payload = JSON.parse(data.toString());
      if (payload.message?.client_message_id === 'realtime-message-1') {
        clearTimeout(timeout);
        resolve(payload);
      }
    });
  });
  const sent = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf).send({ body: 'Realtime', client_message_id: 'realtime-message-1' });
  assert.equal(sent.status, 201);
  const event = await received;
  assert.equal(event.event, 'message.created');
  await new Promise<void>((resolve) => {
    socket.once('close', () => resolve());
    socket.close();
  });
});

test('WebSocket доставляет редактирование и удаление с персональным счётчиком', async () => {
  type MutationEvent = {
    event: string;
    message: { id: string; body: string; deleted_at: string | null };
    conversation: { unread_count: number };
  };
  const { cookie } = await fetchLogin('admin');
  const socket = await openRealtime(cookie);
  const before = await adminAgent.get(`/api/v1/conversations/${generalId}`);
  const created = await employeeAgent.post(`/api/v1/conversations/${generalId}/messages`)
    .set('X-CSRF-Token', employeeCsrf)
    .send({ body: 'До realtime-изменения', client_message_id: 'realtime-edit-1' });
  const messageId = created.body.message.id as string;

  const updatedPromise = waitForRealtime<MutationEvent>(socket, (payload) => payload.event === 'message.updated' && payload.message?.id === messageId);
  const updated = await employeeAgent.patch(`/api/v1/conversations/${generalId}/messages/${messageId}`)
    .set('X-CSRF-Token', employeeCsrf).send({ body: 'После realtime-изменения' });
  assert.equal(updated.status, 200);
  const updatedEvent = await updatedPromise;
  assert.equal(updatedEvent.message.body, 'После realtime-изменения');
  assert.equal(updatedEvent.conversation.unread_count, before.body.conversation.unread_count + 1);

  const deletedPromise = waitForRealtime<MutationEvent>(socket, (payload) => payload.event === 'message.deleted' && payload.message?.id === messageId);
  const deleted = await employeeAgent.delete(`/api/v1/conversations/${generalId}/messages/${messageId}`)
    .set('X-CSRF-Token', employeeCsrf);
  assert.equal(deleted.status, 200);
  const deletedEvent = await deletedPromise;
  assert.equal(deletedEvent.message.body, '');
  assert.ok(deletedEvent.message.deleted_at);
  assert.equal(deletedEvent.conversation.unread_count, before.body.conversation.unread_count);
  await new Promise<void>((resolve) => {
    socket.once('close', () => resolve());
    socket.close();
  });
});

test('выход завершает сессию и realtime-соединение', async () => {
  const { baseUrl, cookie, csrfToken } = await fetchLogin('employee');
  const socket = await openRealtime(cookie);
  const closed = realtimeClosed(socket);
  const logout = await fetch(`${baseUrl}/api/v1/auth/logout`, {
    method: 'POST',
    headers: { Cookie: cookie, 'X-CSRF-Token': csrfToken },
  });
  assert.equal(logout.status, 200);
  assert.deepEqual(await closed, { code: 1008, reason: 'Session closed' });
  const me = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: cookie } });
  assert.equal(me.status, 401);
});

test('смена пароля отзывает другие realtime-сессии и сохраняет текущую', async () => {
  const current = await fetchLogin('password-user');
  const other = await fetchLogin('password-user');
  const currentSocket = await openRealtime(current.cookie);
  const otherSocket = await openRealtime(other.cookie);
  const otherClosed = realtimeClosed(otherSocket);
  const changed = await fetch(`${current.baseUrl}/api/v1/auth/change-password`, {
    method: 'POST',
    headers: { Cookie: current.cookie, 'X-CSRF-Token': current.csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ current_password: password, new_password: 'UpdatedIntegrationPass!2026' }),
  });
  assert.equal(changed.status, 200);
  assert.deepEqual(await otherClosed, { code: 1008, reason: 'Session revoked' });
  assert.equal(currentSocket.readyState, WebSocket.OPEN);
  const currentMe = await fetch(`${current.baseUrl}/api/v1/auth/me`, { headers: { Cookie: current.cookie } });
  const otherMe = await fetch(`${other.baseUrl}/api/v1/auth/me`, { headers: { Cookie: other.cookie } });
  assert.equal(currentMe.status, 200);
  assert.equal(otherMe.status, 401);
  const currentClosed = realtimeClosed(currentSocket);
  currentSocket.close();
  await currentClosed;
});
