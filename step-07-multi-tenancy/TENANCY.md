# Tenancy Decision Record — Step 07

## The three isolation models

### 1. Shared schema with row-level security (pool)

Every tenant's rows live in the same tables, distinguished by an `org_id` column.
PostgreSQL row-level security (RLS) enforces the boundary: a session-level GUC
(`app.tenant_id`) is set at the start of every transaction, and a policy on
each table restricts every read and write to rows whose `org_id` matches that
setting. The connector role (`stockroom_connector`) carries `NOBYPASSRLS`, so
no code path can skip the guard. If `app.tenant_id` is not set, the GUC returns
`NULL`, and `org_id = NULL` is never true in SQL — the system fails closed.

| Dimension | Assessment |
|---|---|
| Isolation | Strong within Postgres if RLS is configured correctly; a misconfigured policy or a `BYPASSRLS` role is a silent data leak |
| Cost | Very low — one compute, one database, one Hyperdrive config |
| Migrations | Simple — one `ALTER TABLE` or index change touches every tenant at once |
| Noisy neighbours | Yes — a heavy tenant's queries share one compute and one connection pool |
| Backups | One backup covers all tenants; per-tenant PITR is not possible |
| Compliance | Acceptable for most SMB customers; harder to satisfy strict data-residency or audit-isolation requirements as the tenant count grows |
| Operational complexity | Low |

**When to use:** the default for small distributors, SMBs, and any customer who does not have contractual or regulatory requirements for data isolation.

---

### 2. Schema per tenant (bridge)

Each tenant gets its own PostgreSQL schema (`tenant_<orgId>.customers`, etc.),
all inside a single Neon database. Access is restricted by `search_path`.

| Dimension | Assessment |
|---|---|
| Isolation | Better logical isolation than shared tables, but still the same compute and WAL stream |
| Cost | Low — still one database |
| Migrations | Painful — a schema change must be applied to every tenant schema; a failed migration may leave schemas at different versions |
| Noisy neighbours | Same as shared schema |
| Backups | Still one backup file; per-tenant restore requires filtering |
| Compliance | No benefit over shared schema for data-residency; slightly easier per-tenant audit queries |
| Operational complexity | High — no meaningful benefit over shared schema, adds schema-management complexity |

**Verdict:** Neon's own guide says to avoid this unless the team already has experience with it. It delivers no meaningful isolation benefit over shared RLS while adding migration complexity. **Not chosen for Stockroom.**

---

### 3. Database per tenant / Neon project per tenant (silo)

Each enterprise tenant gets its own Neon database (or Neon project), its own
compute, and its own Hyperdrive config pointing at a `stockroom_connector` role
on that database. The same three migrations are applied to every database.

| Dimension | Assessment |
|---|---|
| Isolation | Complete — data never shares storage, WAL, or compute with another tenant |
| Cost | Higher — each database has its own compute; idle projects approach $0 on Neon's scale-to-zero, so cost scales with active use |
| Migrations | Each database must be migrated individually; a migration script must loop over every tenant database |
| Noisy neighbours | None — each tenant has its own compute |
| Backups | Each database can be backed up and restored independently (per-tenant PITR) |
| Compliance | Meets strict data-residency and audit-isolation requirements; each project can be in a chosen region |
| Operational complexity | Higher — requires a Hyperdrive config per enterprise tenant, a catalog of tenant databases, and a migration runner that iterates every database |

**When to use:** enterprise customers who require contractual data isolation, regional compliance, or independent PITR.

---

## Decision

> **Shared schema with RLS for all shared-tier tenants; a dedicated Neon database for each enterprise-tier tenant.**

This matches Neon's own recommendation (shared RLS as a reasonable default; project-per-user where compliance demands it) and Stockroom's situation: most small distributors can share a database, while the one large retailer who insists on its own database and its own sign-in gets a dedicated silo.

The Worker and all tools are unaware of which tier a company uses. The
**tenant router** (added in this step) resolves the right database connection
from the company's tier before any tool handler runs. Tools call `forTenant`
the same way regardless of tier.

---

## Every place this server touches company data

### Neon (business records)

All twelve tools and the `note` resource use `forTenant`, which opens a
transaction, calls `set_config('app.tenant_id', orgId, true)`, and runs the
query inside that transaction. The GUC resets at transaction end.

