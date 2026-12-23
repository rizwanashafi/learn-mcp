# Observability: Where to Look When Something Breaks

## 1. Cloudflare Workers Logs (structured)

Every MCP request logs one structured JSON line with `audit: true`.

Fields: `ts`, `org`, `user`, `role`, `method`, `tool`

**Where to find them:**
1. Cloudflare Dashboard → Workers & Pages → `learn-mcp-step-18`
2. Click **Logs** tab → enable **Workers Logs**
3. Filter: `audit = true` to see only tool-call events
4. Filter: `tool = "create_order"` to see one tool's calls
5. Filter: `org = "your-org-id"` to see one company's activity

**What is never logged:** passwords, JWTs, connection strings, full user personal data, note body content.

## 2. Cloudflare Workers Traces

Traces show the full path of one request across MCP → database → queues → workflows.

**Where to find them:**
1. Cloudflare Dashboard → Workers & Pages → `learn-mcp-step-18`
2. Click **Traces** tab
3. Each trace shows the fetch → handler → Hyperdrive → Neon path
4. Look for slow spans: a Hyperdrive span over 2 seconds means Neon pooling or sleeping branch

**Custom spans (added in step 17):**
- `db.forTenant` — wraps every Neon transaction
- `queue.send` — when a message is dispatched to `learn-mcp-step-18-orders`
- `workflow.start` — when a Cloudflare Workflow is triggered

## 3. Cloudflare Workers Metrics

**Where to find them:**
1. Cloudflare Dashboard → Workers & Pages → `learn-mcp-step-18`
2. Click **Metrics** tab
3. Watch: request count, error rate, CPU time (p99 spike = slow tool)

**Alert thresholds to set:**
- Error rate > 1 % over 5 min → alert
- CPU time p99 > 5 s → alert (a tool is probably hitting a cold Neon branch)

## 4. Neon Database Activity

**Where to find slow queries:**
1. Neon Console → your project → **Monitoring** tab
2. Filter by `step-18` branch
3. Look for queries missing an index or scanning full tables

## 5. Cloudflare Queue Dead-Letter Queue

Failed queue messages (after 3 retries) go to `learn-mcp-step-18-orders-dlq`.

**Where to find them:**
1. Cloudflare Dashboard → Workers & Pages → Queues
2. Find `learn-mcp-step-18-orders-dlq`
3. Click **Messages** to see failures with their payloads

## 6. Workflow Errors

Workflow step errors appear in traces and also in the `workflow_runs` table in Neon.

**Where to find them:**
1. Cloudflare Dashboard → Workflows → `learn-mcp-step-18-order-processor`
2. Each run shows its steps, retries and final status
3. Cross-reference with `workflow_runs` table: `SELECT * FROM workflow_runs WHERE status = 'failed' ORDER BY created_at DESC LIMIT 20`

## 7. Auth Errors (D1)

If users can't sign in, check the D1 database:
1. Cloudflare Dashboard → D1 → `learn-mcp-step-18-auth`
2. Check the `member` table for the user and org
3. Check the `session` table for expired sessions

## 8. Quick Diagnosis Checklist

| Symptom | First place to look |
|---------|---------------------|
| Tool not found by model | Evals — run `npm run evals` |
| Tool returns 401 | Audit log — check `org` and `user` fields |
| Tool returns 503 | Workers Logs — look for the error type |
| Order not saved | Queue DLQ + `workflow_runs` table |
| Slow tool call | Traces — look for Hyperdrive/Neon span duration |
| Cross-tenant data leak | Test suite — `npm test`, then check `[tenancy]` tests |
| Auth failure | D1 `member` table |
| Widget not rendering | Manual eval — open in Claude Desktop and inspect iframe console |
