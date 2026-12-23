import type { PoolClient } from 'pg';
import { canSendMessage, canViewConversation, isParticipant } from './access.js';
import { queuePush } from './push.js';
import { getContract } from './bplus.js';
import { pool, withTransaction, type DbClient } from './db/index.js';
import { errors } from './errors.js';
import { broadcastConversation, broadcastUser } from './realtime.js';
import type { AuthUser } from './types.js';
import { optionalString, requiredString, uuid } from './validators.js';

const GENERAL_MESSAGE_LIMIT = 500;
const MAX_MENTIONS = 20;
const MESSAGE_FROM = `FROM messages m
  JOIN users u ON u.id = m.author_id
  LEFT JOIN message_entity_links l ON l.message_id = m.id
  LEFT JOIN messages reply ON reply.id = m.reply_to_message_id
  LEFT JOIN users reply_author ON reply_author.id = reply.author_id`;
const MESSAGE_COLUMNS = `m.*, u.display_name AS author_name,
  COALESCE((SELECT json_agg(json_build_object('emoji', r.emoji, 'user_id', r.user_id, 'display_name', ru.display_name)
    ORDER BY r.emoji, ru.display_name, r.user_id) FROM message_reactions r JOIN users ru ON ru.id = r.user_id
    WHERE r.message_id = m.id), '[]'::json) AS reactions,
  l.source, l.entity_type, l.external_entity_id, l.display_number, l.display_title,
  reply.id AS reply_to_existing_id, reply.body AS reply_to_body,
  reply.created_at AS reply_to_created_at, reply.deleted_at AS reply_to_deleted_at,
  reply.author_id AS reply_to_author_id, reply_author.display_name AS reply_to_author_name,
  EXISTS(SELECT 1 FROM message_entity_links reply_link WHERE reply_link.message_id = reply.id) AS reply_to_has_entity,
  COALESCE((
    SELECT json_agg(json_build_object('user_id', mention.user_id, 'display_name', mention.display_name)
                    ORDER BY mention.display_name, mention.user_id)
    FROM message_mentions mention WHERE mention.message_id = m.id
  ), '[]'::json) AS mentions`;

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

export function serializeConversation(row: Record<string, unknown>): Record<string, unknown> {
  const members = (row.members ?? []) as { name: string; self: boolean }[];
  const peers = members.filter(member => !member.self).map(member => member.name);
  const automatic = row.type === 'closed' && Boolean(row.automatic_title);
  const personalTitle = peers.slice(0, 2).join(', ') + (peers.length > 2 ? ` и ещё ${peers.length - 2}` : '');
  return {
    id: row.id,
    type: row.type,
    access_type: row.access_type,
    is_participant: Boolean(row.is_participant),
    participant_names: members.map(member => member.name),
    ...(row.type === 'closed' ? {
      automatic_title: automatic,
      can_rename: Boolean(row.is_owner && row.is_participant && !row.archived_at),
      peer_name: members.length === 2 && peers.length === 1 ? peers[0] : null,
    } : {}),
    title: automatic ? personalTitle || 'Закрытый чат' : row.title,
    created_at: iso(row.created_at),
    archived_at: row.archived_at ? iso(row.archived_at) : null,
    last_activity_at: iso(row.last_activity_at),
    unread_count: Number(row.unread_count ?? 0),
    has_unread_mention: Boolean(row.first_unread_mention_id),
    first_unread_mention_id: row.first_unread_mention_id ?? null,
    last_message: row.last_message_id ? {
      id: row.last_message_id,
      body: row.last_message_deleted_at ? '' : row.last_message_body,
      author_name: row.last_message_author,
      created_at: iso(row.last_message_created_at),
      edited_at: row.last_message_edited_at ? iso(row.last_message_edited_at) : null,
      deleted_at: row.last_message_deleted_at ? iso(row.last_message_deleted_at) : null,
    } : null,
    contract: row.external_contract_id ? {
      source: row.source,
      external_id: row.external_contract_id,
      number: row.contract_number,
      client_name: row.client_name_snapshot,
    } : null,
  };
}

interface MessageReadReceipts {
  reader_ids: string[];
  expected_count: number | null;
}

async function attachReadReceipts(
  messages: Record<string, unknown>[],
  user: AuthUser,
  db: DbClient = pool,
): Promise<Record<string, unknown>[]> {
  const ownMessages = messages.filter((message) => (
    (message.author as { id: string }).id === user.id && !message.deleted_at
  ));
  if (!ownMessages.length) return messages;
  const result = await db.query<{ id: string; reader_ids: string[]; expected_count: number | null }>(
    `SELECT m.id,
       COALESCE((
         SELECT json_agg(cr.user_id ORDER BY cr.user_id)
         FROM conversation_reads cr
         JOIN messages read_message ON read_message.id = cr.last_read_message_id
         WHERE cr.conversation_id = m.conversation_id
           AND cr.user_id <> m.author_id
           AND (read_message.created_at, read_message.id) >= (m.created_at, m.id)
           AND (c.access_type <> 'participants' OR EXISTS (
             SELECT 1 FROM conversation_participants reader_participant
             WHERE reader_participant.conversation_id = m.conversation_id
               AND reader_participant.user_id = cr.user_id
           ))
       ), '[]'::json) AS reader_ids,
       CASE WHEN c.access_type = 'participants' THEN (
         SELECT count(*)::integer FROM conversation_participants expected_participant
         WHERE expected_participant.conversation_id = m.conversation_id
           AND expected_participant.user_id <> m.author_id
       ) ELSE NULL END AS expected_count
     FROM messages m JOIN conversations c ON c.id = m.conversation_id
     WHERE m.id = ANY($1::uuid[]) AND m.author_id = $2
       AND c.type IN ('closed', 'contract')`,
    [ownMessages.map((message) => message.id), user.id],
  );
  const receipts = new Map<string, MessageReadReceipts>(result.rows.map((row) => [row.id, {
    reader_ids: row.reader_ids,
    expected_count: row.expected_count === null ? null : Number(row.expected_count),
  }]));
  return messages.map((message) => {
    const summary = receipts.get(message.id as string);
    return summary ? { ...message, read_receipts: summary } : message;
  });
}

