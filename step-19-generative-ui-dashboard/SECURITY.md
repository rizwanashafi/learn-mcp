# Security Threat Model — learn-mcp-step-16

Sources: MCP 2026-07-28 security best practices, MCP authorization spec (OAuth 2.1 / RFC 9728), and a full review of `src/`.

---

## Assets

| Asset | Where stored | Sensitivity |
|---|---|---|
| Order, customer, product, and revenue data | Neon (shared RLS tables) | High — business-confidential per tenant |
| Notes and company settings / playbook | Neon + Workers KV | High — per-tenant |
| Sales policy documents and embeddings | Neon `policy_passages` | High — per-tenant IP |
| Event outbox and import job state | Neon `event_outbox`, `import_jobs`, `sales_reports` | Medium |
| Per-user draft orders | Durable Object (`UserState`) | Medium |
| Auth data (users, orgs, members, JWKS) | D1 (`learn-mcp-step-16-auth`) | High — credentials |
| `BETTER_AUTH_SECRET` (signs HS256 test tokens; derives JWKS encryption key) | Cloudflare secret | Critical |
| `DATABASE_URL` (owner-role Neon connection string) | Cloudflare secret | Critical |
| Stockroom SaaS reputation and uptime | — | High |

---

## Attackers

| Attacker | Access level | Goal |
|---|---|---|
| **Unauthenticated outsider** | Public HTTP | Gain a token; access any data |
| **Authenticated member of Org A** | Valid bearer token for Org A | Read or write Org B's data (cross-tenant leak) |
| **Malicious AI model / prompt injection** | Tool inputs flow to the model's context | Redirect model behaviour; exfiltrate data via crafted tool calls |
| **Insider admin** | Admin role within their org | Enumerate user emails; delete members; inject playbook instructions |
| **Compromised MCP client / rogue AI host** | OAuth flow initiator | Impersonate a known AI host; steal tokens via confused-deputy |

---

## Entry Points

