import { env } from "cloudflare:workers";
import { afterEach, beforeAll, expect, it, vi } from "vite-plus/test";
import schema from "../migrations/d1/0001_auth.sql?raw";
import { createAuth, type AuthEnv } from "../src/auth";
import { fetchClientMetadataResource } from "../src/cimd-fetch";
import { handleAuthRoutes } from "../src/routes";

// Test values only: real secrets live in .dev.vars and Cloudflare secrets.
const testEnv: AuthEnv = {
  DB: env.DB,
  BETTER_AUTH_SECRET: "test-secret-for-tests-only-0123456789",
  BETTER_AUTH_URL: "https://stockroom.test",
};

beforeAll(async () => {
  // D1 runs one statement at a time, so split the migration file.
  for (const statement of schema.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) {
    await env.DB.prepare(statement).run();
  }
});

afterEach(() => vi.unstubAllGlobals());

const get = (path: string) => handleAuthRoutes(new Request(`https://stockroom.test${path}`), testEnv);

it("serves the sign-in and consent pages", async () => {
  for (const path of ["/sign-in", "/consent"]) {
    const response = await get(path);
    expect(response!.status).toBe(200);
    expect(response!.headers.get("content-type")).toContain("text/html");
  }
});

it("publishes where to sign in, and that apps may use a web-address ID", async () => {
  const response = await get("/.well-known/oauth-authorization-server/api/auth");
  expect(response!.status).toBe(200);
  const doc = await response!.json<Record<string, unknown>>();
  expect(doc.issuer).toBe("https://stockroom.test/api/auth");
  expect(doc.authorization_endpoint).toContain("https://stockroom.test");
  expect(doc.client_id_metadata_document_supported).toBe(true);
});

it("publishes which server protects /mcp", async () => {
  const response = await get("/.well-known/oauth-protected-resource");
  expect(response!.status).toBe(200);
  const doc = await response!.json<{ resource: string; authorization_servers: string[] }>();
  expect(doc.resource).toBe("https://stockroom.test/mcp");
  expect(doc.authorization_servers[0]).toContain("https://stockroom.test");
});

it("gives a new user a company where they are the admin", async () => {
  const ctx = await createAuth(testEnv).$context;
  const user = await ctx.internalAdapter.createUser(
    { name: "Ali", email: "ali@example.com", emailVerified: true },
    { method: "oauth", oauth: { providerId: "google", profile: {} } }, // how the user arrived
  );
  const member = await ctx.adapter.findOne<{ role: string; organizationId: string }>({
    model: "member",
    where: [{ field: "userId", value: user.id }],
  });
  expect(member?.role).toBe("admin");
});

it("refuses unsafe client-metadata addresses", async () => {
  const fetchSpy = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetchSpy);
  for (const address of [
    "http://example.com/client.json",
    "https://localhost/client.json",
    "https://192.168.1.5/client.json",
    "https://[::1]/client.json",
    "https://intranet/client.json",
    "https://user:pass@example.com/client.json",
  ]) {
    await expect(fetchClientMetadataResource(address)).rejects.toThrow();
  }
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("refuses redirects but lets 304 through", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://evil.test" } })));
  await expect(fetchClientMetadataResource("https://app.example.com/client.json")).rejects.toThrow("redirect");

  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 304 })));
  const response = await fetchClientMetadataResource("https://app.example.com/client.json");
  expect(response.status).toBe(304);
});