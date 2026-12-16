import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it } from "vite-plus/test";
import schema from "../migrations/0001_auth.sql?raw";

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
  for (const s of schema.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean)) {
    await env.DB.prepare(s).run();
  }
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
  structuredContent?: { id: string; title: string; notes: { id: string }[] };
};

async function call(name: string, args: object) {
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
  return (await response.json<{ result: Result }>()).result;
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
    result?: { resources?: { uri: string }[]; contents?: { text: string }[]; messages?: { content: { text: string } }[] };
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
  const id = made.structuredContent!.id;

  expect((await call("get_note", { id })).structuredContent!.title).toBe("Karachi Foods");
  expect((await call("list_notes", {})).structuredContent!.notes.map((n) => n.id)).toContain(id);
  expect((await call("delete_note", { id })).isError).toBeFalsy();

  const gone = await call("get_note", { id });
  expect(gone.isError).toBe(true);
  expect(gone.content[0]?.text).toContain("list_notes");
});

it("rejects bad input", async () => {
  expect((await call("create_note", { title: "", body: "x" })).isError).toBe(true);
  expect((await call("get_note", { id: "abc" })).isError).toBe(true);
});

it("keeps 20 concurrent callers apart", async () => {
  const titles = Array.from({ length: 20 }, (_, i) => `Customer-${i}`);
  const replies = await Promise.all(titles.map((title) => call("create_note", { title, body: "x" })));
  replies.forEach((r, i) => expect(r.structuredContent!.title).toBe(titles[i]));
});

it("lists each note as a resource and reads its text", async () => {
  const made = await call("create_note", { title: "Lahore Traders", body: "Order next month" });
  const uri = `note://${made.structuredContent!.id}`;

  const listed = await rpc("resources/list", {});
  expect(listed.result!.resources!.map((r) => r.uri)).toContain(uri);

  const read = await rpc("resources/read", { uri }, uri);
  expect(read.result!.contents![0]!.text).toContain("Order next month");
});

it("answers a missing resource with an error", async () => {
  const missing = await rpc("resources/read", { uri: "note://nope" }, "note://nope");
  expect(missing.error!.message).toContain("not found");
});

it("builds the summarize_notes prompt with the tag filled in", async () => {
  const got = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "call" } }, "summarize_notes");
  expect(got.result!.messages![0]!.content.text).toContain('tagged "call"');
});
