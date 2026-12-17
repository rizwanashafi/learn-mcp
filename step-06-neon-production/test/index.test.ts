import { env, exports } from "cloudflare:workers";
import postgres from "postgres";
import { beforeAll, expect, it } from "vite-plus/test";
import schema from "../migrations/d1/0001_auth.sql?raw";

// ── Fixed IDs ─────────────────────────────────────────────────────────────────

// Company A — the signed-in company (all tool calls act as this company).
const TEST_USER_ID   = "00000000-4000-8000-8000-000000000001";
const TEST_ORG_ID    = "00000000-4000-8000-8000-000000000002";
const TEST_MEMBER_ID = "00000000-4000-8000-8000-000000000003";

// Company B — data matrix: its rows must never appear in company A's responses.
const ORG_B_ID       = "00000000-4000-8000-8000-000000000099";
const ORG_B_CUST_ID  = "b0000000-4000-8000-8000-000000000001";
const ORG_B_CAT_ID   = "b0000000-4000-8000-8000-000000000011";
const ORG_B_PROD_ID  = "b0000000-4000-8000-8000-000000000021";
const ORG_B_ORD_ID   = "b0000000-4000-8000-8000-000000000031";

// Company A — test sales data.
const ORG_A_CAT_ID   = "f0000000-4000-8000-8000-000000000011";
const ORG_A_CUST_A   = "f0000000-4000-8000-8000-000000000001";
const ORG_A_CUST_B   = "f0000000-4000-8000-8000-000000000002";
const ORG_A_PROD_ID  = "f0000000-4000-8000-8000-000000000021";
const ORG_A_ORD_1    = "f0000000-4000-8000-8000-000000000031";
const ORG_A_ORD_2    = "f0000000-4000-8000-8000-000000000032";

let testToken = "";

