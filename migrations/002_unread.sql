CREATE TABLE conversation_reads (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    last_read_message_id uuid NOT NULL REFERENCES messages(id) ON DELETE RESTRICT,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, conversation_id)
);

CREATE INDEX conversation_reads_conversation_idx ON conversation_reads (conversation_id, user_id);

INSERT INTO conversation_reads (user_id, conversation_id, last_read_message_id)
SELECT u.id, c.id, latest.id
FROM users u
CROSS JOIN conversations c
JOIN LATERAL (
    SELECT m.id
    FROM messages m
    WHERE m.conversation_id = c.id
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT 1
) latest ON true;
