-- Tracks each company's isolation tier so the tenant router can pick the
-- right database connection. This is a system config table, not tenant data:
-- a single row per company, readable by the connector for any org_id value.

CREATE TABLE IF NOT EXISTS tenants (
  org_id             TEXT PRIMARY KEY,
  tier               TEXT NOT NULL DEFAULT 'shared'
                       CHECK (tier IN ('shared', 'enterprise')),
  -- Cloudflare Hyperdrive binding name for enterprise tenants (e.g. HYPERDRIVE_ACME).
  -- NULL means use the default shared HYPERDRIVE binding.
  hyperdrive_binding TEXT
);

-- The connector role needs to read this table for every incoming request
-- (to resolve tier before the tool handler runs). No DML allowed.
GRANT SELECT ON TABLE public.tenants TO stockroom_connector;
