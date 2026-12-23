# Architecture: Stockroom MCP Server (step-18)

This document records the boundaries every change to the server must respect.
When a coding agent proposes a change, it checks this file first.
Any change that crosses a boundary needs a separate rule update reviewed on its own,
so the boundary change and the code change are never in the same commit.

## Boundaries

### B1 — Only `db.ts` opens a Neon transaction and sets the tenant

`forTenant()` in `src/db.ts` is the only function that calls `postgres()`,
opens a transaction, and runs `set_config('app.tenant_id', ...)`.
No tool, resource, widget, queue consumer, or workflow handler may import
`postgres` or call `set_config` directly.

Allowed: `src/db.ts`, `src/tenant-router.ts` (uses postgres for tenant-tier lookups only, never business queries)
Forbidden: all other `src/**/*.ts` files

### B2 — Only the tenant helpers build KV keys and Durable Object names

`tenantKey()` and `tenantObjectName()` in `src/tenant.ts` are the only
places that concatenate the `org:` prefix with an org ID.
No other file may build a KV key or Durable Object name from an org or user ID.

Allowed: `src/tenant.ts`
Forbidden: all other `src/**/*.ts` files

### B3 — Secrets come from `env` only via `auth-middleware.ts`, `auth.ts`, and `index.ts`

Tool handlers and DB helpers receive a `TenantContext`, not `env` directly.
The only files that may read secrets from `env` are:
- `src/auth-middleware.ts` (token verification)
- `src/auth.ts` (Better Auth setup)
- `src/index.ts` (top-level fetch handler, creates auth and passes `env` to `createMcpHandler`)
- `src/confirm.ts` (reads `BETTER_AUTH_SECRET` for HMAC key)
- `src/tenant-router.ts` (reads Hyperdrive bindings by name)
- `src/db.ts` (called with a resolved connection string, not env directly)

No other file may access `env.BETTER_AUTH_SECRET`, `env.DATABASE_URL`, or other secrets.

### B4 — Tool input schemas never include `orgId` or `userId`

The company and user are always taken from the verified token in `TenantContext`.
No `z.object()` schema used as `inputSchema` for a tool may contain a field
named `orgId`, `userId`, `org_id`, or `user_id` that the caller supplies.

The `remove_member` tool is the allowed exception: it takes a `user_id` for the
*target* member to remove, not for the *calling* user. The rule still holds:
the calling user's identity is always from the token, never from the input.

### B5 — Widgets never make direct database calls

Widget handlers (`.tsx` files and their generated `.ts` counterparts)
are React components served as `ui://` resources.
They must never import `postgres`, `db.ts`, or any binding from `env`.
Data flows to widgets only through tool call results.

Allowed: `src/widgets/**`
Forbidden imports in widgets: `postgres`, `../db`, `../tenant-router`

## What the check cannot catch

- Semantic violations (a tool that uses the database by calling another tool
  that calls `forTenant`) — only a code review can catch these.
- Runtime secrets leaked through logging — the audit log check is in the code,
  not the architecture check.
- Cross-tenant data leaks in SQL queries — covered by RLS in Neon and the
  cross-tenant tests in `test/index.test.ts`.
- Changes to `ARCHITECTURE.md` itself — a human must review rule changes.
