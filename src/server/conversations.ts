import type { PoolClient } from 'pg';
import { canSendMessage, canViewConversation, isParticipant } from './access.js';
import { getContract } from './bplus.js';
import { pool, withTransaction, type DbClient } from './db/index.js';
import { errors } from './errors.js';
import { broadcastConversation } from './realtime.js';
import type { AuthUser } from './types.js';
import { uuid } from './validators.js';

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

export function serializeConversation(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    type: row.type,
    access_type: row.access_type,
    title: row.title,
    created_at: iso(row.created_at),
    archived_at: row.archived_at ? iso(row.archived_at) : null,
    last_activity_at: iso(row.last_activity_at),
    last_message: row.last_message_id ? {
      id: row.last_message_id,
      body: row.last_message_body,
      author_name: row.last_message_author,
      created_at: iso(row.last_message_created_at),
    } : null,
    contract: row.external_contract_id ? {
      source: row.source,
      external_id: row.external_contract_id,
      number: row.contract_number,
      client_name: row.client_name_snapshot,
    } : null,
  };
}

export function serializeMessage(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    body: row.body,
    client_message_id: row.client_message_id,
    created_at: iso(row.created_at),
    author: { id: row.author_id, display_name: row.author_name },
    entity: row.external_entity_id ? {
      source: row.source,
      type: row.entity_type,
      external_id: row.external_entity_id,
      display_number: row.display_number,
      display_title: row.display_title,
    } : null,
  };
}

const conversationFrom = `FROM conversations c
  LEFT JOIN contract_chats cc ON cc.conversation_id = c.id
  LEFT JOIN LATERAL (
    SELECT m.id, m.body, m.created_at, u.display_name
    FROM messages m JOIN users u ON u.id = m.author_id
    WHERE m.conversation_id = c.id
    ORDER BY m.created_at DESC, m.id DESC LIMIT 1
  ) lm ON true`;

function conversationColumns(): string {
  return `c.*, cc.source, cc.external_contract_id, cc.contract_number, cc.client_name_snapshot,
    lm.id AS last_message_id, lm.body AS last_message_body, lm.created_at AS last_message_created_at,
    lm.display_name AS last_message_author`;
}

async function authorizeConversation(db: DbClient, user: AuthUser, row: Record<string, unknown>): Promise<void> {
  const participant = row.access_type === 'participants' && user.role !== 'admin'
    ? await isParticipant(db, row.id as string, user.id)
    : false;
  const conversation = {
    accessType: row.access_type as 'all_employees' | 'participants',
    archivedAt: row.archived_at ? iso(row.archived_at) : null,
  };
  if (!canViewConversation(user, conversation, participant)) {
    throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
  }
}

export async function getConversation(user: AuthUser, conversationId: string, db: DbClient = pool): Promise<Record<string, unknown>> {
  const result = await db.query(
    `SELECT ${conversationColumns()} ${conversationFrom} WHERE c.id = $1`,
    [conversationId],
  );
  const row = result.rows[0];
  if (!row) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
  await authorizeConversation(db, user, row);
  return row;
}

export async function getGeneralConversation(user: AuthUser): Promise<Record<string, unknown>> {
  const result = await pool.query(`SELECT ${conversationColumns()} ${conversationFrom} WHERE c.type = 'general'`);
  if (!result.rows[0]) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Общий чат не найден');
  return getConversation(user, result.rows[0].id);
}

export async function listConversations(user: AuthUser, includeArchived = true): Promise<Record<string, unknown>[]> {
  const result = await pool.query(
    `SELECT ${conversationColumns()} ${conversationFrom}
     WHERE c.access_type = 'all_employees' OR $2 = 'admin' OR EXISTS (
       SELECT 1 FROM conversation_participants cp WHERE cp.conversation_id = c.id AND cp.user_id = $1
     )
     ORDER BY CASE WHEN c.type = 'general' THEN 0 ELSE 1 END, c.last_activity_at DESC, c.id`,
    [user.id, user.role],
  );
  return (includeArchived ? result.rows : result.rows.filter((row) => !row.archived_at)).map(serializeConversation);
}

