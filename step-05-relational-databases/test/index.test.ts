import { env, exports } from "cloudflare:workers";
import { neon } from "@neondatabase/serverless";
import { beforeAll, expect, it } from "vite-plus/test";
import schema from "../migrations/d1/0001_auth.sql?raw";

// Fixed IDs for the test user, company, and membership created in beforeAll.
const TEST_USER_ID   = "00000000-0000-0000-0000-000000000001";
const TEST_ORG_ID    = "00000000-0000-0000-0000-000000000002";
const TEST_MEMBER_ID = "00000000-0000-0000-0000-000000000003";
let testToken = "";

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function makeTestToken(userId: string, orgId: string): Promise<string> {
  const baseURL = env.BETTER_AUTH_URL.replace(/\/$/, "");
  const enc = new TextEncoder();
  const header  = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64url(enc.encode(JSON.stringify({
    sub: userId, iss: `${baseURL}/api/auth`,
    aud: [`${baseURL}/mcp`], exp: Math.floor(Date.now() / 1000) + 3600, org_id: orgId,
  })));
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(env.BETTER_AUTH_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = b64url(new Uint8Array(
    await crypto.subtle.sign("HMAC", key, enc.encode(`${header}.${payload}`)),
  ));
  return `${header}.${payload}.${sig}`;
}

beforeAll(async () => {
  // Apply D1 auth schema.
  for (const s of schema.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean)) {
    await env.DB.prepare(s).run();
  }

  // Apply Neon notes schema and clean up any leftover test data.
  const sql = neon(env.DATABASE_URL);
  await sql`
    CREATE TABLE IF NOT EXISTS notes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id TEXT NOT NULL,
      org_id TEXT NOT NULL,
      title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
      body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
      tag TEXT NOT NULL DEFAULT 'other'
        CHECK (tag IN ('call', 'meeting', 'follow_up', 'other')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS notes_by_org_user ON notes (org_id, user_id, created_at DESC)`;
  await sql`DELETE FROM notes WHERE org_id = ${TEST_ORG_ID}`;

  // ── Sales schema (CREATE TABLE IF NOT EXISTS in dependency order) ───────────
  await sql`CREATE SCHEMA IF NOT EXISTS staging`;
  await sql`
    CREATE TABLE IF NOT EXISTS staging.flat_sales (
      id SERIAL PRIMARY KEY, org_id TEXT NOT NULL,
      order_date DATE NOT NULL, order_number TEXT NOT NULL,
      customer_name TEXT NOT NULL, customer_email TEXT NOT NULL, customer_city TEXT NOT NULL,
      product_names TEXT NOT NULL, category TEXT NOT NULL,
      unit_price NUMERIC(10,2) NOT NULL, quantity INTEGER NOT NULL, total NUMERIC(10,2) NOT NULL
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS customers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, city TEXT NOT NULL,
      UNIQUE (org_id, email)
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS categories (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id TEXT NOT NULL, name TEXT NOT NULL,
      UNIQUE (org_id, name)
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS products (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id TEXT NOT NULL, name TEXT NOT NULL,
      category_id UUID NOT NULL REFERENCES categories(id),
      price NUMERIC(10,2) NOT NULL CHECK (price > 0),
      UNIQUE (org_id, name)
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS orders (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id TEXT NOT NULL, customer_id UUID NOT NULL REFERENCES customers(id),
      order_date DATE NOT NULL, order_number TEXT NOT NULL,
      UNIQUE (org_id, order_number)
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS order_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id TEXT NOT NULL,
      order_id UUID NOT NULL REFERENCES orders(id),
      product_id UUID NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price NUMERIC(10,2) NOT NULL CHECK (unit_price > 0)
    )
  `;

  // Clean up test org sales data (reverse FK order so constraints don't fire).
  await sql`DELETE FROM order_items WHERE org_id = ${TEST_ORG_ID}`;
  await sql`DELETE FROM staging.flat_sales WHERE org_id = ${TEST_ORG_ID}`;
  await sql`DELETE FROM orders WHERE org_id = ${TEST_ORG_ID}`;
  await sql`DELETE FROM products WHERE org_id = ${TEST_ORG_ID}`;
  await sql`DELETE FROM categories WHERE org_id = ${TEST_ORG_ID}`;
  await sql`DELETE FROM customers WHERE org_id = ${TEST_ORG_ID}`;

  // Insert minimal test sales data for TEST_ORG_ID.
  await sql`
    INSERT INTO categories (id, org_id, name)
    VALUES ('f0000000-0000-0000-0000-000000000011', ${TEST_ORG_ID}, 'Test Electronics')
    ON CONFLICT (org_id, name) DO NOTHING
  `;
  await sql`
    INSERT INTO customers (id, org_id, name, email, city) VALUES
      ('f0000000-0000-0000-0000-000000000001', ${TEST_ORG_ID}, 'Test Alpha Ltd', 'alpha@test.com', 'Lahore'),
      ('f0000000-0000-0000-0000-000000000002', ${TEST_ORG_ID}, 'Test Beta Corp',  'beta@test.com',  'Karachi')
    ON CONFLICT (org_id, email) DO NOTHING
  `;
  await sql`
    INSERT INTO products (id, org_id, name, category_id, price)
    VALUES ('f0000000-0000-0000-0000-000000000021', ${TEST_ORG_ID}, 'Test Widget', 'f0000000-0000-0000-0000-000000000011', 10000.00)
    ON CONFLICT (org_id, name) DO NOTHING
  `;
  await sql`
    INSERT INTO orders (id, org_id, customer_id, order_date, order_number) VALUES
      ('f0000000-0000-0000-0000-000000000031', ${TEST_ORG_ID}, 'f0000000-0000-0000-0000-000000000001', '2025-06-01', 'TEST-ORD-001'),
      ('f0000000-0000-0000-0000-000000000032', ${TEST_ORG_ID}, 'f0000000-0000-0000-0000-000000000002', '2025-07-15', 'TEST-ORD-002')
    ON CONFLICT (org_id, order_number) DO NOTHING
  `;
  await sql`
    INSERT INTO order_items (id, org_id, order_id, product_id, quantity, unit_price) VALUES
      ('f0000000-0000-0000-0000-000000000041', ${TEST_ORG_ID}, 'f0000000-0000-0000-0000-000000000031', 'f0000000-0000-0000-0000-000000000021', 2, 10000.00),
      ('f0000000-0000-0000-0000-000000000042', ${TEST_ORG_ID}, 'f0000000-0000-0000-0000-000000000032', 'f0000000-0000-0000-0000-000000000021', 1, 10000.00),
      ('f0000000-0000-0000-0000-000000000043', ${TEST_ORG_ID}, 'f0000000-0000-0000-0000-000000000032', 'f0000000-0000-0000-0000-000000000021', 3, 10000.00)
    ON CONFLICT (id) DO NOTHING
  `;
  // 'Test Alpha Ltd' appears with two cities → update anomaly for compare_designs test.
  await sql`
    INSERT INTO staging.flat_sales
      (org_id, order_date, order_number, customer_name, customer_email, customer_city, product_names, category, unit_price, quantity, total)
    VALUES
      (${TEST_ORG_ID}, '2025-06-01', 'TEST-ORD-001', 'Test Alpha Ltd', 'alpha@test.com', 'Lahore',  'Test Widget', 'Test Electronics', 10000.00, 2, 20000.00),
      (${TEST_ORG_ID}, '2025-06-01', 'TEST-ORD-001', 'Test Alpha Ltd', 'alpha@test.com', 'LHR',    'Test Widget', 'Test Electronics', 10000.00, 2, 20000.00),
      (${TEST_ORG_ID}, '2025-07-15', 'TEST-ORD-002', 'Test Beta Corp',  'beta@test.com',  'Karachi', 'Test Widget', 'Test Electronics', 10000.00, 4, 40000.00)
  `;

  // Insert test user, org, and membership into D1.
  const now = new Date().toISOString();
  await env.DB
    .prepare('INSERT OR IGNORE INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (?,?,?,?,?,?)')
    .bind(TEST_USER_ID, "Test User", "test@example.com", 1, now, now).run();
  await env.DB
    .prepare('INSERT OR IGNORE INTO organization (id,name,slug,"createdAt") VALUES (?,?,?,?)')
    .bind(TEST_ORG_ID, "Test Org", "test-org", now).run();
  await env.DB
    .prepare('INSERT OR IGNORE INTO member (id,"userId","organizationId",role,"createdAt") VALUES (?,?,?,?,?)')
    .bind(TEST_MEMBER_ID, TEST_USER_ID, TEST_ORG_ID, "admin", now).run();

  testToken = await makeTestToken(TEST_USER_ID, TEST_ORG_ID);
});

