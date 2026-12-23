CREATE TABLE push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL
);
CREATE TABLE push_jobs (
  id bigserial PRIMARY KEY,
  device_id uuid NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id uuid REFERENCES messages(id) ON DELETE CASCADE,
  due_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '3 seconds',
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '1 hour',
  attempts int NOT NULL DEFAULT 0,
  UNIQUE (device_id, message_id)
);
CREATE INDEX push_jobs_due ON push_jobs(due_at);