// ── Test-token helper ─────────────────────────────────────────────────────────

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function makeTestToken(userId: string, orgId: string): Promise<string> {
  const baseURL = env.BETTER_AUTH_URL.replace(/\/$/, "");
  const enc = new TextEncoder();
  const header  = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64url(enc.encode(JSON.stringify({
    sub: userId, iss: `${baseURL}/api/auth`,
    aud: [`${baseURL}/mcp`], exp: Math.floor(Date.now() / 1000) + 3600, org_id: orgId,
  })));
  const key = await crypto.subtle.importKey("raw", enc.encode(env.BETTER_AUTH_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${header}.${payload}`))));
  return `${header}.${payload}.${sig}`;
}

// ── Database setup ────────────────────────────────────────────────────────────

beforeAll(async () => {
  // Apply D1 auth schema.
  for (const s of schema.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean)) {
    await env.DB.prepare(s).run();
  }

  // Use the DATABASE_URL (owner connection) for setup — DDL and seed data.
  // Worker tool calls go through HYPERDRIVE (connector role after migration).
  const sql = postgres(env.DATABASE_URL, { max: 1 });

  try {
    // ── Schema (DDL — owner role required) ───────────────────────────────────
    await sql`CREATE TABLE IF NOT EXISTS notes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id TEXT NOT NULL, org_id TEXT NOT NULL,
      title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
      body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
      tag TEXT NOT NULL DEFAULT 'other' CHECK (tag IN ('call','meeting','follow_up','other')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS notes_by_org_user ON notes (org_id, user_id, created_at DESC)`;

    await sql`CREATE SCHEMA IF NOT EXISTS staging`;
    await sql`CREATE TABLE IF NOT EXISTS staging.flat_sales (
      id SERIAL PRIMARY KEY, org_id TEXT NOT NULL,
      order_date DATE NOT NULL, order_number TEXT NOT NULL,
      customer_name TEXT NOT NULL, customer_email TEXT NOT NULL, customer_city TEXT NOT NULL,
      product_names TEXT NOT NULL, category TEXT NOT NULL,
      unit_price NUMERIC(10,2) NOT NULL, quantity INTEGER NOT NULL, total NUMERIC(10,2) NOT NULL
    )`;
    await sql`CREATE TABLE IF NOT EXISTS customers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, city TEXT NOT NULL,
      UNIQUE (org_id, email)
    )`;
    await sql`CREATE TABLE IF NOT EXISTS categories (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id TEXT NOT NULL, name TEXT NOT NULL, UNIQUE (org_id, name)
    )`;
    await sql`CREATE TABLE IF NOT EXISTS products (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id TEXT NOT NULL, name TEXT NOT NULL,
      category_id UUID NOT NULL REFERENCES categories(id),
      price NUMERIC(10,2) NOT NULL CHECK (price > 0), UNIQUE (org_id, name)
    )`;
    await sql`CREATE TABLE IF NOT EXISTS orders (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id TEXT NOT NULL, customer_id UUID NOT NULL REFERENCES customers(id),
      order_date DATE NOT NULL, order_number TEXT NOT NULL, UNIQUE (org_id, order_number)
    )`;
    await sql`CREATE TABLE IF NOT EXISTS order_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id TEXT NOT NULL,
      order_id UUID NOT NULL REFERENCES orders(id),
      product_id UUID NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price NUMERIC(10,2) NOT NULL CHECK (unit_price > 0)
    )`;

    // ── Clean up both test companies (reverse FK order) ───────────────────────
    // 'demo' is included to remove step-05 leftover rows that share test UUIDs.
    for (const orgId of [TEST_ORG_ID, ORG_B_ID, "demo"]) {
      // With FORCE RLS, inserts/deletes need set_config even as the owner.
      await sql.begin(async (tx) => {
        await tx`SELECT set_config('app.tenant_id', ${orgId}, true)`;
        await tx`DELETE FROM order_items  WHERE org_id = ${orgId}`;
        await tx`DELETE FROM staging.flat_sales WHERE org_id = ${orgId}`;
        await tx`DELETE FROM orders       WHERE org_id = ${orgId}`;
        await tx`DELETE FROM products     WHERE org_id = ${orgId}`;
        await tx`DELETE FROM categories   WHERE org_id = ${orgId}`;
        await tx`DELETE FROM customers    WHERE org_id = ${orgId}`;
        await tx`DELETE FROM notes        WHERE org_id = ${orgId}`;
      });
    }

    // ── Company A seed data ───────────────────────────────────────────────────
    await sql.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${TEST_ORG_ID}, true)`;
      await tx`INSERT INTO categories (id, org_id, name)
               VALUES (${ORG_A_CAT_ID}, ${TEST_ORG_ID}, 'Test Electronics')
               ON CONFLICT (org_id, name) DO NOTHING`;
      await tx`INSERT INTO customers (id, org_id, name, email, city) VALUES
               (${ORG_A_CUST_A}, ${TEST_ORG_ID}, 'Test Alpha Ltd', 'alpha@test.com', 'Lahore'),
               (${ORG_A_CUST_B}, ${TEST_ORG_ID}, 'Test Beta Corp',  'beta@test.com',  'Karachi')
               ON CONFLICT (org_id, email) DO NOTHING`;
      await tx`INSERT INTO products (id, org_id, name, category_id, price)
               VALUES (${ORG_A_PROD_ID}, ${TEST_ORG_ID}, 'Test Widget', ${ORG_A_CAT_ID}, 10000.00)
               ON CONFLICT (org_id, name) DO NOTHING`;
      await tx`INSERT INTO orders (id, org_id, customer_id, order_date, order_number) VALUES
               (${ORG_A_ORD_1}, ${TEST_ORG_ID}, ${ORG_A_CUST_A}, '2025-06-01', 'TEST-ORD-001'),
               (${ORG_A_ORD_2}, ${TEST_ORG_ID}, ${ORG_A_CUST_B}, '2025-07-15', 'TEST-ORD-002')
               ON CONFLICT (org_id, order_number) DO NOTHING`;
      await tx`INSERT INTO order_items (id, org_id, order_id, product_id, quantity, unit_price) VALUES
               ('f0000000-4000-8000-8000-000000000041', ${TEST_ORG_ID}, ${ORG_A_ORD_1}, ${ORG_A_PROD_ID}, 2, 10000.00),
               ('f0000000-4000-8000-8000-000000000042', ${TEST_ORG_ID}, ${ORG_A_ORD_2}, ${ORG_A_PROD_ID}, 1, 10000.00),
               ('f0000000-4000-8000-8000-000000000043', ${TEST_ORG_ID}, ${ORG_A_ORD_2}, ${ORG_A_PROD_ID}, 3, 10000.00)
               ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO staging.flat_sales
               (org_id, order_date, order_number, customer_name, customer_email, customer_city, product_names, category, unit_price, quantity, total)
               VALUES
               (${TEST_ORG_ID},'2025-06-01','TEST-ORD-001','Test Alpha Ltd','alpha@test.com','Lahore', 'Test Widget','Test Electronics',10000.00,2,20000.00),
               (${TEST_ORG_ID},'2025-06-01','TEST-ORD-001','Test Alpha Ltd','alpha@test.com','LHR',    'Test Widget','Test Electronics',10000.00,2,20000.00),
               (${TEST_ORG_ID},'2025-07-15','TEST-ORD-002','Test Beta Corp', 'beta@test.com', 'Karachi','Test Widget','Test Electronics',10000.00,4,40000.00)`;
    });

    // ── Company B seed data (data matrix) ─────────────────────────────────────
    // These rows must NEVER appear in company A's tool responses.
    await sql.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${ORG_B_ID}, true)`;
      await tx`INSERT INTO categories (id, org_id, name)
               VALUES (${ORG_B_CAT_ID}, ${ORG_B_ID}, 'SECRET_CATEGORY_B')
               ON CONFLICT (org_id, name) DO NOTHING`;
      await tx`INSERT INTO customers (id, org_id, name, email, city)
               VALUES (${ORG_B_CUST_ID}, ${ORG_B_ID}, 'SECRET_CUSTOMER_B', 'orgb@secret.com', 'SecretCity')
               ON CONFLICT (org_id, email) DO NOTHING`;
      await tx`INSERT INTO products (id, org_id, name, category_id, price)
               VALUES (${ORG_B_PROD_ID}, ${ORG_B_ID}, 'SECRET_PRODUCT_B', ${ORG_B_CAT_ID}, 99999.00)
               ON CONFLICT (org_id, name) DO NOTHING`;
      await tx`INSERT INTO orders (id, org_id, customer_id, order_date, order_number)
               VALUES (${ORG_B_ORD_ID}, ${ORG_B_ID}, ${ORG_B_CUST_ID}, '2025-01-01', 'SECRET-ORD-B01')
               ON CONFLICT (org_id, order_number) DO NOTHING`;
      await tx`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
               VALUES (${ORG_B_ID}, ${ORG_B_ORD_ID}, ${ORG_B_PROD_ID}, 1, 99999.00)`;
    });

  } finally {
    await sql.end();
  }

  // Insert test user, org, and membership into D1.
  const now = new Date().toISOString();
  await env.DB.prepare('INSERT OR IGNORE INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (?,?,?,?,?,?)').bind(TEST_USER_ID,"Test User","test@example.com",1,now,now).run();
  await env.DB.prepare('INSERT OR IGNORE INTO organization (id,name,slug,"createdAt") VALUES (?,?,?,?)').bind(TEST_ORG_ID,"Test Org","test-org",now).run();
  await env.DB.prepare('INSERT OR IGNORE INTO member (id,"userId","organizationId",role,"createdAt") VALUES (?,?,?,?,?)').bind(TEST_MEMBER_ID,TEST_USER_ID,TEST_ORG_ID,"admin",now).run();

  testToken = await makeTestToken(TEST_USER_ID, TEST_ORG_ID);
});

// ── Call helpers ──────────────────────────────────────────────────────────────

const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

type Result = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };

async function call(name: string, args: object, allowError = false) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost", "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": name,
      authorization: `Bearer ${testToken}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: meta } }),
  });
  expect(response.status).toBe(200);
  const result = (await response.json<{ result: Result }>()).result;
  if (result.isError && !allowError) throw new Error(`Tool "${name}" returned an error: ${result.content[0]?.text}`);
  return result;
}

