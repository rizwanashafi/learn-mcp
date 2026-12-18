-- Row-level security and least-privilege connector role for step-06.
--
-- Why create the role in SQL and not via the Neon console?
-- Roles created in the Neon console join neon_superuser and get BYPASSRLS,
-- which silently skips every policy. Creating the role in SQL keeps it out of
-- that group (book lesson 19.8).
--
-- After running this migration, set a password for the connector role in the
-- Neon console's SQL editor or via psql:
--   ALTER ROLE stockroom_connector WITH PASSWORD 'your-secret-password';
-- Then use that credential when creating your Cloudflare Hyperdrive config.

-- ── Connector role ────────────────────────────────────────────────────────────
-- Run this migration once per branch. If the role already exists, the CREATE
-- ROLE line will fail with "already exists" — that is safe to ignore on a re-run.
CREATE ROLE stockroom_connector
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT
  LOGIN NOBYPASSRLS;

GRANT USAGE ON SCHEMA public   TO stockroom_connector;
GRANT USAGE ON SCHEMA staging  TO stockroom_connector;

-- DML only — no DDL, no TRUNCATE (RLS doesn't apply to TRUNCATE; book 19.10).
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.notes,
  public.customers, public.categories, public.products,
  public.orders, public.order_items
  TO stockroom_connector;

GRANT SELECT ON TABLE staging.flat_sales TO stockroom_connector;

-- ── Enable and force RLS on every business table ──────────────────────────────
-- FORCE makes the policies apply even to the table's owner, so a migration
-- running as the owner doesn't bypass the guard.

ALTER TABLE public.notes          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items    ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notes          FORCE ROW LEVEL SECURITY;
ALTER TABLE public.customers      FORCE ROW LEVEL SECURITY;
ALTER TABLE public.categories     FORCE ROW LEVEL SECURITY;
ALTER TABLE public.products       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.orders         FORCE ROW LEVEL SECURITY;
ALTER TABLE public.order_items    FORCE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales    FORCE ROW LEVEL SECURITY;

-- ── Tenant isolation policies ─────────────────────────────────────────────────
-- USING controls which rows are visible (SELECT, UPDATE, DELETE).
-- WITH CHECK controls which rows may be written (INSERT, UPDATE).
-- missing_ok=true means: if app.tenant_id is not set, current_setting returns
-- null, so the comparison is never true → no rows are visible → failing closed.
-- The policy is for ALL roles (not just the connector) because FORCE makes the
-- owner subject to it too — without this the owner's data-loading scripts
-- would see nothing (book 19.8).

DROP POLICY IF EXISTS tenant_isolation ON public.notes;
CREATE POLICY tenant_isolation ON public.notes
  USING     (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON public.customers;
CREATE POLICY tenant_isolation ON public.customers
  USING     (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON public.categories;
CREATE POLICY tenant_isolation ON public.categories
  USING     (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON public.products;
CREATE POLICY tenant_isolation ON public.products
  USING     (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON public.orders;
CREATE POLICY tenant_isolation ON public.orders
  USING     (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON public.order_items;
CREATE POLICY tenant_isolation ON public.order_items
  USING     (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON staging.flat_sales;
CREATE POLICY tenant_isolation ON staging.flat_sales
  USING     (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
