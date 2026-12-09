ALTER TABLE message_entity_links
    DROP CONSTRAINT message_entity_links_message_id_fkey,
    ADD CONSTRAINT message_entity_links_message_id_fkey
        FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE;

ALTER TABLE conversation_reads
    DROP CONSTRAINT conversation_reads_last_read_message_id_fkey,
    ALTER COLUMN last_read_message_id DROP NOT NULL,
    ADD CONSTRAINT conversation_reads_last_read_message_id_fkey
        FOREIGN KEY (last_read_message_id) REFERENCES messages(id) ON DELETE SET NULL;

WITH expired AS (
    SELECT m.id
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE c.type = 'general'
    ORDER BY m.created_at DESC, m.id DESC
    OFFSET 500
)
DELETE FROM messages
WHERE id IN (SELECT id FROM expired);
