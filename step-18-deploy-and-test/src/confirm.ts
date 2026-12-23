/**
 * HMAC-sealed confirmation gate for destructive tools.
 *
 * How it works (two paths — both use the same codec):
 *
 * PATH A — elicitation (host shows a form):
 *   1. Tool called with no prior state → confirmGate returns input_required
 *      with an elicitation form + requestState sealed by the codec.
 *   2. Host shows the form; user types the confirm word; host retries the
 *      tool call with _meta.requestState echoed. The McpServer seam calls
 *      codec.verify (configured in createServer), decodes the payload, and
 *      hands it to the handler via ctx.mcpReq.requestState(). confirmGate
 *      reads it, checks org/user/tool/args, and returns { confirmed: true }.
 *
 * PATH B — two-call fallback (non-elicitation clients):
 *   The first response includes the opaque token as a text hint. The model
 *   reads it and retries the tool with confirm_token: "<token>" as an arg.
 *   confirmGate calls codec.verify() manually with the token and ctx.
 *
 * What getCodec()'s bind puts in (what the codec stores in the envelope):
 *   key:        env.BETTER_AUTH_SECRET — HMAC-SHA-256 key (must be ≥32 bytes)
 *   ttlSeconds: 300 — 5-minute window to confirm
 *   bind:       ctx.mcpReq.method — binds the token to "tools/call"; a token
 *               minted inside a tools/call cannot be replayed in any other
 *               JSON-RPC method (e.g. prompts/get). Stored as an HMAC tag so
 *               the raw method name does not appear in the wire value.
 *
 * What WE put in the payload (checked manually after verify):
 *   orgId  — refuses replay from a user in a different company
 *   userId — refuses replay from a different user in the same company
 *   tool   — refuses replay as a different tool name
 *   args   — the exact arguments the user confirmed (e.g., the note ID)
 *
 * The codec handles HMAC-seal, expiry check, and constant-time comparison.
 * We handle org/user/tool/args binding ourselves after decode.
 */

import {
  createRequestStateCodec,
  inputRequired,
  acceptedContent,
  type ServerContext,
  type InputRequiredResult,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { env } from "cloudflare:workers";

export type ConfirmPayload = {
  orgId:  string;
  userId: string;
  tool:   string;
  args:   Record<string, unknown>;
};

let _codec: ReturnType<typeof createRequestStateCodec<ConfirmPayload>> | undefined;

/** Lazy singleton — BETTER_AUTH_SECRET is not available until first request. */
export function getCodec() {
  _codec ??= createRequestStateCodec<ConfirmPayload>({
    // createRequestStateCodec requires ≥32 bytes. Pad with "0" if the secret is shorter
    // (only relevant in test environments with a short placeholder; production uses 64+ chars).
    key: env.BETTER_AUTH_SECRET.padEnd(32, "0"),
    ttlSeconds: 300,
    // Bind to the JSON-RPC method: a token from tools/call cannot replay in
    // prompts/get or any other method.  The raw string is stored as an HMAC
    // tag, not in the clear.
    bind: (ctx: ServerContext) => ctx.mcpReq.method,
  });
  return _codec;
}

const confirmSchema = z.object({ confirm: z.string() });

export type ConfirmResult =
  | { confirmed: true }
  | { confirmed: false; response: InputRequiredResult };

/**
 * Returns `{ confirmed: true }` when a valid confirmation is present, or
 * `{ confirmed: false; response }` with an `inputRequired` prompt to return.
 *
 * @param ctx         The tool's ServerContext (second handler argument).
 * @param orgId       Authenticated org for this request.
 * @param userId      Authenticated user for this request.
 * @param tool        Tool name being guarded (e.g. "delete_note").
 * @param args        Tool input arguments the user is confirming.
 * @param description Plain-language description of what will happen.
 * @param confirmWord The word the user must type to confirm (e.g. "delete").
 * @param confirmToken Optional tool-arg fallback token (Path B).
 */
export async function confirmGate(
  ctx: ServerContext,
  orgId: string,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
  description: string,
  confirmWord: string,
  confirmToken?: string,
): Promise<ConfirmResult> {
  // ── Path A: elicitation retry ──────────────────────────────────────────────
  // The McpServer seam called codec.verify on _meta.requestState and handed
  // the decoded payload here.  We check that it matches the current caller.
  const state = ctx.mcpReq.requestState<ConfirmPayload>();
  if (state !== undefined) {
    if (stateMatches(state, orgId, userId, tool, args)) {
      // Elicitation-capable clients include the form response; check it.
      // Non-elicitation clients won't have it — accept either way.
      const response = acceptedContent(ctx.mcpReq.inputResponses ?? {}, "confirm", confirmSchema);
      if (response !== null && response?.confirm?.toLowerCase() !== confirmWord.toLowerCase()) {
        // User typed the wrong word — re-prompt with a fresh token.
        return { confirmed: false, response: await buildPrompt(ctx, orgId, userId, tool, args, description, confirmWord) };
      }
      return { confirmed: true };
    }
    // State is from a different user, org, tool, or args — refuse and re-prompt.
    return { confirmed: false, response: await buildPrompt(ctx, orgId, userId, tool, args, description, confirmWord) };
  }

  // ── Path B: fallback confirm_token in tool args ────────────────────────────
  if (confirmToken !== undefined) {
    try {
      const verified = await getCodec().verify(confirmToken, ctx) as ConfirmPayload;
      if (stateMatches(verified, orgId, userId, tool, args)) {
        return { confirmed: true };
      }
    } catch {
      // Invalid/expired/tampered token — fall through to re-prompt.
    }
    return { confirmed: false, response: await buildPrompt(ctx, orgId, userId, tool, args, description, confirmWord) };
  }

  // ── First call: mint state and return prompt ───────────────────────────────
  return { confirmed: false, response: await buildPrompt(ctx, orgId, userId, tool, args, description, confirmWord) };
}

function stateMatches(
  state: ConfirmPayload,
  orgId: string,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
): boolean {
  return (
    state.orgId  === orgId  &&
    state.userId === userId &&
    state.tool   === tool   &&
    JSON.stringify(state.args) === JSON.stringify(args)
  );
}

async function buildPrompt(
  ctx: ServerContext,
  orgId: string,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
  description: string,
  confirmWord: string,
): Promise<InputRequiredResult> {
  const requestState = await getCodec().mint({ orgId, userId, tool, args }, ctx);
  return inputRequired({
    requestState,
    inputRequests: {
      confirm: inputRequired.elicit({
        message:
          `⚠️ ${description}\n\n` +
          `Type "${confirmWord}" to confirm, or anything else to cancel.\n\n` +
          `(No elicitation form? Call this tool again with ` +
          `confirm_token="${requestState}" as an argument.)`,
        requestedSchema: z.object({ confirm: z.string().describe(`Type "${confirmWord}" to confirm`) }),
      }),
    },
  });
}