export function serializeMessage(row: Record<string, unknown>): Record<string, unknown> {
  const deleted = Boolean(row.deleted_at);
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    body: deleted ? '' : row.body,
    client_message_id: row.client_message_id,
    created_at: iso(row.created_at),
    edited_at: row.edited_at ? iso(row.edited_at) : null,
    deleted_at: row.deleted_at ? iso(row.deleted_at) : null,
    author: { id: row.author_id, display_name: row.author_name },
    reply_to: !deleted && row.reply_to_message_id ? {
      id: row.reply_to_message_id,
      body: row.reply_to_existing_id && !row.reply_to_deleted_at ? row.reply_to_body : '',
      author: row.reply_to_author_id ? { id: row.reply_to_author_id, display_name: row.reply_to_author_name } : null,
      created_at: row.reply_to_created_at ? iso(row.reply_to_created_at) : null,
      deleted_at: row.reply_to_deleted_at ? iso(row.reply_to_deleted_at) : null,
      has_entity: Boolean(row.reply_to_existing_id && row.reply_to_has_entity),
      unavailable: !row.reply_to_existing_id,
    } : null,
    mentions: !deleted && Array.isArray(row.mentions) ? row.mentions : [],
    reactions: !deleted && Array.isArray(row.reactions) ? row.reactions : [],
    reaction_version: row.reaction_version ?? 0,
    entity: !deleted && row.external_entity_id ? {
      source: row.source,
      type: row.entity_type,
      external_id: row.external_entity_id,
      display_number: row.display_number,
      display_title: row.display_title,
    } : null,
  };
}

function conversationFrom(userParameter: string): string {
  return `FROM conversations c
    LEFT JOIN contract_chats cc ON cc.conversation_id = c.id
    LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = ${userParameter}
    LEFT JOIN messages read_message ON read_message.id = cr.last_read_message_id
    LEFT JOIN LATERAL (
      SELECT m.id, m.body, m.created_at, m.edited_at, m.deleted_at, u.display_name
      FROM messages m JOIN users u ON u.id = m.author_id
      WHERE m.conversation_id = c.id
      ORDER BY m.created_at DESC, m.id DESC LIMIT 1
    ) lm ON true`;
}

function conversationColumns(userParameter: string): string {
  return `c.*, cc.source, cc.external_contract_id, cc.contract_number, cc.client_name_snapshot,
    EXISTS(SELECT 1 FROM conversation_participants owner
           WHERE owner.conversation_id = c.id AND owner.user_id = ${userParameter} AND owner.member_role = 'owner') AS is_owner,
    ARRAY(SELECT json_build_object('name', p.display_name, 'self', cp.user_id = ${userParameter})
          FROM conversation_participants cp JOIN users p ON p.id = cp.user_id
          WHERE cp.conversation_id = c.id AND c.access_type = 'participants'
          ORDER BY p.display_name, p.id) AS members,
    lm.id AS last_message_id, lm.body AS last_message_body, lm.created_at AS last_message_created_at,
    lm.edited_at AS last_message_edited_at, lm.deleted_at AS last_message_deleted_at,
    lm.display_name AS last_message_author,
    EXISTS(SELECT 1 FROM conversation_participants cp
           WHERE cp.conversation_id = c.id AND cp.user_id = ${userParameter}) AS is_participant,
    (SELECT COUNT(*)::integer FROM messages unread
     WHERE unread.conversation_id = c.id AND unread.author_id <> ${userParameter}
       AND unread.deleted_at IS NULL
       AND (cr.last_read_message_id IS NULL
            OR (unread.created_at, unread.id) > (read_message.created_at, read_message.id))
    ) AS unread_count,
    (SELECT mentioned.id FROM messages mentioned
           JOIN message_mentions unread_mention ON unread_mention.message_id = mentioned.id
           WHERE mentioned.conversation_id = c.id AND unread_mention.user_id = ${userParameter}
             AND mentioned.author_id <> ${userParameter} AND mentioned.deleted_at IS NULL
             AND (cr.last_read_message_id IS NULL
                  OR (mentioned.created_at, mentioned.id) > (read_message.created_at, read_message.id))
           ORDER BY mentioned.created_at, mentioned.id LIMIT 1
    ) AS first_unread_mention_id`;
}

async function authorizeConversation(db: DbClient, user: AuthUser, row: Record<string, unknown>): Promise<void> {
  const participant = row.access_type === 'participants'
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
    `SELECT ${conversationColumns('$2')} ${conversationFrom('$2')} WHERE c.id = $1`,
    [conversationId, user.id],
  );
  const row = result.rows[0];
  if (!row) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
  await authorizeConversation(db, user, row);
  return row;
}

async function getConversationSnapshot(userId: string, conversationId: string): Promise<Record<string, unknown>> {
  const result = await pool.query(
    `SELECT ${conversationColumns('$2')} ${conversationFrom('$2')} WHERE c.id = $1`,
    [conversationId, userId],
  );
  if (!result.rows[0]) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
  return serializeConversation(result.rows[0]);
}

export async function getGeneralConversation(user: AuthUser): Promise<Record<string, unknown>> {
  const result = await pool.query("SELECT id FROM conversations WHERE type = 'general'");
  if (!result.rows[0]) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Общий чат не найден');
  return getConversation(user, result.rows[0].id);
}

export async function listConversations(user: AuthUser, includeArchived = true): Promise<Record<string, unknown>[]> {
  const result = await pool.query(
    `SELECT ${conversationColumns('$1')} ${conversationFrom('$1')}
     WHERE c.access_type = 'all_employees' OR $2 = 'admin' OR EXISTS (
       SELECT 1 FROM conversation_participants cp WHERE cp.conversation_id = c.id AND cp.user_id = $1
     )
     ORDER BY CASE WHEN c.type = 'general' THEN 0 ELSE 1 END, c.last_activity_at DESC, c.id`,
    [user.id, user.role],
  );
  return (includeArchived ? result.rows : result.rows.filter((row) => !row.archived_at)).map(serializeConversation);
}

