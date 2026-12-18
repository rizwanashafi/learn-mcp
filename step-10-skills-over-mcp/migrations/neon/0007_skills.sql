-- Per-company playbook settings, stored as JSONB.
-- Each row holds one company's sales targets, product terms and sign-off steps.
-- RLS on this table uses the same app.tenant_id policy as the other tables.
CREATE TABLE IF NOT EXISTS company_playbooks (
  org_id      TEXT      PRIMARY KEY,
  settings    JSONB     NOT NULL DEFAULT '{}',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE company_playbooks ENABLE ROW LEVEL SECURITY;

CREATE POLICY company_playbooks_tenant ON company_playbooks
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