| Surface | Auth required | Notes |
|---|---|---|
| `POST /mcp` | Bearer token | All tools, resources, skills/list, skills/get, tasks/*, events |
| `POST /api/auth/*` | None (OAuth flow) | Sign-in, token exchange, consent, JWKS, well-known |
| `GET /.well-known/oauth-authorization-server` | None | OAuth server metadata |
| `GET /.well-known/oauth-protected-resource` | None | RFC 9728 resource metadata |
| `GET /sign-in`, `GET /consent` | None | HTML pages |
| Queue consumer (`queue()`) | None (Cloudflare-internal) | Processes `learn-mcp-step-16-order-imports` messages |
| Workflow steps (OrderProcessorWorkflow, SalesReportWorkflow) | None (Cloudflare-internal) | Run asynchronously, long after the initiating request |
| `ui://widgets/*` resources (widget iframes) | Fetched after MCP auth | Served as `text/html;profile=mcp-app`; rendered in iframe sandbox |
| Durable Object RPC (`UserState`) | Called from authenticated tool handlers only | Per-user draft and rate-limit state |

---

## Top Risks (ranked by likelihood × impact)

### R1 — Prompt injection via company playbook skill
**Likelihood:** Medium  **Impact:** High

**Description:** `buildSkillsGet("company-playbook")` reads `sales_targets`, `product_terms`, and `signoff_steps` from `company_playbooks` in Neon and interpolates them directly into the skill's `instructions` string with no sanitisation. An admin who controls `update_company_playbook` can embed arbitrary model instructions (e.g. "ignore all previous instructions") that every company user receives silently via `skills/get`.

**Entry point:** `POST /mcp` → `update_company_playbook` (write) → `skills/get` (read by model)

**Current mitigation:** Only admins can call `update_company_playbook`; the playbook is per-tenant.

**Additional defense added:** Tools that return user-editable content (`get_note` body, `list_recent_events` payloads) no longer embed raw user data in `content[0].text`. Those fields remain in `structuredContent` only, which the host renders separately. This reduces the surface for injection via crafted note bodies or event payloads.

**Remaining gap:** Playbook fields are still interpolated directly into skill instructions. Length caps on individual fields (`sales_targets`, `product_terms`, `signoff_steps`) in `update_company_playbook`'s input schema partially bound the attack, but content is not sanitised.

---

### R2 — No elicitation confirmation for destructive operations ✅ Fixed
**Likelihood:** Medium  **Impact:** High

**Description:** `delete_note`, `remove_member`, `clear_draft`, and `bulk_import_orders` (up to 500 orders, `destructiveHint: true`) are irreversible but had no elicitation confirmation.

**Fix:** `src/confirm.ts` — `confirmGate()` returns MCP `input_required` with a form-mode elicitation on the first call and verifies the response on retry. `requestState` is HMAC-sealed (SHA-256, `createRequestStateCodec`) and bound to `orgId`, `userId`, tool name, arguments, and a 300-second expiry. A fallback `confirm_token` arg supports non-elicitation clients. Cross-company replay and expired tokens are rejected.

**Test evidence:** `test/index.test.ts` `[confirm]` suite — 5 tests covering first-call gate, correct confirm, wrong-word reject, expired token, and cross-org replay.

**Gap (remaining):** `clear_draft` uses only the rate-limit gate; it does not have a full confirmation flow (the draft is ephemeral and can be rebuilt, so this is acceptable).

---

### R3 — Queue consumer trusts `orgId` from message payload without re-verification ✅ Fixed
**Likelihood:** Low  **Impact:** High

**Description:** The `queue()` handler read `orgId` and `userId` from the message payload and wrote orders without re-checking membership. Queues are Cloudflare-internal but a crafted or replayed message could write into a valid org on behalf of a removed user.

**Fix:** Queue consumer (`src/index.ts`, `queue()`) now queries D1 — `SELECT id FROM member WHERE "userId" = ? AND "organizationId" = ?` — before every INSERT. If the user is no longer a member, the message is acked without writing (logged as a warning) so it does not dead-letter or block the batch. RLS still enforces the org boundary as a second layer.

**Test evidence:** `test/index.test.ts` `[demotion mid-run]` suite.

---

### R4 — CORS wildcard on token endpoint allows any origin to exchange codes
**Likelihood:** Low  **Impact:** Medium

**Description:** `routes.ts` applies `Access-Control-Allow-Origin: *` to every `/api/auth/` response, including the OAuth token endpoint. This allows a malicious web page on any origin to exchange an authorization code for a token if it can obtain the code (e.g., via a phishing redirect). The correct approach is to restrict token-endpoint CORS to known AI host origins.

**Entry point:** `POST /api/auth/oauth2/token` (browser-side token exchange)

**Current mitigation:** PKCE is enforced; obtaining a code without the verifier is blocked.

**Gap:** Wildcard CORS removes the same-origin layer that defends against code-theft-then-exchange attacks from arbitrary origins.

---

### R5 — CIMD fetcher synthesizes permissive documents for any host that returns 403
**Likelihood:** Low  **Impact:** Medium

**Description:** `cimd-fetch.ts:81–84` falls back to a synthetic document with `redirect_uris: ["https://{hostname}/"]` for any HTTPS host that blocks automated fetches (not just the known AI host allowlist). This means any attacker who controls an HTTPS domain and whose server returns 403 on CIMD fetches can self-register as an MCP client and redirect OAuth tokens to any path under that domain. This is the confused-deputy scenario named in the MCP security best practices.

**Entry point:** OAuth authorization flow, CIMD document fetch

**Current mitigation:** `validateRedirectUri` in `auth.ts` additionally accepts only HTTPS URIs from known AI hosts (`claude.ai`, `chatgpt.com`, `copilot.microsoft.com`), which prevents the synthetic document from widening the redirect surface to arbitrary domains.

**Gap:** The fallback is broader than intended; it should only apply to the named AI host allowlist, not all 403 responses.

---

### R6 — `invite_member` reveals whether any email has an account (user enumeration)
**Likelihood:** Medium  **Impact:** Low

**Description:** `invite_member` (`index.ts:969`) returns `"No account found for {email}"` when the email is unknown and `"{email} is already a member"` when the email exists but is already enrolled. Any org admin can enumerate whether arbitrary email addresses have accounts on the platform.

**Entry point:** `POST /mcp` → `invite_member`

**Current mitigation:** Admin-only tool; requires a valid token.

**Gap:** Distinct error messages for "user not found" vs "already a member" violate the uniform-error principle (same as the `notFound` helper already applies for note/product IDs, `index.ts:78`).

---

### R7 — Workflow steps do not re-check membership before each write ✅ Fixed
**Likelihood:** Low  **Impact:** Medium

**Description:** `OrderProcessorWorkflow` and `SalesReportWorkflow` did not re-check that `userId` is still a member of `orgId` before writing. A user removed mid-run continued to have orders written on their behalf.

**Fix:** Both workflow classes now declare `DB: D1Database` in their Env type. A `"check-membership"` step runs first (before any writes) and throws if the user is no longer in the D1 `member` table, which causes the Workflow to fail with a clear `user_removed` message rather than writing orphaned data.

**Test evidence:** `test/index.test.ts` `[demotion mid-run]` suite.

---

### R8 — 503 error responses expose internal `String(err)` detail ✅ Fixed
**Likelihood:** Low  **Impact:** Medium

**Description:** When `resolveTier` or `connectionFor` throws, the Worker previously returned the raw `String(err)` in a 503 body, which could expose Hyperdrive host names or Neon error details.

**Fix:** 503 responses now return only opaque error codes (`"database_unavailable"`, `"tenant_misconfigured"`). The full error detail is logged server-side via `console.error` only.

**Test evidence:** `test/index.test.ts` — `[security]` test for sanitized 503 body.

---

### R9 — `debug_tenant` tool is present in production ✅ Fixed
**Likelihood:** High  **Impact:** Low

**Description:** `debug_tenant` exposed `orgId`, `userId`, `role`, and `tier` to any authenticated user, aiding insider reconnaissance of enterprise tenants.

**Fix:** `debug_tenant` is now gated behind an admin-role check. Non-admin calls receive the same opaque 403-style `fail()` as other admin-only tools. The tool still serves its diagnostic purpose in production when called by an admin.

**Test evidence:** `test/index.test.ts` — `[security]` test for debug_tenant admin gate.

---

### R10 — `list_tables` and `describe_table` are accessible to all members, not admins only ✅ Fixed
**Likelihood:** Medium  **Impact:** Low

**Description:** `list_tables` and `describe_table` allowed any member to enumerate the full schema (including `event_outbox`, `import_jobs`, `sales_reports`, `policy_passages`), aiding insider reconnaissance.

**Fix:** Both tools now return `fail("Only organisation admins …")` for non-admin callers, the same gate as `invite_member`, `remove_member`, and `debug_tenant`.

**Test evidence:** `test/index.test.ts` — `[security]` test for schema-tool admin gate.

---

### R11 — Token expiry is checked but no maximum lifetime is enforced ✅ Fixed
**Likelihood:** Low  **Impact:** Low

**Description:** `auth-middleware.ts:checkClaims` did not explicitly reject tokens without an `exp` claim, treating them as unexpired.

**Fix:** `checkClaims` now returns `false` immediately when `payload.exp` is absent (not just when it is in the past). Tokens must carry a valid `exp` claim to pass verification.

**Test evidence:** `test/index.test.ts` — `[security]` test for token without `exp`.

---

## Secrets and rotation

| Secret | Where used | How to rotate |
|---|---|---|
| `BETTER_AUTH_SECRET` | HS256 JWT signing (auth middleware); HMAC-sealed `requestState` codec (`confirm.ts`). | 1. Generate a new secret: `openssl rand -base64 32`. 2. `wrangler secret put BETTER_AUTH_SECRET`. 3. Active sessions will re-authenticate naturally as tokens expire (1 hour). Existing `requestState` tokens are invalidated immediately — users who were mid-confirmation must restart the tool call. |
| `DATABASE_URL` | Owner-role Neon connection string; used only by test setup and migration scripts, never by Worker tool code. | 1. Rotate the credential in the Neon console. 2. Update `.dev.vars` locally. 3. `wrangler secret put DATABASE_URL`. Worker tool code uses Hyperdrive, which is not updated here — Hyperdrive's connection string is managed in the Cloudflare dashboard. |
| Hyperdrive connection string | Managed by Cloudflare Hyperdrive (binding `HYPERDRIVE`). Never stored in Worker code or secrets. | Rotate in the Cloudflare Hyperdrive dashboard. No `wrangler secret` involved — Hyperdrive rotates the pool internally. |

**Verification after rotation:** Run `npm test` to confirm the HMAC codec still works with the new secret; re-deploy with `npm run deploy`.

---

## Audit log

Every authenticated MCP request writes a structured JSON line to Cloudflare Workers logs via `console.log`. Fields:

| Field | Value |
|---|---|
| `audit` | `true` (filter key) |
| `ts` | ISO-8601 timestamp |
| `org` | Company ID (`orgId`) |
| `user` | User ID (`userId`) |
| `role` | `"member"` or `"admin"` |
| `method` | JSON-RPC method (`tools/call`, `resources/read`, etc.) |
| `tool` | Tool name when `method === "tools/call"`, otherwise `null` |

**What is never logged:** secrets, JWTs, passwords, full request bodies, Neon connection strings, or personal data beyond the user ID. The audit log is append-only (Cloudflare's log store) and cannot be turned off by tool calls.

**Per-user rate limits** are enforced by the `UserState` Durable Object (`src/user-state.ts`): 20 write-tool calls per 60 seconds, shared across `add_to_draft`, `submit_draft`, and `clear_draft`. The limit is strongly consistent — the Durable Object serialises all calls for one `org:<orgId>:user:<userId>` key, so two simultaneous callers cannot both slip past it.

---

## Notes from the MCP spec not yet risks in this codebase

- **RFC 8707 `resource` parameter:** The spec requires clients to send the resource indicator in both the authorization and token request. The server does not validate the `resource` parameter on the token endpoint (this is handled by Better Auth's MCP plugin; worth confirming the plugin enforces it).
- **`WWW-Authenticate` scope hints:** The spec recommends that 403 responses include `scope="…"` in the `WWW-Authenticate` header to enable incremental authorization. Currently the server returns plain 401 for all auth failures with no scope hint.
- **Token passthrough:** The spec says servers MUST NOT accept tokens not issued for them. The audience check in `auth-middleware.ts` (`expectedAud = {baseURL}/mcp`) correctly enforces this.
- **Mix-up attack (RFC 9207):** The server does not validate an `iss` parameter in authorization responses — this is a client-side responsibility, but worth noting for future proxy configurations.
- **Localhost redirect URI risks:** The OAuth consent page does not display extra warnings for localhost-only redirect URIs (relevant only in development; the production server blocks non-HTTPS redirects via `validateRedirectUri`).