export async function getMessageById(db: DbClient, messageId: string, user?: AuthUser): Promise<Record<string, unknown>> {
  const result = await db.query(
    `SELECT ${MESSAGE_COLUMNS} ${MESSAGE_FROM}
     WHERE m.id = $1`,
    [messageId],
  );
  if (!result.rows[0]) throw errors.notFound('MESSAGE_NOT_FOUND', 'Сообщение не найдено');
  const message = serializeMessage(result.rows[0]);
  return user ? (await attachReadReceipts([message], user, db))[0] : message;
}

async function saveReadMarker(db: DbClient, userId: string, conversationId: string, messageId: string): Promise<boolean> {
  const result = await db.query(
    `WITH advanced AS (
     INSERT INTO conversation_reads (user_id, conversation_id, last_read_message_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, conversation_id) DO UPDATE
     SET last_read_message_id = EXCLUDED.last_read_message_id, updated_at = now()
     WHERE conversation_reads.last_read_message_id IS NULL
        OR EXISTS (
       SELECT 1 FROM messages previous CROSS JOIN messages incoming
       WHERE previous.id = conversation_reads.last_read_message_id
         AND incoming.id = EXCLUDED.last_read_message_id
         AND (previous.created_at, previous.id) < (incoming.created_at, incoming.id)
     ) RETURNING user_id, conversation_id, last_read_message_id
     ), recorded AS (
       INSERT INTO read_checkpoints (conversation_id, user_id, message_created_at, message_id, read_at)
       SELECT a.conversation_id, a.user_id, m.created_at, m.id, clock_timestamp()
       FROM advanced a JOIN messages m ON m.id = a.last_read_message_id
       JOIN conversations c ON c.id = a.conversation_id WHERE c.type <> 'general'
       ON CONFLICT DO NOTHING
     ) SELECT user_id FROM advanced`,
    [userId, conversationId, messageId],
  );
  return (result.rowCount ?? 0) > 0;
}

async function broadcastReadMarker(userId: string, conversationId: string, messageId: string): Promise<void> {
  const result = await pool.query<{ created_at: Date; type: string; access_type: string; participant: boolean }>(
    `SELECT m.created_at, c.type, c.access_type,
       EXISTS(SELECT 1 FROM conversation_participants cp
              WHERE cp.conversation_id = c.id AND cp.user_id = $2) AS participant
     FROM messages m JOIN conversations c ON c.id = m.conversation_id
     WHERE m.id = $1 AND m.conversation_id = $3`,
    [messageId, userId, conversationId],
  );
  const marker = result.rows[0];
  if (!marker || marker.type === 'general' || (marker.access_type === 'participants' && !marker.participant)) return;
  await broadcastConversation('message.read', conversationId, {
    reader_id: userId,
    message_id: messageId,
    message_created_at: iso(marker.created_at),
  });
}

export async function markConversationRead(user: AuthUser, conversationId: string, messageId: string): Promise<Record<string, unknown>> {
  await getConversation(user, conversationId);
  const message = await pool.query(
    'SELECT id FROM messages WHERE id = $1 AND conversation_id = $2',
    [messageId, conversationId],
  );
  if (!message.rows[0]) throw errors.validation('Сообщение не принадлежит чату');
  const changed = await saveReadMarker(pool, user.id, conversationId, messageId);
  if (changed) await broadcastReadMarker(user.id, conversationId, messageId);
  return getConversation(user, conversationId);
}