| Surface | File | How `orgId` reaches it |
|---|---|---|
| `list_notes` | `src/index.ts:76` | closure from `createServer({ orgId })` → `forTenant(conn, orgId, …)` |
| `get_note` | `src/index.ts:112` | same |
| `create_note` | `src/index.ts:139` | same |
| `delete_note` | `src/index.ts:161` | same |
| `list_tables` | `src/index.ts:185` | same (reads `information_schema` — no `org_id` column, but the connection itself is org-scoped via RLS) |
| `describe_table` | `src/index.ts:210` | same |
| `describe_schema` | `src/index.ts:249` | same |
| `answer_business_question` | `src/index.ts:326` | same — all seven query branches filter `WHERE … org_id = ${orgId}` as well as relying on RLS |
| `compare_designs` | `src/index.ts:472` | same |
| `list_orders` | `src/index.ts:539` | same |
| `get_sales_summary` | `src/index.ts:595` | same |
| `create_order` | `src/index.ts:670` | same — transactional, inserts carry `orgId` explicitly |
| `note` resource (list + read) | `src/index.ts:718` | same |
| `summarize_notes` prompt | `src/index.ts:749` | no DB call — returns a prompt template; the tool calls the prompt triggers will make carry the tenant context |

### D1 (auth records)

The auth middleware (`src/auth-middleware.ts:167`) queries D1 on every request:
```sql
SELECT role FROM member WHERE userId = ? AND organizationId = ?
```
`organizationId` is `payload.org_id` from the verified JWT. No tool writes to D1; all membership writes go through Better Auth's own endpoints.

**Step 07 adds:** `invite_member` and `remove_member` write through Better Auth's database adapter inside a tenant-context check. The caller's `orgId` from the token determines which organization is affected. No tool accepts an `orgId` as input.

### Workers KV (settings cache — new in step 07)

Per-company settings are cached in KV under a tenant-scoped key:
`org:<orgId>:settings`. The `SETTINGS_KV` binding is wired in `wrangler.jsonc`.
Every read and write must use the helper `tenantKey(ctx, "settings")` so two
companies can never share an entry.

**Plan:** a `tenantKey(ctx: TenantContext, ...parts: string[]): string` helper
returns `org:${ctx.orgId}:${parts.join(":")}`. The helper is the only place
that constructs KV keys; no tool builds a key by hand.

### Logs and traces

No explicit logging exists in the current code. When observability is added
(step 17), every log line and trace span must carry `orgId` as a structured
field. It must never appear in a free-text message where it could be confused
with another tenant's ID or leak into a shared log stream.

---

## Plan: how every surface gets the tenant context in step 07

1. **`src/tenant.ts` (new)** — exports:
   - `TenantContext` type: `{ orgId: string; userId: string; role: string; tier: "shared" | "enterprise" }`
   - `tenantKey(ctx, ...parts)` — builds `org:<orgId>:<parts>` KV keys
   - `tenantObjectName(ctx)` — builds `org:<orgId>:user:<userId>` for Durable Objects
   - `TenantEnvelope` type — `{ orgId: string; userId: string; requestId: string }` for queue messages, Workflow params, tasks and events

2. **`src/tenant-router.ts` (new)** — a single function `connectionFor(ctx: TenantContext, env: Env): string` that returns the right Hyperdrive connection string: shared Hyperdrive for `tier === "shared"`, the enterprise Hyperdrive binding for `tier === "enterprise"`. Tools call `forTenant(connectionFor(ctx, env), ctx.orgId, fn)` and never know which tier they are on.

3. **`src/auth-middleware.ts`** — extended to resolve `tier` from a `tenants` table in the shared database (or a KV cache), so `verifyRequest` returns a full `TenantContext`.

4. **`src/index.ts`** — `createServer` receives `TenantContext` (not just `{ userId, orgId }`). Every `forTenant` call is replaced with `forTenant(connectionFor(ctx, env), ctx.orgId, fn)`.

5. **New tools** — `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member` — all receive `ctx` from the closure; none accepts `orgId` as input.

6. **KV reads/writes** — all use `tenantKey(ctx, …)`. The `update_company_settings` tool clears `tenantKey(ctx, "settings")` after writing.

7. **`test/tenancy/`** — a cross-tenant suite with two companies (one shared, one dedicated). Every attempt to reach company B's data from company A's token must fail.
