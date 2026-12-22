-- Sales report jobs table for step-14 Tasks extension.
-- Each row tracks one generate_sales_report run (taskId = Workflow instance ID).

CREATE TABLE IF NOT EXISTS sales_reports (
  id           TEXT        PRIMARY KEY,          -- taskId / Workflow instance ID
  org_id       TEXT        NOT NULL,             -- tenant isolation
  user_id      TEXT        NOT NULL,
  status       TEXT        NOT NULL DEFAULT 'queued', -- queued | processing | complete | failed | cancelled
  date_from    DATE        NOT NULL,
  date_to      DATE        NOT NULL,
  result       JSONB,                            -- final aggregated report
  error        TEXT,
  workflow_id  TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sales_reports_by_org ON sales_reports (org_id, created_at DESC);

-- RLS
ALTER TABLE sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_reports FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON sales_reports;
CREATE POLICY tenant_isolation ON sales_reports
  USING     (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE sales_reports TO stockroom_connector;