export async function listMessageReaders(
  user: AuthUser,
  conversationId: string,
  messageId: string,
): Promise<Record<string, unknown>> {
  await getConversation(user, conversationId);
  const targetResult = await pool.query<{ id: string; author_id: string; created_at: string; type: string; access_type: string; deleted_at: Date | null }>(
    `SELECT m.id, m.author_id, m.created_at::text AS created_at, m.deleted_at, c.type, c.access_type
     FROM messages m JOIN conversations c ON c.id = m.conversation_id
     WHERE m.id = $1 AND m.conversation_id = $2`,
    [messageId, conversationId],
  );
  const target = targetResult.rows[0];
  if (!target || target.deleted_at) throw errors.notFound('MESSAGE_NOT_FOUND', 'Сообщение не найдено');
  if (target.type === 'general') throw errors.validation('Список прочитавших недоступен в общем чате');
  if (target.author_id !== user.id && user.role !== 'admin') throw errors.access();
  const result = await pool.query<{
    user_id: string;
    display_name: string;
    has_read: boolean;
    read_at: Date | null;
    mentioned: boolean;
  }>(
    `WITH status AS (
       SELECT u.id AS user_id, u.display_name,
         (SELECT cp.read_at FROM read_checkpoints cp
          WHERE cp.conversation_id = $1 AND cp.user_id = u.id
            AND (cp.message_created_at, cp.message_id) >= ($2::timestamptz, $3::uuid)
          ORDER BY cp.message_created_at, cp.message_id LIMIT 1) AS read_at,
         (read_message.id IS NOT NULL
          AND (read_message.created_at, read_message.id) >= ($2::timestamptz, $3::uuid)) AS has_read,
         participant.user_id IS NOT NULL AS participant,
         EXISTS(SELECT 1 FROM message_mentions mention
                WHERE mention.message_id = $4 AND mention.user_id = u.id) AS mentioned
       FROM users u
       LEFT JOIN conversation_reads cr ON cr.user_id = u.id AND cr.conversation_id = $1
       LEFT JOIN messages read_message ON read_message.id = cr.last_read_message_id
       LEFT JOIN conversation_participants participant
         ON participant.user_id = u.id AND participant.conversation_id = $1
       WHERE u.id <> $7
     )
     SELECT user_id, display_name, has_read, mentioned, read_at FROM status
     WHERE ($5 = 'participants' AND participant)
        OR ($5 = 'all_employees' AND $6 = 'contract' AND (has_read OR mentioned))
     ORDER BY display_name, user_id`,
    [conversationId, target.created_at, target.id, messageId, target.access_type, target.type, target.author_id],
  );
  const rows = result.rows.map((row) => ({
    user_id: row.user_id,
    display_name: row.display_name,
    has_read: row.has_read,
    read_at: row.read_at,
    mentioned: row.mentioned,
  }));
  const person = (row: typeof rows[number]) => ({
    user_id: row.user_id,
    display_name: row.display_name,
    ...(row.has_read ? { read_at: row.read_at?.toISOString() ?? null } : {}),
  });
  return {
    readers: rows.filter((row) => row.has_read).map(person),
    unread: target.access_type === 'participants' ? rows.filter((row) => !row.has_read).map(person) : [],
    mentioned_readers: target.type === 'contract' ? rows.filter((row) => row.mentioned && row.has_read).map(person) : [],
    mentioned_unread: target.type === 'contract' ? rows.filter((row) => row.mentioned && !row.has_read).map(person) : [],
  };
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

export function messageSearchTerms(value: unknown): string[] {
  return requiredString(value, 'q', 200).split(/\s+/);
}

export async function searchMessages(
  user: AuthUser,
  conversationId: string,
  queryValue: unknown,
  beforeValue: unknown,
  limit: number,
): Promise<Record<string, unknown>> {
  await getConversation(user, conversationId);
  const terms = messageSearchTerms(queryValue);
  const before = parseCursor(beforeValue);
  const values: unknown[] = [conversationId, terms];
  let cursorCondition = '';
  if (before) {
    values.push(before.createdAt, before.id);
    cursorCondition = `AND (m.created_at, m.id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`;
  }
  values.push(limit + 1);
  const result = await pool.query(
    `SELECT ${MESSAGE_COLUMNS} ${MESSAGE_FROM}
     WHERE m.conversation_id = $1 AND m.deleted_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM unnest($2::text[]) AS terms(term)
         WHERE strpos(lower(m.body), lower(terms.term)) = 0
       )
       ${cursorCondition}
     ORDER BY m.created_at DESC, m.id DESC
     LIMIT $${values.length}`,
    values,
  );
  const rows = result.rows.slice(0, limit);
  const messages = rows.map(serializeMessage);
  return {
    messages,
    has_more: result.rows.length > limit,
    next_before: messages.length ? messageCursor(messages[messages.length - 1]) : null,
  };
}

export async function getHistory(
  user: AuthUser,
  conversationId: string,
  beforeValue: unknown,
  afterValue: unknown,
  limit: number,
  aroundValue?: unknown,
): Promise<Record<string, unknown>> {
  await getConversation(user, conversationId);
  const before = parseCursor(beforeValue);
  const after = parseCursor(afterValue);
  const around = aroundValue === undefined || aroundValue === '' ? null : uuid(aroundValue, 'around');
  if (before && after) throw errors.validation('Используйте только один курсор');
  if (around && (before || after)) throw errors.validation('around нельзя сочетать с другими курсорами');
  if (around) {
    if (limit < 3) throw errors.validation('Для around минимальный limit равен 3');
    const target = await getMessageById(pool, around, user);
    if (target.conversation_id !== conversationId) throw errors.notFound('MESSAGE_NOT_FOUND', 'Сообщение не найдено');
    const preciseTimestamp = await pool.query<{ created_at: string }>(
      `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
       FROM messages WHERE id = $1`,
      [around],
    );
    if (!preciseTimestamp.rows[0]) throw errors.notFound('MESSAGE_NOT_FOUND', 'Сообщение не найдено');
    const cursor = messageCursor({ ...target, created_at: preciseTimestamp.rows[0].created_at });
    const olderLimit = Math.floor((limit - 1) / 2);
    const newerLimit = limit - 1 - olderLimit;
    const [older, newer] = await Promise.all([
      getHistory(user, conversationId, cursor, undefined, olderLimit),
      getHistory(user, conversationId, undefined, cursor, newerLimit),
    ]);
    const olderMessages = older.messages as Record<string, unknown>[];
    const newerMessages = newer.messages as Record<string, unknown>[];
    const messages = [...olderMessages, target, ...newerMessages];
    return {
      messages,
      has_more: older.has_more,
      next_before: older.next_before,
      after_cursor: messageCursor(messages[messages.length - 1]),
      has_newer: newer.has_more,
    };
  }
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
    `SELECT ${MESSAGE_COLUMNS} ${MESSAGE_FROM}
     WHERE m.conversation_id = $1 ${condition}
     ORDER BY m.created_at ${after ? 'ASC' : 'DESC'}, m.id ${after ? 'ASC' : 'DESC'}
     LIMIT $${values.length}`,
    values,
  );
  const rows = result.rows.slice(0, limit);
  const messages = await attachReadReceipts((after ? rows : rows.reverse()).map(serializeMessage), user);
  return {
    messages,
    has_more: result.rows.length > limit,
    next_before: !after && messages.length ? messageCursor(messages[0]) : null,
    after_cursor: messages.length ? messageCursor(messages[messages.length - 1]) : null,
    has_newer: Boolean(after && result.rows.length > limit),
  };
}

interface MessageInput {
  body: unknown;
  clientMessageId: unknown;
  entity?: { externalId: unknown };
  replyToMessageId?: unknown;
  mentionUserIds?: unknown;
}

export function messageMentionIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_MENTIONS) {
    throw errors.validation(`Укажите не более ${MAX_MENTIONS} упоминаний`);
  }
  return Array.from(new Set(value.map((id) => uuid(id, 'mention_user_id'))));
}

interface ExistingMention {
  user_id: string;
  display_name: string;
}

