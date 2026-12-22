import postgres from "postgres";
import type { TenantContext } from "./tenant";

// Minimal env shape required by the router — both are present in every Worker request.
type RouterEnv = {
  HYPERDRIVE: { connectionString: string };
  SETTINGS_KV: KVNamespace;
  [key: string]: unknown; // allows looking up enterprise Hyperdrive bindings by name
};

type TierResult = { tier: "shared" | "enterprise"; hyperdriveBinding?: string };
type TenantRow = { tier: string; hyperdrive_binding: string | null };

// KV TTL: cache tier for 5 minutes. A tier change (e.g. upgrading a company
// to enterprise) takes effect within one TTL window without a deploy.
const TIER_TTL_SECONDS = 300;

// The KV key that holds the cached tier for an org.
// Exported so callers (e.g. update_company_settings) can invalidate it.
export function tierCacheKey(orgId: string): string {
  return `org:${orgId}:tier`;
}

// Resolve an organisation's isolation tier.
// First checks the SETTINGS_KV cache (org:<orgId>:tier); on a miss, queries the
// shared tenants table in Neon and writes the result back into the cache.
// Returns "shared" for any org that has no row in the tenants table.
export async function resolveTier(orgId: string, env: RouterEnv): Promise<TierResult> {
  const cacheKey = `org:${orgId}:tier`;

  const cached = await env.SETTINGS_KV.get(cacheKey);
  if (cached) {
    try {
      return JSON.parse(cached) as TierResult;
    } catch {
      // corrupted cache entry — fall through to database
    }
  }

  // Query the shared Neon database (using the shared HYPERDRIVE binding).
  const sql = postgres(env.HYPERDRIVE.connectionString, { max: 1, prepare: false });
  let result: TierResult = { tier: "shared" };
  try {
    const rows = await sql<TenantRow[]>`
      SELECT tier, hyperdrive_binding FROM tenants WHERE org_id = ${orgId}
    `;
    if (rows[0]) {
      result = {
        tier: rows[0].tier === "enterprise" ? "enterprise" : "shared",
        ...(rows[0].hyperdrive_binding ? { hyperdriveBinding: rows[0].hyperdrive_binding } : {}),
      };
    }
  } finally {
    await sql.end();
  }

  // Cache so subsequent requests in the same 5-minute window skip the DB call.
  await env.SETTINGS_KV.put(cacheKey, JSON.stringify(result), { expirationTtl: TIER_TTL_SECONDS });
  return result;
}

// Return the Neon connection string for this tenant.
// Shared tier  → default HYPERDRIVE binding (shared database, RLS enforced).
// Enterprise tier → dedicated Hyperdrive binding named by ctx.hyperdriveBinding.
//
// SECURITY: enterprise tenants MUST NOT fall back to the shared database.
// A missing binding means the Worker was deployed without the enterprise
// Hyperdrive config — a misconfiguration that must fail loudly, not silently
// serve another company's database.
export function connectionFor(ctx: TenantContext, env: RouterEnv): string {
  if (ctx.tier === "enterprise") {
    if (!ctx.hyperdriveBinding) {
      throw new Error(
        `Enterprise tenant "${ctx.orgId}" has no Hyperdrive binding configured. ` +
        `Add a hyperdrive_binding value in the tenants table.`,
      );
    }
    const binding = env[ctx.hyperdriveBinding] as { connectionString: string } | undefined;
    if (!binding?.connectionString) {
      throw new Error(
        `Enterprise tenant "${ctx.orgId}" binding "${ctx.hyperdriveBinding}" is not present ` +
        `in this Worker. Declare it in wrangler.jsonc and redeploy.`,
      );
    }
    return binding.connectionString;
  }
  return env.HYPERDRIVE.connectionString;
}