const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

type Result = {
  isError?: boolean;
  content: { text: string }[];
  structuredContent?: Record<string, unknown>;
};

async function call(name: string, args: object, allowError = false) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": name,
      authorization: `Bearer ${testToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args, _meta: meta },
    }),
  });
  expect(response.status).toBe(200);
  const result = (await response.json<{ result: Result }>()).result;
  // Surface tool errors so tests show the actual message rather than a confusing TypeError.
  if (result.isError && !allowError) {
    throw new Error(`Tool "${name}" returned an error: ${result.content[0]?.text}`);
  }
  return result;
}

async function rpc(method: string, params: object, name?: string) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(name ? { "mcp-name": name } : {}),
      authorization: `Bearer ${testToken}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta } }),
  });
  expect(response.status).toBe(200);
  return response.json<{
    result?: { resources?: { uri: string }[]; contents?: { text: string }[]; messages?: { content: { text: string } }[]; tables?: string[]; columns?: { name: string; type: string; nullable: boolean }[] };
    error?: { message: string };
  }>();
}

it("returns 401 with WWW-Authenticate pointing to discovery when no token is given", async () => {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json" },
    body: "{}",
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
    headers: {
      host: "localhost",
      "content-type": "application/json",
      authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.BADSIG",
    },
    body: "{}",
  });
  expect(response.status).toBe(401);
});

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
  replies.forEach((r, i) =>
    expect(((r.structuredContent as { title: string }).title)).toBe(titles[i]),
  );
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
  const missing = await rpc("resources/read", { uri: "note://00000000-0000-0000-0000-000000000000" }, "note://00000000-0000-0000-0000-000000000000");
  expect(missing.error!.message).toContain("not found");
});

