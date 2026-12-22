#!/usr/bin/env node
// Retrieval eval script for search_sales_policy.
//
// Calls the deployed Worker (or local dev server) with the questions in
// evals/retrieval.json and checks that each expected string appears in at
// least one returned passage. Prints a summary and exits with code 1 if
// any question fails.
//
// Prerequisites:
//   - Worker running: npm run dev  (or deployed via npm run deploy)
//   - Valid tokens for each company in EVAL_TOKEN_<SLUG> env vars
//     e.g. EVAL_TOKEN_ACME_CORP=eyJ... EVAL_TOKEN_BETA_INC=eyJ...
//     (get them from your MCP client's auth flow or wrangler secret list)
//
// Run:
//   npm run eval:retrieval

import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dir = dirname(fileURLToPath(import.meta.url));
const root  = join(__dir, "..");

// ── Load config ───────────────────────────────────────────────────────────────

const { tool, threshold, questions } = JSON.parse(
  readFileSync(join(root, "evals/retrieval.json"), "utf8"),
);

// ── Load environment ──────────────────────────────────────────────────────────

function loadEnvFile(path) {
  const vars = {};
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.+)/);
      if (m) vars[m[1]] = m[2].trim();
    }
  } catch { /* file may not exist */ }
  return vars;
}

const devVars = loadEnvFile(join(root, ".dev.vars"));
const evalVars = loadEnvFile(join(root, ".dev.vars.eval"));

const BASE_URL = process.env.EVAL_BASE_URL || devVars.EVAL_BASE_URL || evalVars.EVAL_BASE_URL ||
  "http://localhost:8787";

function tokenFor(company) {
  const key = `EVAL_TOKEN_${company.toUpperCase().replace(/-/g, "_")}`;
  return process.env[key] || devVars[key] || evalVars[key];
}

// ── MCP call helper ───────────────────────────────────────────────────────────

async function callTool(token, toolName, args) {
  const res = await fetch(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "accept": "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": toolName,
      "authorization": `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: {
        name: toolName, arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "eval-script", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${BASE_URL}/mcp`);
  const body = await res.json();
  return body.result;
}

// ── Run evals ─────────────────────────────────────────────────────────────────

let passed = 0, failed = 0, skipped = 0;
const failures = [];

console.log(`\nRetrieval eval: ${questions.length} questions against ${tool}\n`);
console.log(`Base URL: ${BASE_URL}\n`);

for (const q of questions) {
  const token = tokenFor(q.company);
  if (!token) {
    console.log(`  SKIP  [${q.id}] — no token for ${q.company}`);
    skipped++;
    continue;
  }

  let result;
  try {
    result = await callTool(token, tool, { query: q.query, limit: 5 });
  } catch (err) {
    console.log(`  ERROR [${q.id}] — ${err.message}`);
    failed++;
    failures.push({ id: q.id, reason: err.message });
    continue;
  }

  if (result.isError) {
    console.log(`  FAIL  [${q.id}] — tool error: ${result.content[0]?.text}`);
    failed++;
    failures.push({ id: q.id, reason: result.content[0]?.text });
    continue;
  }

  const sc = result.structuredContent;
  if (sc?.abstained) {
    console.log(`  FAIL  [${q.id}] — abstained (no passage above threshold ${threshold})`);
    failed++;
    failures.push({ id: q.id, reason: "abstained" });
    continue;
  }

  const allText = (sc?.results ?? []).map((r) => r.content).join(" ").toLowerCase();
  const missing = q.expect.filter((e) => !allText.includes(e.toLowerCase()));

  if (missing.length > 0) {
    console.log(`  FAIL  [${q.id}] — missing: ${missing.join(", ")}`);
    failed++;
    failures.push({ id: q.id, reason: `missing: ${missing.join(", ")}` });
  } else {
    console.log(`  PASS  [${q.id}]`);
    passed++;
  }
}

// ── Summary ───────────────────────────────────────────────────────────────────

console.log(`\n── Summary ───────────────────────────────────────────────────`);
console.log(`  Passed:  ${passed}`);
console.log(`  Failed:  ${failed}`);
console.log(`  Skipped: ${skipped} (tokens missing)`);
console.log(`  Total:   ${questions.length}`);

if (skipped === questions.length) {
  console.log("\n  ⚠ No tokens found. Add eval tokens to .dev.vars.eval:");
  console.log("    EVAL_TOKEN_ACME_CORP=<token>");
  console.log("    EVAL_TOKEN_BETA_INC=<token>");
  process.exit(0);
}

if (failures.length > 0) {
  console.log("\nFailing questions:");
  for (const f of failures) console.log(`  ${f.id}: ${f.reason}`);
  process.exit(1);
}

console.log("\nAll eval questions passed.");
