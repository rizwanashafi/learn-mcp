# Step 07: Multi-Tenancy — Notes

Live `/mcp` URL: https://learn-mcp-step-07.rizwanashafi.workers.dev/mcp

## What I built

- Tenant module: `TenantContext`, `tenantKey`, `tenantObjectName`, `TenantEnvelope`
- Tenant router: `resolveTier` reads from Neon and caches the result in KV for 5 minutes; `connectionFor` picks the right database connection based on the company's tier
- Security fix: enterprise tenants always use their own dedicated database — if the binding is missing the server returns 503 instead of silently using the shared database
- Four company-management tools: `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member`
- 52 tests passing across 3 test files

## Isolation model decision

Shared Neon database with row-level security for most companies (SMB tier). Dedicated Neon database behind its own Hyperdrive binding for enterprise companies. See TENANCY.md for the full comparison.

## Reflection

**What I learned:**
Multi-tenancy is not just about filtering data by company ID. It means every part of the system — the database connection, KV keys, Durable Object names, queue messages — must carry the company identity from the moment a request arrives to the moment work finishes. The tenant module makes this a single responsibility instead of something every tool has to remember.

**What was hard and how I got past it:**
The hardest part was the enterprise security bug where a missing Hyperdrive binding would silently fall back to the shared database, leaking data across tiers. I found it by thinking about what happens when configuration is wrong rather than when it is correct. The fix was to make `connectionFor` throw instead of falling back, and catch that throw in the fetch handler to return a clear 503.

**What I will learn next on my own:**
I want to understand how pgvector works inside Neon and how bge-m3 embeddings are generated on Workers AI, so I am ready for step 08.
