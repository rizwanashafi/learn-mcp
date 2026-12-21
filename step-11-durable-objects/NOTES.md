# Step 11: Durable Objects — Notes

## Live server URL

https://learn-mcp-step-11.rizwanashafi.workers.dev/mcp

## What I built

Added per-user draft order state using a Cloudflare Durable Object (`UserState`).
Each user gets their own isolated `UserState` instance named `org:<orgId>:user:<userId>`,
ensuring tenant isolation at the object level.

### New tools

| Tool | Description |
|---|---|
| `add_to_draft` | Add a product (by product_id and quantity) to the user's draft order |
| `view_draft` | Show the current draft: items, quantities, unit prices, and total |
| `clear_draft` | Discard all items from the draft |
| `submit_draft` | Place the draft as a real order in Neon, then clear the draft |

### Durable Object design

- One `UserState` per user, named with the tenant helper
- Draft order persisted to DO storage (survives Worker restarts)
- Rate limit: 20 write calls per minute per user, enforced inside the DO
- Alarm: auto-clears stale draft after 24 hours

## Resources

- Cloudflare Durable Objects: https://developers.cloudflare.com/durable-objects/
- Durable Object storage: https://developers.cloudflare.com/durable-objects/api/transactional-storage-api/

## Reflection

The hardest part was understanding that the free plan requires `new_sqlite_classes`
(not `new_classes`) in the Wrangler migration config — the error code 10097 pointed
straight to it. The DO alarm for 24-hour draft TTL is a clean pattern for preventing
stale state from accumulating without any external scheduler.