async function replaceMentions(
  db: DbClient,
  authorId: string,
  messageId: string,
  body: string,
  ids: string[],
  conversation: { id: string; type: string; access_type: string },
  existing: ExistingMention[] = [],
): Promise<void> {
  await db.query('DELETE FROM message_mentions WHERE message_id = $1', [messageId]);
  if (!ids.length) return;
  const previous = new Map(existing.map((mention) => [mention.user_id, mention.display_name]));
  const users = await db.query<{ id: string; display_name: string; is_active: boolean; participant: boolean }>(
    `SELECT id, display_name, is_active,
       EXISTS(SELECT 1 FROM conversation_participants cp
              WHERE cp.conversation_id = $2 AND cp.user_id = users.id) AS participant
     FROM users WHERE id = ANY($1::uuid[])`,
    [ids, conversation.id],
  );
  const byId = new Map(users.rows.map((row) => [row.id, row]));
  const participantsOnly = conversation.access_type === 'participants';
  for (const id of ids) {
    if (id === authorId && !previous.has(id)) throw errors.validation('Нельзя упомянуть себя');
    const mentionedUser = byId.get(id);
    if (!mentionedUser || (!mentionedUser.is_active && !previous.has(id))) {
      throw errors.validation('Упомянуть можно только активного сотрудника');
    }
    if (participantsOnly && !mentionedUser.participant && !previous.has(id)) {
      throw errors.validation('В этом чате можно упоминать только его участников');
    }
    const displayName = previous.get(id) ?? mentionedUser.display_name;
    if (!body.includes(`@${displayName}`)) continue;
    await db.query(
      'INSERT INTO message_mentions (message_id, user_id, display_name) VALUES ($1, $2, $3)',
      [messageId, id, displayName],
    );
  }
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
  const replyToId = input.replyToMessageId === undefined || input.replyToMessageId === null || input.replyToMessageId === ''
    ? null : uuid(input.replyToMessageId, 'reply_to_message_id');
  const mentionIds = messageMentionIds(input.mentionUserIds);
  const existing = await pool.query<{ id: string; conversation_id: string }>(
    'SELECT id, conversation_id FROM messages WHERE author_id = $1 AND client_message_id = $2',
    [user.id, clientMessageId],
  );
  if (existing.rows[0]) {
    if (existing.rows[0].conversation_id !== conversationId) throw errors.conflict('client_message_id уже использован');
    await getConversation(user, conversationId);
    return getMessageById(pool, existing.rows[0].id, user);
  }

  const contract = input.entity ? await getContract(String(input.entity.externalId ?? '')) : null;
  const created = await withTransaction(async (client: PoolClient) => {
    const conversationResult = await client.query(
      'SELECT * FROM conversations WHERE id = $1 FOR UPDATE',
      [conversationId],
    );
    const conversation = conversationResult.rows[0];
    if (!conversation) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
    const participant = conversation.access_type === 'participants'
      ? await isParticipant(client, conversationId, user.id) : false;
    const access = {
      accessType: conversation.access_type as 'all_employees' | 'participants',
      archivedAt: conversation.archived_at ? iso(conversation.archived_at) : null,
    };
    if (!canViewConversation(user, access, participant)) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
    if (access.archivedAt) throw new Error('ARCHIVED');
    if (!canSendMessage(user, access, participant)) throw errors.access();
    if (contract && conversation.type !== 'general') throw errors.validation('Карточку договора можно отправить только в общий чат');
    if (replyToId) {
      const target = await client.query(
        'SELECT id FROM messages WHERE id = $1 AND conversation_id = $2',
        [replyToId, conversationId],
      );
      if (!target.rows[0]) throw errors.validation('Исходное сообщение не найдено в этом чате');
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO messages (conversation_id, author_id, body, client_message_id, reply_to_message_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [conversationId, user.id, body, clientMessageId, replyToId],
    );
    const id = inserted.rows[0].id;
    await replaceMentions(client, user.id, id, body, mentionIds, conversation);
    if (contract) {
      await client.query(
        `INSERT INTO message_entity_links
           (message_id, source, entity_type, external_entity_id, display_number, display_title)
         VALUES ($1, 'bplus', 'contract', $2, $3, $4)`,
        [id, contract.id, contract.number, contract.clientName],
      );
    }
    await saveReadMarker(client, user.id, conversationId, id);
    await queuePush(client, conversationId, user.id, id);
    await client.query('UPDATE conversations SET last_activity_at = now() WHERE id = $1', [conversationId]);
    let prunedMessageIds: string[] = [];
    if (conversation.type === 'general') {
      const pruned = await client.query<{ id: string }>(
        `WITH expired AS (
           SELECT id FROM messages
           WHERE conversation_id = $1
           ORDER BY created_at DESC, id DESC
           OFFSET $2
           FOR UPDATE
         )
         DELETE FROM messages WHERE id IN (SELECT id FROM expired)
         RETURNING id`,
        [conversationId, GENERAL_MESSAGE_LIMIT],
      );
      prunedMessageIds = pruned.rows.map((row) => row.id);
    }
    return { id, prunedMessageIds };
  }).catch(async (error) => {
    if (error instanceof Error && error.message === 'ARCHIVED') throw errors.conflict('Чат переведён в архив. Отправка недоступна');
    if ((error as { code?: string }).code === '23505') {
      const duplicate = await pool.query<{ id: string }>(
        'SELECT id FROM messages WHERE author_id = $1 AND client_message_id = $2',
        [user.id, clientMessageId],
      );
      if (duplicate.rows[0]) return { id: duplicate.rows[0].id, prunedMessageIds: [] };
    }
    throw error;
  });
  const message = await getMessageById(pool, created.id, user);
  const publicMessage = { ...message };
  delete publicMessage.read_receipts;
  await broadcastConversation('message.created', conversationId, (userId) => ({
    message: userId === user.id ? message : publicMessage,
  }));
  await broadcastReadMarker(user.id, conversationId, created.id);
  if (created.prunedMessageIds.length) {
    const snapshots = new Map<string, Promise<Record<string, unknown>>>();
    await broadcastConversation('messages.pruned', conversationId, (userId) => {
      let snapshot = snapshots.get(userId);
      if (!snapshot) {
        snapshot = getConversationSnapshot(userId, conversationId);
        snapshots.set(userId, snapshot);
      }
      return snapshot.then((conversation) => ({ message_ids: created.prunedMessageIds, conversation }));
    });
  }
  return message;
}

export async function setReaction(user: AuthUser, conversationId: string, messageId: string, emoji: unknown) {
  if (emoji !== null && (typeof emoji !== 'string' || !/^\p{Extended_Pictographic}\uFE0F?$/u.test(emoji))) {
    throw errors.validation('Выберите один эмодзи');
  }
  const result = await withTransaction(async client => {
    const { rows: [chat] } = await client.query('SELECT * FROM conversations WHERE id = $1 FOR SHARE', [conversationId]);
    if (!chat) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
    await authorizeConversation(client, user, chat);
    const member = chat.access_type === 'participants' && await isParticipant(client, conversationId, user.id);
    if (!canSendMessage(user, { accessType: chat.access_type, archivedAt: chat.archived_at }, member)) throw errors.access();
    const changed = await client.query(
      'UPDATE messages SET reaction_version = reaction_version + 1 WHERE id = $1 AND conversation_id = $2 AND deleted_at IS NULL',
      [messageId, conversationId],
    );
    if (!changed.rowCount) throw errors.notFound('MESSAGE_NOT_FOUND', 'Сообщение не найдено');
    if (emoji === null) {
      await client.query('DELETE FROM message_reactions WHERE message_id = $1 AND user_id = $2', [messageId, user.id]);
    } else {
      await client.query(
        `INSERT INTO message_reactions (message_id, user_id, emoji) VALUES ($1, $2, $3)
         ON CONFLICT (message_id, user_id) DO UPDATE SET emoji = EXCLUDED.emoji`, [messageId, user.id, emoji]);
    }
    const { reactions, reaction_version } = await getMessageById(client, messageId);
    return { message_id: messageId, reactions, reaction_version };
  });
  await broadcastConversation('message.reactions', conversationId, result);
  return result;
}

async function mutateMessage(
  user: AuthUser,
  conversationId: string,
  messageId: string,
  inputBody: unknown,
  inputMentionIds: unknown,
  remove: boolean,
): Promise<Record<string, unknown>> {
  let body = '';
  if (!remove) {
    if (typeof inputBody !== 'string') throw errors.validation('Некорректный текст сообщения');
    body = inputBody.replace(/\r\n?/g, '\n').trim();
    if (body.length > 4000) throw errors.validation('Сообщение не должно превышать 4000 символов');
  }
  await withTransaction(async (client: PoolClient) => {
    const conversationResult = await client.query(
      'SELECT * FROM conversations WHERE id = $1 FOR UPDATE',
      [conversationId],
    );
    const conversation = conversationResult.rows[0];
    if (!conversation) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
    const participant = conversation.access_type === 'participants'
      ? await isParticipant(client, conversationId, user.id) : false;
    const access = {
      accessType: conversation.access_type as 'all_employees' | 'participants',
      archivedAt: conversation.archived_at ? iso(conversation.archived_at) : null,
    };
    if (!canViewConversation(user, access, participant)) {
      throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
    }
    if (access.archivedAt) throw new Error('ARCHIVED');
    if (!canSendMessage(user, access, participant)) throw errors.access();

    const messageResult = await client.query(
      'SELECT * FROM messages WHERE id = $1 AND conversation_id = $2 FOR UPDATE',
      [messageId, conversationId],
    );
    const message = messageResult.rows[0];
    if (!message || message.deleted_at) throw errors.notFound('MESSAGE_NOT_FOUND', 'Сообщение не найдено');
    if (message.author_id !== user.id) throw errors.access();

    if (remove) {
      await client.query('DELETE FROM message_reactions WHERE message_id = $1', [messageId]);
      await client.query('UPDATE messages SET body = $1, deleted_at = now() WHERE id = $2', ['', messageId]);
      await client.query('DELETE FROM message_entity_links WHERE message_id = $1', [messageId]);
      await client.query('DELETE FROM message_mentions WHERE message_id = $1', [messageId]);
      return;
    }
    const entity = await client.query('SELECT 1 FROM message_entity_links WHERE message_id = $1', [messageId]);
    if (!entity.rows[0] && !body) throw errors.validation('Сообщение должно содержать от 1 до 4000 символов');
    const existingMentions = await client.query<ExistingMention>(
      'SELECT user_id, display_name FROM message_mentions WHERE message_id = $1',
      [messageId],
    );
    const mentionIds = inputMentionIds === undefined
      ? existingMentions.rows.map((mention) => mention.user_id) : messageMentionIds(inputMentionIds);
    await replaceMentions(client, user.id, messageId, body, mentionIds, conversation, existingMentions.rows);
    await client.query('UPDATE messages SET body = $1, edited_at = now() WHERE id = $2', [body, messageId]);
  }).catch((error) => {
    if (error instanceof Error && error.message === 'ARCHIVED') {
      throw errors.conflict('Чат переведён в архив. Изменение сообщений недоступно');
    }
    throw error;
  });
  const message = await getMessageById(pool, messageId, user);
  const publicMessage = { ...message };
  delete publicMessage.read_receipts;
  const conversation = serializeConversation(await getConversation(user, conversationId));
  const snapshots = new Map<string, Promise<Record<string, unknown>>>([[user.id, Promise.resolve(conversation)]]);
  await broadcastConversation(remove ? 'message.deleted' : 'message.updated', conversationId, (userId) => {
    let snapshot = snapshots.get(userId);
    if (!snapshot) {
      snapshot = getConversationSnapshot(userId, conversationId);
      snapshots.set(userId, snapshot);
    }
    return snapshot.then((recipientConversation) => ({
      message: userId === user.id ? message : publicMessage,
      conversation: recipientConversation,
    }));
  });
  return { message, conversation };
}

export function editMessage(user: AuthUser, conversationId: string, messageId: string, body: unknown, mentionUserIds?: unknown) {
  return mutateMessage(user, conversationId, messageId, body, mentionUserIds, false);
}

export function deleteMessage(user: AuthUser, conversationId: string, messageId: string) {
  return mutateMessage(user, conversationId, messageId, undefined, undefined, true);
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
         VALUES ('contract', 'participants', $1, $2) RETURNING id`,
        [`Договор ${contract.number || externalId}`, user.id],
      );
      const id = inserted.rows[0].id;
      await client.query(
        `INSERT INTO conversation_participants (conversation_id, user_id, member_role)
         VALUES ($1, $2, 'owner')`,
        [id, user.id],
      );
      await client.query(
        `INSERT INTO contract_chats
           (conversation_id, source, external_contract_id, contract_number, client_name_snapshot)
         VALUES ($1, 'bplus', $2, $3, $4)`,
        [id, externalId, contract.number, contract.clientName],
      );
      return id;
    });
    const conversation = serializeConversation(await getConversation(user, conversationId));
    const snapshots = new Map<string, Promise<Record<string, unknown>>>();
    await broadcastConversation('conversation.created', conversationId, (userId) => {
      let snapshot = snapshots.get(userId);
      if (!snapshot) {
        snapshot = getConversationSnapshot(userId, conversationId);
        snapshots.set(userId, snapshot);
      }
      return snapshot.then((current) => ({ conversation: current }));
    });
    return conversation;
  } catch (error) {
    if ((error as { code?: string }).code !== '23505') throw error;
    const duplicate = await pool.query('SELECT conversation_id FROM contract_chats WHERE source = $1 AND external_contract_id = $2', ['bplus', externalId]);
    if (!duplicate.rows[0]) throw error;
    return serializeConversation(await getConversation(user, duplicate.rows[0].conversation_id));
  }
}

export async function createClosedChat(
  user: AuthUser,
  input: { participantIds: unknown; title: unknown },
): Promise<{ conversation: Record<string, unknown>; created: boolean }> {
  if (!Array.isArray(input.participantIds) || !input.participantIds.length) throw errors.validation('Выберите сотрудников');
  const ids = [...new Set(input.participantIds.map(id => uuid(id, 'participant_ids').toLowerCase()))];
  if (ids.includes(user.id)) throw errors.validation('Вы уже входите в состав чата');
  const title = optionalString(input.title, 255);

  const { conversationId, created } = await withTransaction(async (client) => {
    const invitees = await client.query<{ is_active: boolean }>(
      'SELECT is_active FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [ids]);
    if (invitees.rows.length !== ids.length) throw errors.notFound('USER_NOT_FOUND', 'Пользователь не найден');
    if (invitees.rows.some(row => !row.is_active)) throw errors.validation('Пригласить можно только активных сотрудников');
    if (!title && ids.length === 1) {
      const pair = [user.id, ids[0]].sort();
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [pair.join(':')]);
      const candidates = await client.query<{ id: string }>(
        `SELECT c.id FROM conversations c
         JOIN conversation_participants a ON a.conversation_id = c.id AND a.user_id = $1
         JOIN conversation_participants b ON b.conversation_id = c.id AND b.user_id = $2
         WHERE c.type = 'closed' AND c.automatic_title AND NOT c.membership_reduced AND c.archived_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM conversation_participants x
                           WHERE x.conversation_id = c.id AND x.user_id NOT IN ($1, $2))
         ORDER BY c.last_activity_at DESC, c.id FOR UPDATE OF c`, pair);
      // An invitation may have committed while the SELECT waited for the chat lock.
      for (const candidate of candidates.rows) {
        const members = await client.query('SELECT user_id FROM conversation_participants WHERE conversation_id = $1', [candidate.id]);
        if (members.rowCount === 2 && members.rows.every(row => pair.includes(row.user_id))) {
          return { conversationId: candidate.id, created: false };
        }
      }
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO conversations (type, access_type, title, created_by, automatic_title)
       VALUES ('closed', 'participants', $1, $2, $3) RETURNING id`,
      [title || 'Закрытый чат', user.id, !title],
    );
    const id = inserted.rows[0].id;
    await client.query(
      `INSERT INTO conversation_participants (conversation_id, user_id, member_role)
       SELECT $1, member_id, CASE WHEN member_id = $2 THEN 'owner' ELSE 'member' END
       FROM unnest($3::uuid[]) AS members(member_id)`,
      [id, user.id, [user.id, ...ids]],
    );
    await queuePush(client, id, user.id, null, ids);
    return { conversationId: id, created: true };
  });
  const conversation = serializeConversation(await getConversation(user, conversationId));
  if (!created) return { conversation, created };
  const snapshots = new Map<string, Promise<Record<string, unknown>>>();
  await broadcastConversation('conversation.created', conversationId, (userId) => {
    let snapshot = snapshots.get(userId);
    if (!snapshot) {
      snapshot = getConversationSnapshot(userId, conversationId);
      snapshots.set(userId, snapshot);
    }
    return snapshot.then((current) => ({ conversation: current }));
  });
  return { conversation, created };
}

