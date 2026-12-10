ALTER TABLE conversations
    DROP CONSTRAINT conversations_type_check,
    ADD CONSTRAINT conversations_type_check
        CHECK (type IN ('general', 'contract', 'closed'));

CREATE INDEX conversation_participants_user_idx ON conversation_participants (user_id);