export async function getMessageById(db: DbClient, messageId: string): Promise<Record<string, unknown>> {
  const result = await db.query(
    `SELECT m.*, u.display_name AS author_name,
            l.source, l.entity_type, l.external_entity_id, l.display_number, l.display_title
     FROM messages m JOIN users u ON u.id = m.author_id
     LEFT JOIN message_entity_links l ON l.message_id = m.id
     WHERE m.id = $1`,
    [messageId],
  );
  if (!result.rows[0]) throw errors.notFound('MESSAGE_NOT_FOUND', 'Сообщение не найдено');
  return serializeMessage(result.rows[0]);
}

interface Cursor {
  createdAt: string;
  id: string;
}

function parseCursor(value: unknown): Cursor | null {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string') throw errors.validation('Некорректный курсор');
  const separator = value.indexOf('|');
  if (separator < 1) throw errors.validation('Некорректный курсор');
  const createdAt = value.slice(0, separator);
  const id = value.slice(separator + 1);
  if (Number.isNaN(Date.parse(createdAt))) throw errors.validation('Некорректный курсор');
  try {
    uuid(id);
  } catch {
    throw errors.validation('Некорректный курсор');
  }
  return { createdAt, id };
}

export function messageCursor(message: Record<string, unknown>): string {
  return `${message.created_at}|${message.id}`;
}

export async function getHistory(
  user: AuthUser,
  conversationId: string,
  beforeValue: unknown,
  afterValue: unknown,
  limit: number,
): Promise<Record<string, unknown>> {
  await getConversation(user, conversationId);
  const before = parseCursor(beforeValue);
  const after = parseCursor(afterValue);
  if (before && after) throw errors.validation('Используйте только один курсор');
  const values: unknown[] = [conversationId];
  let condition = '';
  if (before) {
    values.push(before.createdAt, before.id);
    condition = 'AND (m.created_at, m.id) < ($2::timestamptz, $3::uuid)';
  }
  if (after) {
    values.push(after.createdAt, after.id);
    condition = 'AND (m.created_at, m.id) > ($2::timestamptz, $3::uuid)';
  }
  values.push(limit + 1);
  const result = await pool.query(
    `SELECT m.*, u.display_name AS author_name,
            l.source, l.entity_type, l.external_entity_id, l.display_number, l.display_title
     FROM messages m JOIN users u ON u.id = m.author_id
     LEFT JOIN message_entity_links l ON l.message_id = m.id
     WHERE m.conversation_id = $1 ${condition}
     ORDER BY m.created_at ${after ? 'ASC' : 'DESC'}, m.id ${after ? 'ASC' : 'DESC'}
     LIMIT $${values.length}`,
    values,
  );
  const rows = result.rows.slice(0, limit);
  const messages = (after ? rows : rows.reverse()).map(serializeMessage);
  return {
    messages,
    has_more: result.rows.length > limit,
    next_before: !after && messages.length ? messageCursor(messages[0]) : null,
    after_cursor: messages.length ? messageCursor(messages[messages.length - 1]) : null,
  };
}

interface MessageInput {
  body: unknown;
  clientMessageId: unknown;
  entity?: { externalId: unknown };
}