export async function renameClosedChat(user: AuthUser, id: string, input: unknown) {
  const title = requiredString(input, 'title', 255);
  const updated = await pool.query(
    `UPDATE conversations SET title = $1, automatic_title = false
     WHERE id = $2 AND type = 'closed' AND archived_at IS NULL
       AND EXISTS (SELECT 1 FROM conversation_participants WHERE conversation_id = $2 AND user_id = $3 AND member_role = 'owner')`,
    [title, id, user.id]);
  if (!updated.rowCount) throw errors.access();
  await broadcastConversation('conversation.renamed', id, { title });
  return serializeConversation(await getConversation(user, id));
}

export async function listParticipants(user: AuthUser, conversationId: string): Promise<Record<string, unknown>[]> {
  await getConversation(user, conversationId);
  return participantRows(conversationId);
}

async function participantRows(conversationId: string) {
  const result = await pool.query(
    `SELECT cp.user_id, cp.member_role, cp.created_at, u.display_name, u.login, u.role, u.is_active
     FROM conversation_participants cp JOIN users u ON u.id = cp.user_id
     WHERE cp.conversation_id = $1
     ORDER BY cp.created_at, u.display_name, cp.user_id`,
    [conversationId],
  );
  return result.rows.map((row) => ({
    user_id: row.user_id,
    display_name: row.display_name,
    login: row.login,
    role: row.role,
    is_active: row.is_active,
    member_role: row.member_role,
    created_at: iso(row.created_at),
  }));
}

