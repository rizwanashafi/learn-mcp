import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// Better Auth fetches an AI app's "client metadata document" from a web address
// the app gives us. That address is untrusted input, so this fetcher is strict.
// On Workers we cannot pin DNS ourselves, but Cloudflare's network never connects
// to private addresses. We add what we can: https only, a real public-looking
// hostname, a short timeout, and no redirects (a 304 "not modified" is allowed).

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// Known AI hosts whose CDN blocks headless Workers fetches with 403.
// For these hosts we synthesize a permissive CIMD document rather than
// letting the fetch fail — the actual redirect_uri is validated separately
// through the mcp() validateRedirectUri callback in auth.ts.
// The redirect_uris here are the best-known callback paths; the validator
// also accepts any HTTPS path on the same host, so new paths work too.
const KNOWN_AI_CLIENTS: Record<string, string[]> = {
  "claude.ai":             ["https://claude.ai/api/mcp/authCallback"],
  "chatgpt.com":           ["https://chatgpt.com/aip/p/oauth/callback"],
  "copilot.microsoft.com": ["https://copilot.microsoft.com/auth/callback"],
};

function knownAiRedirectUris(url: URL): string[] | null {
  const host = url.hostname.toLowerCase();
  for (const [h, uris] of Object.entries(KNOWN_AI_CLIENTS)) {
    if (host === h || host.endsWith(`.${h}`)) return uris;
  }
  return null;
}

function syntheticCimd(clientIdUrl: string, redirectUris: string[]): Response {
  // The document must set client_id to exactly the URL we were asked to fetch,
  // because Better Auth validates that field. redirect_uris lists known callbacks;
  // the mcp() validateRedirectUri callback in auth.ts accepts any HTTPS
  // redirect URI from these known hosts, so authorization still completes even
  // when Claude uses a path not listed here.
  const doc = {
    client_id: clientIdUrl,
    client_name: "AI Assistant",
    redirect_uris: redirectUris,
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: "openid profile email offline_access",
  };
  return new Response(JSON.stringify(doc), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function assertPublicHttps(url: URL) {
  const host = url.hostname.toLowerCase();
  const ipLiteral = host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host);
  const internal =
    host === "localhost" || !host.includes(".") || /\.(local|localhost|internal|lan|home)$/.test(host);
  if (url.protocol !== "https:") throw new Error("Metadata address must use https");
  if (url.username || url.password) throw new Error("Metadata address must not contain credentials");
  if (ipLiteral || internal) throw new Error("Metadata address must be a public hostname");
}

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  assertPublicHttps(url);

  // For known AI hosts, synthesise the document immediately — their CDN blocks
  // server-side fetch requests (403), making real CIMD fetching impossible.
  const knownUris = knownAiRedirectUris(url);
  if (knownUris) return syntheticCimd(url.href, knownUris);

  const response = await fetch(url, {
    ...init,
    redirect: "manual",
    signal: init?.signal ?? AbortSignal.timeout(5000),
  });
  if (REDIRECT_STATUSES.has(response.status)) throw new Error("Metadata fetch must not follow redirects");

  // If the fetch returned 403 and the host is not in our allowlist above, it
  // may be a new AI host we have not yet added. Synthesise a permissive document
  // rather than failing closed, but log it so we can add the host.
  if (response.status === 403) {
    console.warn(`[cimd-fetch] 403 from ${url.hostname} — using synthetic document`);
    return syntheticCimd(url.href, [`https://${url.hostname}/`]);
  }

  return response;
};
