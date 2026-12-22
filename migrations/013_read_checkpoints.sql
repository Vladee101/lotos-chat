CREATE TABLE read_checkpoints (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_created_at timestamptz NOT NULL,
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  read_at timestamptz,
  PRIMARY KEY (conversation_id, user_id, message_created_at, message_id)
);

-- Preserve the legacy boundary without inferring timestamps for older messages.
INSERT INTO read_checkpoints (conversation_id, user_id, message_created_at, message_id)
SELECT cr.conversation_id, cr.user_id, m.created_at, m.id
FROM conversation_reads cr JOIN messages m ON m.id = cr.last_read_message_id
JOIN conversations c ON c.id = cr.conversation_id WHERE c.type <> 'general';