export async function removeParticipant(user: AuthUser, id: string, targetId: string, successor: unknown) {
  const self = user.id === targetId;
  const removedAdmin = await withTransaction(async client => {
    const { rows: [chat] } = await client.query('SELECT * FROM conversations WHERE id = $1 FOR UPDATE', [id]);
    if (!chat) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
    if (chat.access_type !== 'participants' || !['closed', 'contract'].includes(chat.type)) throw errors.access();
    const { rows } = await client.query<{ user_id: string; member_role: string; is_active: boolean; role: string }>(
      `SELECT cp.user_id, cp.member_role, u.is_active, u.role FROM conversation_participants cp
       JOIN users u ON u.id = cp.user_id WHERE cp.conversation_id = $1 ORDER BY u.id FOR SHARE OF u`, [id]);
    const actor = rows.find(row => row.user_id === user.id);
    if (!actor || (!self && actor.member_role !== 'owner')) throw errors.access();
    if (chat.archived_at) throw errors.conflict('Чат в архиве');
    const target = rows.find(row => row.user_id === targetId);
    if (!target) throw errors.conflict('Сотрудник уже не состоит в чате');
    const remaining = rows.filter(row => row.user_id !== targetId && row.is_active);
    if (target.member_role === 'owner' && remaining.length) {
      if (!self) throw errors.access();
      const next = uuid(successor, 'successor_id').toLowerCase();
      if (!remaining.some(row => row.user_id === next)) throw errors.validation('Выберите нового владельца из активных участников');
      await client.query("UPDATE conversation_participants SET member_role = 'owner' WHERE conversation_id = $1 AND user_id = $2", [id, next]);
    }
    await client.query('DELETE FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2', [id, targetId]);
    await client.query(`UPDATE conversations SET membership_reduced = true,
      archived_at = CASE WHEN $2 THEN now() ELSE archived_at END WHERE id = $1`, [id, !remaining.length]);
    return target.role === 'admin';
  });
  if (!removedAdmin) broadcastUser('conversation.left', targetId, { conversation_id: id });
  const participants = await participantRows(id);
  await broadcastConversation('participants.updated', id, async viewer => ({
    participants, conversation: await getConversationSnapshot(viewer, id),
  }));
  return self ? { left: true } : { participants, conversation: await getConversationSnapshot(user.id, id) };
}

