ALTER TABLE messages
    ADD COLUMN reply_to_message_id uuid;

CREATE INDEX messages_reply_to_idx
    ON messages (reply_to_message_id)
    WHERE reply_to_message_id IS NOT NULL;

CREATE TABLE message_mentions (
    message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    display_name varchar(150) NOT NULL,
    PRIMARY KEY (message_id, user_id)
);

CREATE INDEX message_mentions_user_idx
    ON message_mentions (user_id, message_id);
