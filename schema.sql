-- =========================================================
-- Plumber WhatsApp Assistant — DB schema
-- =========================================================

CREATE TABLE IF NOT EXISTS customers (
  id          SERIAL PRIMARY KEY,
  phone       VARCHAR(32) UNIQUE NOT NULL,
  name        VARCHAR(120),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);

-- One active conversation per customer; older ones close out via state='closed'.
CREATE TABLE IF NOT EXISTS conversations (
  id            SERIAL PRIMARY KEY,
  customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  state         VARCHAR(48) NOT NULL DEFAULT 'idle',
  context_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conversations_customer ON conversations(customer_id);
CREATE INDEX IF NOT EXISTS idx_conversations_state ON conversations(state);

-- Only one open (non-closed) conversation per customer. Prevents the race where
-- two concurrent webhooks each insert a fresh conversation row.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_open_conversation_per_customer
  ON conversations (customer_id) WHERE state <> 'closed';

-- Idempotency log for inbound webhook messages. Meta retries on any non-2xx
-- response or timeout; deduping on message_id ensures we process each exactly
-- once. Old rows can be pruned by a cron job (>48h old).
CREATE TABLE IF NOT EXISTS processed_messages (
  message_id  VARCHAR(128) PRIMARY KEY,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_processed_messages_created ON processed_messages(created_at);

CREATE TABLE IF NOT EXISTS jobs (
  id              SERIAL PRIMARY KEY,
  customer_id     INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  type            VARCHAR(80),
  address         TEXT,
  urgency         VARCHAR(32),       -- 'emergency' | 'asap' | 'flexible'
  scheduled_time  TIMESTAMPTZ,
  status          VARCHAR(32) NOT NULL DEFAULT 'pending', -- pending|confirmed|done|cancelled
  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_jobs_customer ON jobs(customer_id);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);

CREATE TABLE IF NOT EXISTS availability (
  id          SERIAL PRIMARY KEY,
  date        DATE NOT NULL,
  time_slot   TIME NOT NULL,
  is_booked   BOOLEAN NOT NULL DEFAULT FALSE,
  job_id      INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
  UNIQUE (date, time_slot)
);

CREATE INDEX IF NOT EXISTS idx_avail_open ON availability(date, time_slot) WHERE is_booked = FALSE;

CREATE TABLE IF NOT EXISTS pricing_rules (
  id         SERIAL PRIMARY KEY,
  job_type   VARCHAR(80) UNIQUE NOT NULL,
  min_price  NUMERIC(10,2) NOT NULL,
  max_price  NUMERIC(10,2) NOT NULL,
  notes      TEXT
);

-- Seed common plumbing jobs with conservative ranges (USD).
INSERT INTO pricing_rules (job_type, min_price, max_price, notes) VALUES
  ('leak',           80,  150, 'Standard household leak'),
  ('clogged_drain',  90,  200, 'Sink, shower or tub drain'),
  ('toilet',        100,  250, 'Repair or replace components'),
  ('water_heater',  150,  600, 'Repair; replacement quoted on-site'),
  ('burst_pipe',    200,  600, 'Emergency response'),
  ('faucet',         80,  180, 'Replace or repair faucet'),
  ('garbage_disposal', 120, 280, 'Repair or replace unit'),
  ('sewer_line',    250, 1500, 'Inspection & cleanout, repair extra'),
  ('general',        80,  200, 'Catch-all visit')
ON CONFLICT (job_type) DO NOTHING;
