# Step 16 Notes

## Live server URL

`https://learn-mcp-step-16.rizwanashafi.workers.dev/mcp`

## What I built

Security hardening on top of the step-15 server:

- **Elicitation confirmation gate** (`src/confirm.ts`): HMAC-sealed `requestState` using `createRequestStateCodec` from MCP SDK v2. Guards `delete_note`, `remove_member`, and `bulk_import_orders`. Two-call fallback for clients without elicitation.
- **Background membership re-checks**: Queue consumer queries D1 before every INSERT; `OrderProcessorWorkflow` and `SalesReportWorkflow` add a `"check-membership"` step as step 1.
- **Injection defense**: `get_note` body and `list_recent_events` payloads moved out of `content[0].text` and into `structuredContent` only.
- **Input schema hardening**: `user_id` in `remove_member` now requires UUID format.
- **Audit log**: Structured `console.log` per authenticated MCP request (org, user, role, method, tool — never secrets).
- **Secret rotation docs**: SECURITY.md documents all secrets and rotation steps.
- **Admin gates**: `debug_tenant`, `list_tables`, `describe_table` require admin role.
- **Error sanitization**: 503 errors no longer include internal error messages.
- **Token validation**: Missing `exp` claim in JWT is rejected.

## Test results

76 tests pass (3 test files). 92 warnings from miniflare remote bindings are benign.

## Screenshots

- `claude.png`: confirmation form shown for `delete_note`
- `chatgpt.png`: confirmation via `confirm_token` fallback

## Reflection

The hardest part was understanding the two-round-trip elicitation flow in MCP SDK v2 — the `requestState` lives at the top level of the result, not inside `inputRequests`. The HMAC-sealed confirmation gate prevents cross-company replay attacks by binding the token to `orgId`, `userId`, tool name, and arguments. The authority-at-runtime rule (re-checking membership in background workers before each consequential write) is subtle but critical — a user removed from an org should not have jobs they started continue acting on their behalf.
