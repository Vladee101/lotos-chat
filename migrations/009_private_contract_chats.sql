UPDATE conversations
SET access_type = 'participants'
WHERE type = 'contract';

INSERT INTO conversation_participants (conversation_id, user_id, member_role)
SELECT id, created_by, 'owner'
FROM conversations
WHERE type = 'contract' AND created_by IS NOT NULL
ON CONFLICT (conversation_id, user_id) DO UPDATE
SET member_role = 'owner';

INSERT INTO conversation_participants (conversation_id, user_id, member_role)
SELECT DISTINCT m.conversation_id, m.author_id, 'member'
FROM messages m
JOIN conversations c ON c.id = m.conversation_id
WHERE c.type = 'contract'
ON CONFLICT (conversation_id, user_id) DO NOTHING;
