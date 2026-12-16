import { env } from "cloudflare:workers";
import { afterEach, beforeAll, expect, it, vi } from "vite-plus/test";
import schema from "../migrations/d1/0001_auth.sql?raw";
import type { AuthEnv } from "../src/auth";
import { handleAuthRoutes } from "../src/routes";

const E: AuthEnv = { DB: env.DB, BETTER_AUTH_SECRET: "test-secret-for-tests-only-0123456789", BETTER_AUTH_URL: "https://stockroom.test" };
beforeAll(async () => { for (const s of schema.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean)) await env.DB.prepare(s).run(); });

const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jar: Record<string, string> = {};
async function call(path: string, init: RequestInit = {}, cookies = true) {
  const headers = new Headers(init.headers);
  if (cookies) headers.set("cookie", Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; "));
  const res = (await handleAuthRoutes(new Request(`https://stockroom.test${path}`, { ...init, headers, redirect: "manual" }), E))!;
  for (const c of res.headers.getSetCookie()) { const [kv] = c.split(";"); const i = kv.indexOf("="); jar[kv.slice(0, i)] = kv.slice(i + 1); }
  return res;
}
const post = (path: string, body: object) => call(path, { method: "POST", headers: { "content-type": "application/json", origin: "https://stockroom.test" }, body: JSON.stringify(body) });

afterEach(() => vi.unstubAllGlobals());

// Plays the part of an AI app: discover, sign up, give consent, swap the code for a token.
it("connects an AI app and issues a token that carries the user's company", async () => {
  const clientId = "https://app.example.com/client.json";
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    client_id: clientId, client_name: "Test AI app", redirect_uris: ["https://app.example.com/cb"],
    grant_types: ["authorization_code"], response_types: ["code"], token_endpoint_auth_method: "none",
  })));
  const verifier = "a".repeat(64);
  const challenge = b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const authz = `/api/auth/oauth2/authorize?${new URLSearchParams({
    client_id: clientId, redirect_uri: "https://app.example.com/cb", response_type: "code", scope: "openid profile email",
    state: "xyz", code_challenge: challenge, code_challenge_method: "S256", resource: "https://stockroom.test/mcp" })}`;
  let r = await call(authz);
  expect(r.status).toBe(302);
  expect(r.headers.get("location")).toContain("/sign-in?");
  const loc = new URL(r.headers.get("location")!, "https://stockroom.test");
  const oq = loc.search.slice(1);
  r = await post("/api/auth/sign-up/email", { name: "Ali", email: "ali@example.com", password: "password123", oauth_query: oq });
  const su = await r.json<any>();
  expect(r.status).toBe(200);
  let next = su.url as string | undefined;
  while (next && !next.startsWith("https://app.example.com")) {
    const u = new URL(next, "https://stockroom.test");
    if (u.pathname === "/consent") {
      r = await post("/api/auth/oauth2/consent", { accept: true, oauth_query: u.search.slice(1) });
      const cj = await r.json<any>(); expect(r.status).toBe(200); next = cj.url; continue;
    }
    r = await call(u.pathname + u.search); next = r.headers.get("location") ?? undefined;
  }
  const code = new URL(next!).searchParams.get("code");
  expect(code).toBeTruthy();
  r = await call("/api/auth/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: code!, code_verifier: verifier, client_id: clientId,
      redirect_uri: "https://app.example.com/cb", resource: "https://stockroom.test/mcp" }) }, false);
  const tok = await r.json<any>();
  expect(r.status).toBe(200);
  const claims = JSON.parse(atob(tok.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  expect(claims.aud).toContain("https://stockroom.test/mcp"); // meant for this server only
  expect(claims.iss).toBe("https://stockroom.test/api/auth");
  const member = await env.DB.prepare('select "organizationId", role from member where "userId" = ?').bind(claims.sub).first<{ organizationId: string; role: string }>();
  expect(member?.role).toBe("admin");
  expect(claims.org_id).toBe(member?.organizationId); // the company comes from the token
});