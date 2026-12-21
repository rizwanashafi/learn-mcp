
-- Enable the pgvector extension (safe to run more than once).
CREATE EXTENSION IF NOT EXISTS vector;

-- ── Policy documents ──────────────────────────────────────────────────────────
-- One row per document per company. A document is a named policy file such as
-- "discounts" or "returns". Passages reference this table.

CREATE TABLE IF NOT EXISTS policy_documents (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     TEXT        NOT NULL,
  name       TEXT        NOT NULL,         -- e.g. "discounts", "returns"
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, name)
);

ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON policy_documents
  USING  (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.policy_documents TO stockroom_connector;

-- ── Policy passages ───────────────────────────────────────────────────────────
-- One row per rule (passage) inside a document. The embedding column holds the
-- bge-m3 vector (1 024 dimensions) for the passage text. Every search goes
-- through forTenant(), which sets app.tenant_id before the query runs, so RLS
-- keeps passages inside the caller's company automatically.

CREATE TABLE IF NOT EXISTS policy_passages (
  id          UUID    PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      TEXT    NOT NULL,
  document_id UUID    NOT NULL REFERENCES policy_documents(id) ON DELETE CASCADE,
  line        INTEGER NOT NULL,            -- 1-based rule number inside the document
  content     TEXT    NOT NULL,
  embedding   vector(1024),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON policy_passages
  USING  (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.policy_passages TO stockroom_connector;

-- ── Product descriptions ──────────────────────────────────────────────────────
-- A short plain-English description for each product, used by find_products.
-- The embedding is generated once when the description is set.

ALTER TABLE products ADD COLUMN IF NOT EXISTS description           TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- Seed one-line descriptions for the sample products already in the table.
UPDATE products SET description =
  CASE name
    WHEN 'Widget A'          THEN 'A small general-purpose component used in everyday assembly work.'
    WHEN 'Widget B'          THEN 'A heavy-duty variant of Widget A, rated for outdoor and industrial use.'
    WHEN 'Gadget X'          THEN 'A compact electronic sensor module for temperature monitoring.'
    WHEN 'Gadget Y'          THEN 'A wireless data logger that pairs with temperature and humidity sensors.'
    WHEN 'Thingamajig'       THEN 'A multipurpose connector bracket compatible with most standard rail systems.'
    WHEN 'Doohickey'         THEN 'A single-use calibration tool for precision instrument setup.'
    WHEN 'Whatchamacallit'   THEN 'A flexible mounting clip used to secure cables in tight spaces.'
    WHEN 'Thingamabob'       THEN 'A passive filter component that reduces electrical noise in control circuits.'
    WHEN 'Gizmo'             THEN 'A rechargeable handheld scanner for barcode and QR-code reading.'
    WHEN 'Contraption'       THEN 'A portable cold-storage unit suitable for transporting temperature-sensitive goods.'
    ELSE NULL
  END
WHERE description IS NULL;