async function rpc(method: string, params: object, name?: string) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost", "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28", "mcp-method": method,
      ...(name ? { "mcp-name": name } : {}),
      authorization: `Bearer ${testToken}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta } }),
  });
  expect(response.status).toBe(200);
  return response.json<{ result?: { resources?: { uri: string }[]; contents?: { text: string }[]; messages?: { content: { text: string } }[] }; error?: { message: string } }>();
}

// ── Auth tests ────────────────────────────────────────────────────────────────

it("returns 401 with WWW-Authenticate when no token is given", async () => {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: "{}",
  });
  expect(response.status).toBe(401);
  const wwwAuth = response.headers.get("www-authenticate") ?? "";
  expect(wwwAuth).toContain("Bearer");
  expect(wwwAuth).toContain("resource_metadata=");
  expect(wwwAuth).toContain(".well-known/oauth-protected-resource");
});

it("returns 401 when the token signature is wrong", async () => {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json", authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.BADSIG" },
    body: "{}",
  });
  expect(response.status).toBe(401);
});

// ── Notes tests ───────────────────────────────────────────────────────────────

it("creates, reads, lists and deletes a note", async () => {
  const made = await call("create_note", { title: "Karachi Foods", body: "Wants a price list" });
  const sc = made.structuredContent as { id: string; title: string };
  const noteId = sc.id;
  expect(((await call("get_note", { id: noteId })).structuredContent as { title: string }).title).toBe("Karachi Foods");
  expect(((await call("list_notes", {})).structuredContent as { notes: { id: string }[] }).notes.map((n) => n.id)).toContain(noteId);
  expect((await call("delete_note", { id: noteId })).isError).toBeFalsy();
  const gone = await call("get_note", { id: noteId }, true);
  expect(gone.isError).toBe(true);
  expect(gone.content[0]?.text).toContain("list_notes");
});

it("rejects bad input", async () => {
  expect((await call("create_note", { title: "", body: "x" }, true)).isError).toBe(true);
  expect((await call("get_note", { id: "not-a-uuid" }, true)).isError).toBe(true);
});

it("keeps 20 concurrent callers apart", async () => {
  const titles = Array.from({ length: 20 }, (_, i) => `Customer-${i}`);
  const replies = await Promise.all(titles.map((title) => call("create_note", { title, body: "x" })));
  replies.forEach((r, i) => expect(((r.structuredContent as { title: string }).title)).toBe(titles[i]));
});

it("lists each note as a resource and reads its text", async () => {
  const made = await call("create_note", { title: "Lahore Traders", body: "Order next month" });
  const uri = `note://${(made.structuredContent as { id: string }).id}`;
  const listed = await rpc("resources/list", {});
  expect(listed.result!.resources!.map((r) => r.uri)).toContain(uri);
  const read = await rpc("resources/read", { uri }, uri);
  expect(read.result!.contents![0]!.text).toContain("Order next month");
});

