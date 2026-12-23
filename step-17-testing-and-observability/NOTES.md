# Step 17 Notes

## Live server URL

`https://learn-mcp-step-17.rizwanashafi.workers.dev/mcp`

## Architecture check violation output

The following failure was produced when a postgres import was added to `src/index.ts`
to prove `scripts/check-architecture.sh` enforces boundary B1:

```
B1: Only db.ts and tenant-router.ts may import 'postgres'
  FAIL — postgres imported outside db.ts:
    src/index.ts:2:import postgres from "postgres"; // intentional test
```

The violation was removed before committing. The check exits 1, naming the rule, file and line.

## What was built

- `ARCHITECTURE.md` — 5 boundaries (B1–B5) with allowed/forbidden module lists
- `scripts/check-architecture.sh` — checks B1, B2, B4, B5 with grep; fails on any violation
- `evals/prompts.json` — 30 realistic prompts across read, write, task and admin categories
- `evals/run-evals.mjs` — eval runner: choice-only mode (reads tools/list, checks Claude's choice)
  and run-tools mode (skips write prompts, attaches MCP server via connector)
- `OBSERVABILITY.md` — where to look when something breaks (logs, traces, metrics, DLQ, D1)
- `.github/workflows/ci.yml` — typecheck + tests + architecture check on every push
- Enhanced audit log: now also logs `tool_complete` with `duration_ms` after each tool call

## Structured logging

Every tools/call now produces two log lines in Cloudflare Workers Logs:

1. **Request start** (`audit: true`) — `ts`, `org`, `user`, `role`, `method`, `tool`
2. **Tool complete** (`audit: true, type: "tool_complete"`) — adds `duration_ms`, `status`

Filter in the Cloudflare dashboard: `audit = true AND type = "tool_complete"` to see all tool durations.

## Tests

- 76/76 tests passing (baseline from step 16, carried forward)
- Architecture check: all 4 boundaries pass

## Practice questions

(To fill in after answering without AI)
Practice: 1 B, 2 C, 3 B, 4 D, 5 A, 6 D, 7 C, 8 A, 9 B, 10 D, 11 C, 12 A, 13 _, 14 _, 15 _

## Reflection

- **What I learned:** How to write architecture boundaries as runnable checks, and how the check
  catches a violation immediately — without it, a coding agent's postgres import would go unnoticed.
- **What was hard:** The eval set needs realistic prompts where the expected tool is unambiguous.
  Ambiguous prompts (e.g. "what's new?") would confuse the model in a way that's hard to attribute
  to tool descriptions vs. prompt quality.
- **What I'll explore next on my own:** Setting up the eval runner against the live server and
  measuring which tools the model most often gets wrong, then improving those descriptions.
