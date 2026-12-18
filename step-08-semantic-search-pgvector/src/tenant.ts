// Tenant context resolved once per request by verifyRequest.
// Every tool, resource, and prompt handler receives this via createServer's closure.
export type TenantContext = {
  userId: string;
  orgId: string;
  role: string;
  // "shared" = shared Neon database with RLS; "enterprise" = dedicated Neon database.
  // Resolved from the tenants table by resolveTier (tenant-router.ts).
  // Tools never branch on tier — they call connectionFor(ctx, env) instead.
  tier: "shared" | "enterprise";
  // Name of the Hyperdrive binding to use for enterprise tenants, e.g. "HYPERDRIVE_ACME".
  // Undefined for shared tenants (they use the default HYPERDRIVE binding).
  hyperdriveBinding?: string;
};

// Build a namespaced Workers KV key for a tenant.
// All KV reads and writes must use this helper so two companies never share a key.
export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
  return `org:${ctx.orgId}:${parts.join(":")}`;
}

// Build the Durable Object instance name for a per-user object (step 11+).
export function tenantObjectName(ctx: TenantContext): string {
  return `org:${ctx.orgId}:user:${ctx.userId}`;
}

// Envelope carried by every queue message, Workflow param, task and event (step 12+).
// The handler re-checks membership and role from the envelope before each write,
// because the user may have been removed or demoted since the work was enqueued.
export type TenantEnvelope = {
  orgId: string;
  userId: string;
  requestId: string;
};