export async function addParticipant(
  user: AuthUser,
  conversationId: string,
  inputUserIds: unknown,
): Promise<{ participants: Record<string, unknown>[] }> {
  if (!Array.isArray(inputUserIds) || !inputUserIds.length) throw errors.validation('Выберите сотрудников');
  const ids = [...new Set(inputUserIds.map((id) => uuid(id, 'user_ids').toLowerCase()))];
  await withTransaction(async (client) => {
    const conversationResult = await client.query(
      'SELECT * FROM conversations WHERE id = $1 FOR UPDATE',
      [conversationId],
    );
    const conversation = conversationResult.rows[0];
    if (!conversation) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
    const participant = conversation.access_type === 'participants'
      ? await isParticipant(client, conversationId, user.id) : false;
    const access = {
      accessType: conversation.access_type as 'all_employees' | 'participants',
      archivedAt: conversation.archived_at ? iso(conversation.archived_at) : null,
    };
    if (!canViewConversation(user, access, participant)) {
      throw errors.notFound('CONVERSATION_NOT_FOUND', 'Чат не найден');
    }
    if (conversation.access_type !== 'participants' || !participant) throw errors.access();
    if (conversation.archived_at) throw errors.conflict('Чат переведён в архив. Приглашение недоступно');
    const target = await client.query<{ is_active: boolean }>(
      'SELECT is_active FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE',
      [ids],
    );
    if (target.rows.length !== ids.length) throw errors.notFound('USER_NOT_FOUND', 'Пользователь не найден');
    if (target.rows.some(row => !row.is_active)) throw errors.validation('Пригласить можно только активных сотрудников');
    try {
      await client.query(
        `INSERT INTO conversation_participants (conversation_id, user_id, member_role)
         SELECT $1, unnest($2::uuid[]), 'member'`,
        [conversationId, ids],
      );
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw errors.conflict('Сотрудник уже участник чата');
      throw error;
    }
    await queuePush(client, conversationId, user.id, null, ids);
  });
  const participants = await listParticipants(user, conversationId);
  await Promise.all(ids.map(async id => {
    broadcastUser('conversation.created', id, { conversation: await getConversationSnapshot(id, conversationId) });
  }));
  await broadcastConversation('participants.updated', conversationId, async id => ({
    participants, conversation: await getConversationSnapshot(id, conversationId),
  }));
  return { participants };
}

// Очистка общего чата администратором: удаляет все сообщения (карточки договоров удаляются
// каскадом вместе с сообщениями), маркеры прочтения сбрасываются через FK ON DELETE SET NULL.
// Событие messages.pruned переиспользуется: клиент уже умеет убирать такие сообщения из истории.
export async function clearGeneralChat(): Promise<{ conversationId: string; messageCount: number }> {
  const result = await withTransaction(async (client) => {
    const generalResult = await client.query<{ id: string }>(
      "SELECT id FROM conversations WHERE type = 'general' FOR UPDATE",
    );
    const general = generalResult.rows[0];
    if (!general) throw errors.notFound('CONVERSATION_NOT_FOUND', 'Общий чат не найден');
    const deleted = await client.query<{ id: string }>(
      'DELETE FROM messages WHERE conversation_id = $1 RETURNING id',
      [general.id],
    );
    await client.query('UPDATE conversations SET last_activity_at = now() WHERE id = $1', [general.id]);
    return { conversationId: general.id, messageIds: deleted.rows.map((row) => row.id) };
  });
  const snapshots = new Map<string, Promise<Record<string, unknown>>>();
  await broadcastConversation('messages.pruned', result.conversationId, (userId) => {
    let snapshot = snapshots.get(userId);
    if (!snapshot) {
      snapshot = getConversationSnapshot(userId, result.conversationId);
      snapshots.set(userId, snapshot);
    }
    return snapshot.then((conversation) => ({ message_ids: result.messageIds, conversation }));
  });
  return { conversationId: result.conversationId, messageCount: result.messageIds.length };
}
