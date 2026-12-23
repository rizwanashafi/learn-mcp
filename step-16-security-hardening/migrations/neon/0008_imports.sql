-- Import job tracking table for step-12 (Cloudflare Queues).
-- Each row is one bulk import job started by bulk_import_orders.
-- Individual order rows are written inside the queue consumer,
-- so this table only tracks the job envelope.

CREATE TABLE IF NOT EXISTS import_jobs (
  id          TEXT        PRIMARY KEY,
  org_id      TEXT        NOT NULL,
  status      TEXT        NOT NULL DEFAULT 'queued'
                          CHECK (status IN ('queued', 'processing', 'done', 'failed')),
  total       INT         NOT NULL DEFAULT 0,
  processed   INT         NOT NULL DEFAULT 0,
  failed      INT         NOT NULL DEFAULT 0,
  error       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_jobs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON import_jobs
  USING  (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON TABLE import_jobs TO stockroom_connector;
