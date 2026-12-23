export type { TenantContext } from "./tenant";
// RequestContext kept as an alias so existing imports continue to compile.
export type RequestContext = import("./tenant").TenantContext;

type MaybeAuthEnv = { BETTER_AUTH_SECRET: string; BETTER_AUTH_URL: string; DB: D1Database };
type VerifyOk = { ok: true; context: import("./tenant").TenantContext };
type VerifyFail = { ok: false; response: Response };

function unauthorized(detail: string, resourceMetadataUrl: string): VerifyFail {
  return {
    ok: false,
    response: new Response(JSON.stringify({ error: "unauthorized", detail }), {
      status: 401,
      headers: {
        "content-type": "application/json",
        // RFC 6750 §3: include realm plus the discovery URL so clients can
        // find the authorization server without prior configuration.
        "www-authenticate": `Bearer realm="Stockroom", resource_metadata="${resourceMetadataUrl}"`,
      },
    }),
  };
}

function b64urlDecode(s: string): Uint8Array {
  return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}

type JwtPayload = {
  sub?: string;
  iss?: string;
  aud?: string | string[];
  exp?: number;
  org_id?: string;
};

function checkClaims(payload: JwtPayload, expectedIss: string, expectedAud: string): boolean {
  // Reject tokens with no expiry — we never issue them, so absent exp is a red flag (R11).
  if (payload.exp === undefined) return false;
  if (Math.floor(Date.now() / 1000) >= payload.exp) return false;
  if (payload.iss !== expectedIss) return false;
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  return aud.includes(expectedAud);
}

function parsePayload(parts: string[]): JwtPayload | null {
  try {
    return JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1]!)));
  } catch {
    return null;
  }
}

// Better Auth auto-generates EdDSA (Ed25519) JWKS and signs OAuth access tokens
// with them. The JWT header carries alg:"EdDSA"; the public key lives in D1.
async function verifyEdDsaJwt(
  token: string,
  db: D1Database,
  expectedIss: string,
  expectedAud: string,
): Promise<JwtPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  let header: { alg?: string; kid?: string };
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0]!)));
  } catch {
    return null;
  }
  if (header.alg !== "EdDSA") return null;

  // Look up the signing key: by kid if the header carries one, otherwise the
  // first EdDSA key in the table (there is usually exactly one).
  const row = header.kid
    ? await db.prepare('SELECT "publicKey" FROM jwks WHERE id = ?').bind(header.kid).first<{ publicKey: string }>()
    : await db.prepare('SELECT "publicKey" FROM jwks WHERE alg = ? LIMIT 1').bind("EdDSA").first<{ publicKey: string }>();
  if (!row) return null;

  let jwk: JsonWebKey;
  try {
    jwk = JSON.parse(row.publicKey) as JsonWebKey;
  } catch {
    return null;
  }

  // Web Crypto uses "Ed25519" as the algorithm name; JOSE uses "EdDSA".
  const cryptoKey = await crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["verify"]);
  const valid = await crypto.subtle.verify(
    "Ed25519",
    cryptoKey,
    b64urlDecode(parts[2]!),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) return null;

  const payload = parsePayload(parts);
  if (!payload || !checkClaims(payload, expectedIss, expectedAud)) return null;
  return payload;
}

// HS256 path used by the test suite (makeTestToken signs with the app secret).
async function verifyHs256Jwt(
  token: string,
  secret: string,
  expectedIss: string,
  expectedAud: string,
): Promise<JwtPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  let header: { alg?: string };
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0]!)));
  } catch {
    return null;
  }
  if (header.alg !== "HS256") return null;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    b64urlDecode(parts[2]!),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) return null;

  const payload = parsePayload(parts);
  if (!payload || !checkClaims(payload, expectedIss, expectedAud)) return null;
  return payload;
}

export async function verifyRequest(
  request: Request,
  env: MaybeAuthEnv,
): Promise<VerifyOk | VerifyFail> {
  const baseURL = env.BETTER_AUTH_URL.replace(/\/$/, "");
  const resourceMetadataUrl = `${baseURL}/.well-known/oauth-protected-resource`;

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return unauthorized("Missing bearer token", resourceMetadataUrl);
  }

  const token = authHeader.slice("Bearer ".length).trim();
  const expectedIss = `${baseURL}/api/auth`;
  const expectedAud = `${baseURL}/mcp`;

  // Try EdDSA first (production Better Auth tokens use auto-generated JWKS),
  // then HS256 (test tokens signed with BETTER_AUTH_SECRET).
  const payload =
    (await verifyEdDsaJwt(token, env.DB, expectedIss, expectedAud)) ??
    (await verifyHs256Jwt(token, env.BETTER_AUTH_SECRET, expectedIss, expectedAud));

  if (!payload?.sub || !payload?.org_id) {
    return unauthorized("Invalid or expired token", resourceMetadataUrl);
  }

  // Look up the role fresh on every request so a demotion or removal takes
  // effect on the next call, not at token expiry.
  const member = await env.DB
    .prepare('SELECT role FROM member WHERE "userId" = ? AND "organizationId" = ?')
    .bind(payload.sub, payload.org_id)
    .first<{ role: string }>();

  if (!member) {
    return unauthorized("No active membership for this organization", resourceMetadataUrl);
  }

  // tier defaults to "shared"; the tenant router (prompt 4) overrides this
  // by looking up the tenants table once the shared connection is available.
  return {
    ok: true,
    context: { userId: payload.sub, orgId: payload.org_id, role: member.role, tier: "shared" as const },
  };
}