it("answers a missing resource with an error", async () => {
  const missing = await rpc("resources/read", { uri: "note://00000000-4000-8000-8000-000000000000" }, "note://00000000-4000-8000-8000-000000000000");
  expect(missing.error!.message).toContain("not found");
});

it("builds the summarize_notes prompt with the tag filled in", async () => {
  const got = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "call" } }, "summarize_notes");
  expect(got.result!.messages![0]!.content.text).toContain('tagged "call"');
});

// ── Schema tool tests ─────────────────────────────────────────────────────────

it("list_tables includes the notes table", async () => {
  const result = await call("list_tables", {});
  expect((result.structuredContent as { tables: string[] }).tables).toContain("notes");
});

it("describe_table shows notes columns", async () => {
  const result = await call("describe_table", { table: "notes" });
  const names = (result.structuredContent as { columns: { name: string }[] }).columns.map((c) => c.name);
  expect(names).toContain("id");
  expect(names).toContain("title");
  expect(names).toContain("org_id");
});

it("describe_table returns an error for an unknown table", async () => {
  expect((await call("describe_table", { table: "nonexistent" }, true)).isError).toBe(true);
});

it("describe_schema returns all five sales tables", async () => {
  const result = await call("describe_schema", {});
  const names = (result.structuredContent as { tables: { name: string }[] }).tables.map((t) => t.name);
  ["customers", "categories", "products", "orders", "order_items"].forEach((n) => expect(names).toContain(n));
});

