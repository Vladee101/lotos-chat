CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    login varchar(100) NOT NULL,
    display_name varchar(150) NOT NULL,
    password_hash text NOT NULL,
    role varchar(20) NOT NULL DEFAULT 'employee' CHECK (role IN ('employee', 'admin')),
    is_active boolean NOT NULL DEFAULT true,
    last_login_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX users_login_lower_uq ON users (lower(login));

CREATE TABLE sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash char(64) NOT NULL UNIQUE,
    csrf_token varchar(128) NOT NULL,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);

CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

CREATE TABLE conversations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    type varchar(20) NOT NULL CHECK (type IN ('general', 'contract')),
    access_type varchar(30) NOT NULL DEFAULT 'all_employees' CHECK (access_type IN ('all_employees', 'participants')),
    title varchar(255) NOT NULL,
    created_by uuid REFERENCES users(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    archived_at timestamptz,
    last_activity_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX conversations_general_singleton_uq ON conversations (type) WHERE type = 'general';
CREATE INDEX conversations_activity_idx ON conversations (last_activity_at DESC, id);

CREATE TABLE contract_chats (
    conversation_id uuid PRIMARY KEY REFERENCES conversations(id) ON DELETE RESTRICT,
    source varchar(50) NOT NULL DEFAULT 'bplus',
    external_contract_id varchar(255) NOT NULL,
    contract_number varchar(255) NOT NULL DEFAULT '',
    client_name_snapshot varchar(500) NOT NULL DEFAULT '',
    UNIQUE (source, external_contract_id)
);

CREATE TABLE messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE RESTRICT,
    author_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 4000),
    client_message_id varchar(100) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (author_id, client_message_id)
);

CREATE INDEX messages_conversation_cursor_idx ON messages (conversation_id, created_at DESC, id DESC);

CREATE TABLE message_entity_links (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    message_id uuid NOT NULL REFERENCES messages(id) ON DELETE RESTRICT,
    source varchar(50) NOT NULL DEFAULT 'bplus',
    entity_type varchar(50) NOT NULL DEFAULT 'contract',
    external_entity_id varchar(255) NOT NULL,
    display_number varchar(255) NOT NULL DEFAULT '',
    display_title varchar(500) NOT NULL DEFAULT '',
    UNIQUE (message_id, source, entity_type, external_entity_id)
);

CREATE INDEX message_entity_external_idx ON message_entity_links (source, entity_type, external_entity_id);

CREATE TABLE conversation_participants (
    conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    member_role varchar(30) NOT NULL DEFAULT 'member',
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (conversation_id, user_id)
);

CREATE TABLE admin_audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id uuid REFERENCES users(id) ON DELETE RESTRICT,
    action varchar(100) NOT NULL,
    target_type varchar(50) NOT NULL,
    target_id varchar(255),
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    correlation_id uuid,
    ip_address varchar(100),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX admin_audit_created_idx ON admin_audit_log (created_at DESC, id DESC);

INSERT INTO conversations (type, access_type, title)
VALUES ('general', 'all_employees', 'Общий чат');
