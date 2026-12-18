# Step 10 Notes

## Live server
https://learn-mcp-step-10.rizwanashafi.workers.dev/mcp

## What I built
- **Shared skill** (`monthly-sales-review`): step-by-step guide to preparing a Stockroom monthly
  sales review — queries orders, opens the sales chart widget, compares against target, flags
  slow-moving products.
- **Per-company skill** (`company-playbook`): built at request time from the company's own
  settings in Neon (sales targets, product terms, sign-off steps). Served only to that company's
  users with `cacheScope: "private"`.
- **`update_company_playbook` tool**: admin-only tool to store/update a company's playbook settings
  in the new `company_playbooks` Neon table.
- **Skills handled at HTTP level**: the MCP SDK v2 `setRequestHandler` does not accept extension
  method strings (`skills/list`, `skills/get`), so the fetch handler intercepts those JSON-RPC
  requests before the SDK sees them and returns the response directly.

## Resources provisioned
- D1: `learn-mcp-step-10-auth` (ac42406f-dd5e-4144-8ed8-0609cbc3cc2f)
- KV: eb6b737e5d3342008574a61c5b1b3187
- Hyperdrive: d38f29daeeb8420884596da008dd4b6a (step-10 Neon branch)
- Neon branch: step-10 (from step-09)
- Migration: migrations/neon/0007_skills.sql (company_playbooks table)

## Tests
55/56 passing (1 Miniflare AI embedding error — expected in test environment)

## What was hard
Registering Skills over MCP extension methods with the MCP SDK v2. The SDK's
`setRequestHandler` only accepts known `RequestMethod` values from its type union, so
`skills/list` and `skills/get` cause TypeScript errors. The fix was to intercept at the HTTP
level in the Worker's `fetch` handler before the SDK processes the request — which also
demonstrates how MCP protocol extensions work at the JSON-RPC layer.

## Reflection
Skills are a powerful way to ship know-how alongside tools, versioned together on the server.
The per-company skill pattern is something only an authenticated server can do — a plugin
installed in the client can't know which company is calling. The hardest part was understanding
how extension methods sit outside the SDK's known method set and need to be handled at the
transport level.
