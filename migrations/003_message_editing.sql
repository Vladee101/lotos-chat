ALTER TABLE messages
    ADD COLUMN edited_at timestamptz,
    ADD COLUMN deleted_at timestamptz;

CREATE INDEX messages_conversation_visible_cursor_idx
    ON messages (conversation_id, created_at, id)
    WHERE deleted_at IS NULL;