export async function createMessage(user: AuthUser, conversationId: string, input: MessageInput): Promise<Record<string, unknown>> {
  if (typeof input.body !== 'string') throw errors.validation('Некорректный текст сообщения');
  const body = input.body.replace(/\r\n?/g, '\n').trim();
  if (typeof input.clientMessageId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(input.clientMessageId)) {
    throw errors.validation('Некорректный client_message_id');
  }
  if (!input.entity && (!body || body.length > 4000)) throw errors.validation('Сообщение должно содержать от 1 до 4000 символов');
  if (body.length > 4000) throw errors.validation('Сообщение не должно превышать 4000 символов');
  const clientMessageId = input.clientMessageId;
  const existing = await pool.query<{ id: string; conversation_id: string }>(
    'SELECT id, conversation_id FROM messages WHERE author_id = $1 AND client_message_id = $2',
    [user.id, clientMessageId],
  );
  if (existing.rows[0]) {
    if (existing.rows[0].conversation_id !== conversationId) throw errors.conflict('client_message_id уже использован');
    return getMessageById(pool, existing.rows[0].id);
  }

  const contract = input.entity ? await getContract(String(input.entity.externalId ?? '')) : null;
  const messageId = await withTransaction(async (client: PoolClient) => {
    const conversationResult = await client.query(
      'SELECT * FROM conversations WHERE id = $1 FOR UPDATE',
      [conversationId],
    );
    const conversation = conversationResult.rows[0];
    if (!conversation) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
    const participant = conversation.access_type === 'participants' && user.role !== 'admin'
      ? await isParticipant(client, conversationId, user.id) : false;
    if (!canViewConversation(user, {
      accessType: conversation.access_type,
    }, participant)) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
    if (!canSendMessage(user, {
      accessType: conversation.access_type,
      archivedAt: conversation.archived_at ? iso(conversation.archived_at) : null,
    }, participant)) throw new Error('ARCHIVED');
    if (contract && conversation.type !== 'general') throw errors.validation('Карточку договора можно отправить только в общий чат');
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO messages (conversation_id, author_id, body, client_message_id)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [conversationId, user.id, body, clientMessageId],
    );
    const id = inserted.rows[0].id;
    if (contract) {
      await client.query(
        `INSERT INTO message_entity_links
           (message_id, source, entity_type, external_entity_id, display_number, display_title)
         VALUES ($1, 'bplus', 'contract', $2, $3, $4)`,
        [id, contract.id, contract.number, contract.clientName],
      );
    }
    await client.query('UPDATE conversations SET last_activity_at = now() WHERE id = $1', [conversationId]);
    return id;
  }).catch(async (error) => {
    if (error instanceof Error && error.message === 'ARCHIVED') throw errors.conflict('Чат переведён в архив. Отправка недоступна');
    if ((error as { code?: string }).code === '23505') {
      const duplicate = await pool.query<{ id: string }>(
        'SELECT id FROM messages WHERE author_id = $1 AND client_message_id = $2',
        [user.id, clientMessageId],
      );
      if (duplicate.rows[0]) return duplicate.rows[0].id;
    }
    throw error;
  });
  const message = await getMessageById(pool, messageId);
  await broadcastConversation('message.created', conversationId, { message });
  return message;
}

export async function findOrCreateContractChat(user: AuthUser, externalId: string): Promise<Record<string, unknown>> {
  const existing = await pool.query('SELECT conversation_id FROM contract_chats WHERE source = $1 AND external_contract_id = $2', ['bplus', externalId]);
  if (existing.rows[0]) {
    const conversation = await getConversation(user, existing.rows[0].conversation_id);
    return serializeConversation(conversation);
  }
  let contract;
  try {
    contract = await getContract(externalId);
  } catch (error) {
    const snapshot = await pool.query(
      `SELECT external_entity_id, display_number, display_title FROM message_entity_links
       WHERE source = 'bplus' AND entity_type = 'contract' AND external_entity_id = $1
       ORDER BY id DESC LIMIT 1`,
      [externalId],
    );
    if (!snapshot.rows[0]) throw error;
    contract = { id: externalId, number: snapshot.rows[0].display_number, clientName: snapshot.rows[0].display_title };
  }
  try {
    const conversationId = await withTransaction(async (client) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO conversations (type, access_type, title, created_by)
         VALUES ('contract', 'all_employees', $1, $2) RETURNING id`,
        [`Договор ${contract.number || externalId}`, user.id],
      );
      const id = inserted.rows[0].id;
      await client.query(
        `INSERT INTO contract_chats
           (conversation_id, source, external_contract_id, contract_number, client_name_snapshot)
         VALUES ($1, 'bplus', $2, $3, $4)`,
        [id, externalId, contract.number, contract.clientName],
      );
      return id;
    });
    const conversation = serializeConversation(await getConversation(user, conversationId));
    await broadcastConversation('conversation.created', conversationId, { conversation });
    return conversation;
  } catch (error) {
    if ((error as { code?: string }).code !== '23505') throw error;
    const duplicate = await pool.query('SELECT conversation_id FROM contract_chats WHERE source = $1 AND external_contract_id = $2', ['bplus', externalId]);
    if (!duplicate.rows[0]) throw error;
    return serializeConversation(await getConversation(user, duplicate.rows[0].conversation_id));
  }
}