it("builds the summarize_notes prompt with the tag filled in", async () => {
  const got = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "call" } }, "summarize_notes");
  expect(got.result!.messages![0]!.content.text).toContain('tagged "call"');
});

it("list_tables includes the notes table", async () => {
  const result = await call("list_tables", {});
  const tables = (result.structuredContent as { tables: string[] }).tables;
  expect(tables).toContain("notes");
});

it("describe_table shows notes columns", async () => {
  const result = await call("describe_table", { table: "notes" });
  const columns = (result.structuredContent as { columns: { name: string }[] }).columns;
  const names = columns.map((c) => c.name);
  expect(names).toContain("id");
  expect(names).toContain("title");
  expect(names).toContain("body");
  expect(names).toContain("tag");
  expect(names).toContain("org_id");
});

it("describe_table returns an error for an unknown table", async () => {
  const result = await call("describe_table", { table: "nonexistent" }, true);
  expect(result.isError).toBe(true);
});

it("describe_schema returns all five sales tables", async () => {
  const result = await call("describe_schema", {});
  const sc = result.structuredContent as { tables: { name: string }[] };
  const names = sc.tables.map((t) => t.name);
  expect(names).toContain("customers");
  expect(names).toContain("categories");
  expect(names).toContain("products");
  expect(names).toContain("orders");
  expect(names).toContain("order_items");
});

it("describe_schema links orders.customer_id to customers", async () => {
  const result = await call("describe_schema", {});
  const sc = result.structuredContent as {
    tables: { name: string; columns: { name: string; foreignKey?: { table: string } }[] }[];
  };
  const ordersTable = sc.tables.find((t) => t.name === "orders");
  const col = ordersTable?.columns.find((c) => c.name === "customer_id");
  expect(col?.foreignKey?.table).toBe("customers");
});

it("answer_business_question monthly_revenue returns test company data", async () => {
  const result = await call("answer_business_question", { question: "monthly_revenue" });
  const sc = result.structuredContent as { question: string; rows: { month: string }[]; rowCount: number };
  expect(sc.question).toBe("monthly_revenue");
  expect(sc.rows.length).toBeGreaterThan(0);
  expect(sc.rows.map((r) => r.month)).toContain("2025-06");
});

it("answer_business_question top_customers includes test customers", async () => {
  const result = await call("answer_business_question", { question: "top_customers" });
  const sc = result.structuredContent as { rows: { name: string }[] };
  expect(sc.rows.map((r) => r.name)).toContain("Test Alpha Ltd");
});

it("compare_designs detects update anomaly in staging.flat_sales", async () => {
  const result = await call("compare_designs", {});
  const sc = result.structuredContent as {
    flatMonthlyRevenue: { month: string }[];
    normalizedMonthlyRevenue: { month: string }[];
    anomalies: { customerName: string; citiesFound: string[] }[];
    summary: string;
  };
  expect(sc.flatMonthlyRevenue.length).toBeGreaterThan(0);
  expect(sc.normalizedMonthlyRevenue.length).toBeGreaterThan(0);
  const anomaly = sc.anomalies.find((a) => a.customerName === "Test Alpha Ltd");
  expect(anomaly).toBeDefined();
  expect(anomaly!.citiesFound.length).toBeGreaterThan(1);
});