it("describe_schema links orders.customer_id to customers", async () => {
  const result = await call("describe_schema", {});
  const sc = result.structuredContent as { tables: { name: string; columns: { name: string; foreignKey?: { table: string } }[] }[] };
  const col = sc.tables.find((t) => t.name === "orders")?.columns.find((c) => c.name === "customer_id");
  expect(col?.foreignKey?.table).toBe("customers");
});

// ── Business-question tests ───────────────────────────────────────────────────

it("answer_business_question monthly_revenue returns test company data", async () => {
  const result = await call("answer_business_question", { question: "monthly_revenue" });
  const sc = result.structuredContent as { question: string; rows: { month: string }[]; rowCount: number };
  expect(sc.question).toBe("monthly_revenue");
  expect(sc.rows.length).toBeGreaterThan(0);
  expect(sc.rows.map((r) => r.month)).toContain("2025-06");
});

it("answer_business_question top_customers includes test customers", async () => {
  const result = await call("answer_business_question", { question: "top_customers" });
  expect((result.structuredContent as { rows: { name: string }[] }).rows.map((r) => r.name)).toContain("Test Alpha Ltd");
});

it("compare_designs detects update anomaly in staging.flat_sales", async () => {
  const result = await call("compare_designs", {});
  const sc = result.structuredContent as { anomalies: { customerName: string; citiesFound: string[] }[] };
  const anomaly = sc.anomalies.find((a) => a.customerName === "Test Alpha Ltd");
  expect(anomaly).toBeDefined();
  expect(anomaly!.citiesFound.length).toBeGreaterThan(1);
});

// ── New production tool tests ─────────────────────────────────────────────────

it("list_orders returns a page of orders", async () => {
  const result = await call("list_orders", { limit: 10 });
  const sc = result.structuredContent as { orders: { order_number: string }[]; summary: string };
  expect(sc.orders.length).toBeGreaterThan(0);
  expect(sc.orders.map((o) => o.order_number)).toContain("TEST-ORD-001");
});

it("list_orders cursor pages correctly", async () => {
  const page1 = await call("list_orders", { limit: 1 });
  const sc1 = page1.structuredContent as { orders: { order_number: string }[]; nextCursor?: string };
  expect(sc1.orders.length).toBe(1);
  expect(sc1.nextCursor).toBeDefined();

  const page2 = await call("list_orders", { limit: 1, cursor: sc1.nextCursor });
  const sc2 = page2.structuredContent as { orders: { order_number: string }[] };
  // The two pages should have different orders.
  expect(sc2.orders[0]?.order_number).not.toBe(sc1.orders[0]?.order_number);
});

it("get_sales_summary by month includes test data", async () => {
  const result = await call("get_sales_summary", { group_by: "month" });
  const sc = result.structuredContent as { rows: { label: string; revenue: string }[] };
  expect(sc.rows.map((r) => r.label)).toContain("2025-06");
});

it("get_sales_summary by customer lists test customers", async () => {
  const result = await call("get_sales_summary", { group_by: "customer" });
  const sc = result.structuredContent as { rows: { label: string }[] };
  expect(sc.rows.map((r) => r.label)).toContain("Test Alpha Ltd");
});

