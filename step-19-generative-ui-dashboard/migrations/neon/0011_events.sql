-- Event outbox: every business event is written here in the same transaction
-- as the change that caused it (transactional outbox pattern). A queue consumer
-- reads undelivered rows and delivers them; list_recent_events reads all rows
-- for clients that do not support the Events extension.
CREATE TABLE IF NOT EXISTS event_outbox (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      TEXT        NOT NULL,
  user_id     TEXT        NOT NULL,
  event_type  TEXT        NOT NULL,
  payload     JSONB       NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_event_outbox_org_created
  ON event_outbox (org_id, created_at DESC);

-- Row-level security: each company sees only its own events.
ALTER TABLE event_outbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY event_outbox_tenant ON event_outbox
  USING  (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Sales threshold state: tracks the last threshold level sent per company per month,
-- so the same threshold is not emitted twice in one month.
CREATE TABLE IF NOT EXISTS sales_threshold_state (
  org_id      TEXT        NOT NULL,
  month       TEXT        NOT NULL, -- YYYY-MM
  last_level  NUMERIC(12,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, month)
);

ALTER TABLE sales_threshold_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY sales_threshold_state_tenant ON sales_threshold_state
  USING  (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Grant the connector role DML access and enforce RLS so it can never
-- bypass policies (FORCE makes this apply even to the table owner).
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  event_outbox,
  sales_threshold_state
  TO stockroom_connector;

ALTER TABLE event_outbox             FORCE ROW LEVEL SECURITY;
ALTER TABLE sales_threshold_state    FORCE ROW LEVEL SECURITY;
