ALTER TABLE conversations ADD COLUMN automatic_title boolean NOT NULL DEFAULT false;

-- Legacy clients stored the generated title with the first invitee's display name.
UPDATE conversations c SET automatic_title = true
WHERE c.type = 'closed' AND EXISTS (
  SELECT 1 FROM conversation_participants cp JOIN users u ON u.id = cp.user_id
  WHERE cp.conversation_id = c.id AND cp.user_id <> c.created_by
    AND cp.created_at = (SELECT min(first_member.created_at) FROM conversation_participants first_member
                         WHERE first_member.conversation_id = c.id AND first_member.user_id <> c.created_by)
    AND c.title = ('Чат с ' || u.display_name)
);