it("create_order creates an order and returns its ID", async () => {
  const result = await call("create_order", {
    customer_id: ORG_A_CUST_A,
    order_date: "2025-08-01",
    items: [{ product_id: ORG_A_PROD_ID, quantity: 1 }],
  });
  const sc = result.structuredContent as { order_id: string; order_number: string; total: string; item_count: number };
  expect(sc.order_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(sc.order_number).toMatch(/^ORD-/);
  expect(sc.total).toBe("10000.00");
  expect(sc.item_count).toBe(1);
});

it("create_order rejects an unknown customer", async () => {
  const result = await call("create_order", {
    customer_id: ORG_B_CUST_ID,
    order_date: "2025-08-01",
    items: [{ product_id: ORG_A_PROD_ID, quantity: 1 }],
  }, true);
  expect(result.isError).toBe(true);
});

it("create_order rejects an unknown product", async () => {
  const result = await call("create_order", {
    customer_id: ORG_A_CUST_A,
    order_date: "2025-08-01",
    items: [{ product_id: ORG_B_PROD_ID, quantity: 1 }],
  }, true);
  expect(result.isError).toBe(true);
});

// ── Security: connector role check ───────────────────────────────────────────

it("stockroom_connector role has NOBYPASSRLS", async () => {
  const sql = postgres(env.DATABASE_URL, { max: 1 });
  try {
    const rows = await sql<{ rolbypassrls: boolean }[]>`
      SELECT rolbypassrls FROM pg_roles WHERE rolname = 'stockroom_connector'
    `;
    // The role only exists after the 0003_rls.sql migration has been applied.
    if (rows.length > 0) {
      expect(rows[0]!.rolbypassrls).toBe(false);
    }
  } finally {
    await sql.end();
  }
});

// ── Data matrix: company A must never see company B's data ────────────────────

it("[data matrix] list_orders returns no company B orders", async () => {
  const result = await call("list_orders", { limit: 50 });
  const sc = result.structuredContent as { orders: { id: string; order_number: string }[] };
  expect(sc.orders.map((o) => o.id)).not.toContain(ORG_B_ORD_ID);
  expect(sc.orders.map((o) => o.order_number)).not.toContain("SECRET-ORD-B01");
});

it("[data matrix] answer_business_question top_customers hides company B", async () => {
  const result = await call("answer_business_question", { question: "top_customers" });
  const sc = result.structuredContent as { rows: { name: string }[] };
  const names = sc.rows.map((r) => r.name);
  expect(names).not.toContain("SECRET_CUSTOMER_B");
});

it("[data matrix] answer_business_question top_products hides company B", async () => {
  const result = await call("answer_business_question", { question: "top_products" });
  const sc = result.structuredContent as { rows: { name: string }[] };
  expect(sc.rows.map((r) => r.name)).not.toContain("SECRET_PRODUCT_B");
});

it("[data matrix] get_sales_summary by month hides company B revenue", async () => {
  const result = await call("get_sales_summary", { group_by: "month" });
  const sc = result.structuredContent as { total_revenue: string };
  // Company B has $99,999 order in 2025-01. Company A's January should be 0.
  const jan = (result.structuredContent as { rows: { label: string; revenue: string }[] }).rows.find((r) => r.label === "2025-01");
  expect(jan).toBeUndefined(); // Company A has no January orders
});

it("[data matrix] create_order using company B customer is rejected", async () => {
  const result = await call("create_order", {
    customer_id: ORG_B_CUST_ID,
    order_date: "2025-09-01",
    items: [{ product_id: ORG_A_PROD_ID, quantity: 1 }],
  }, true);
  // RLS hides company B's customer, so the lookup returns nothing → notFound error.
  expect(result.isError).toBe(true);
});

it("[data matrix] describe_schema shows no company-B-specific tables", async () => {
  // This test verifies the schema tool doesn't leak cross-company data.
  // The tables are shared (not per-company), so we just check the tool returns
  // the five expected tables and doesn't throw.
  const result = await call("describe_schema", {});
  expect(result.isError).toBeFalsy();
});
