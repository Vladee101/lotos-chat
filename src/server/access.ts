import type { DbClient } from './db/index.js';
import type { AuthUser, Conversation } from './types.js';

export function canManageUsers(user?: AuthUser): boolean {
  return Boolean(user?.isActive && user.role === 'admin');
}

export function canViewConversation(user: AuthUser, conversation: Pick<Conversation, 'accessType'>, isParticipant = false): boolean {
  if (!user.isActive) return false;
  if (conversation.accessType === 'all_employees' || user.role === 'admin') return true;
  return isParticipant;
}

export function canSendMessage(user: AuthUser, conversation: Pick<Conversation, 'accessType' | 'archivedAt'>, isParticipant = false): boolean {
  if (!canViewConversation(user, conversation, isParticipant)) return false;
  if (conversation.archivedAt) return false;
  // В закрытом чате администратор без участия видит историю, но пишет только после приглашения.
  if (conversation.accessType === 'participants' && !isParticipant) return false;
  return true;
}

export async function isParticipant(db: DbClient, conversationId: string, userId: string): Promise<boolean> {
  const result = await db.query(
    'SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2',
    [conversationId, userId],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function canAccessConversationId(db: DbClient, userId: string, conversationId: string): Promise<boolean> {
  const result = await db.query(
    `SELECT c.access_type, u.role, u.is_active,
            EXISTS(SELECT 1 FROM conversation_participants cp
                   WHERE cp.conversation_id = c.id AND cp.user_id = u.id) AS participant
     FROM conversations c CROSS JOIN users u
     WHERE c.id = $1 AND u.id = $2`,
    [conversationId, userId],
  );
  const row = result.rows[0];
  if (!row || !row.is_active) return false;
  return row.access_type === 'all_employees' || row.role === 'admin' || row.participant;
}
