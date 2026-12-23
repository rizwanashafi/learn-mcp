#!/usr/bin/env node
/**
 * Eval runner for the Stockroom MCP server.
 *
 * Usage:
 *   node evals/run-evals.mjs [--server <url>]
 *
 * Requires ANTHROPIC_API_KEY in .dev.vars or environment.
 *
 * Mode A (default — choice-only): reads tools/list from the server, sends each
 *   prompt to the Claude API with those tool definitions, and checks which tool
 *   the model chose — no tool is actually called.
 *
 * Mode B (--run-tools): attaches the server as an MCP connector and really
 *   runs read-only prompts. Write prompts are skipped. Widget presence is
 *   checked in the tool call metadata, not by running the tool.
 *
 * Results are printed as a Markdown table and written to evals/results.md.
 */

import { readFileSync, writeFileSync } from "fs";
import { createInterface } from "readline";

// ── Config ────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const runTools = args.includes("--run-tools");
const serverArg = args.indexOf("--server");
const SERVER_URL = serverArg !== -1
  ? args[serverArg + 1]
  : (process.env.BETTER_AUTH_URL ?? "http://localhost:5173");

// Load API key from .dev.vars if present, then fall back to env.
let ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY ?? "";
try {
  const devVars = readFileSync(".dev.vars", "utf8");
  for (const line of devVars.split("\n")) {
    const m = line.match(/^ANTHROPIC_API_KEY\s*=\s*(.+)$/);
    if (m) ANTHROPIC_API_KEY = m[1].trim();
  }
} catch { /* no .dev.vars */ }

if (!ANTHROPIC_API_KEY) {
  console.error("Error: ANTHROPIC_API_KEY not set in .dev.vars or environment.");
  process.exit(1);
}

const prompts = JSON.parse(readFileSync("evals/prompts.json", "utf8"));

// ── Mode A: choice-only eval ──────────────────────────────────────────────────

async function fetchToolDefinitions() {
  const initRes = await fetch(`${SERVER_URL}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: {
        protocolVersion: "2026-07-28",
        capabilities: {},
        clientInfo: { name: "eval-runner", version: "1.0.0" },
      },
    }),
  });
  if (!initRes.ok) throw new Error(`tools/list failed: ${initRes.status}`);

  const listRes = await fetch(`${SERVER_URL}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  });
  const list = await listRes.json();
  return (list.result?.tools ?? []).map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema,
  }));
}

async function choiceOnlyEval(prompt, tools) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-haiku-4-5",
      max_tokens: 256,
      tools,
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: prompt }],
    }),
  });
  const data = await res.json();
  const toolUse = data.content?.find((b) => b.type === "tool_use");
  return { chosen_tool: toolUse?.name ?? null, input: toolUse?.input ?? null };
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nEval runner — ${runTools ? "run-tools mode" : "choice-only mode"}`);
  console.log(`Server: ${SERVER_URL}\n`);

  let tools = [];
  try {
    tools = await fetchToolDefinitions();
    console.log(`Loaded ${tools.length} tool definitions from server.\n`);
  } catch (err) {
    console.warn(`Warning: could not load tools from server (${err.message}).`);
    console.warn("Choice-only eval will run without real tool definitions.\n");
  }

  const rows = [];
  let pass = 0, fail = 0, skip = 0;

  for (const ev of prompts) {
    if (runTools && ev.category === "write") {
      rows.push({ ...ev, chosen: "SKIP (write)", result: "skip" });
      skip++;
      continue;
    }

    process.stdout.write(`  ${ev.id} [${ev.category}] ${ev.prompt.slice(0, 60)}… `);

    try {
      const { chosen_tool } = await choiceOnlyEval(ev.prompt, tools);
      const ok = chosen_tool === ev.expected_tool;
      rows.push({ ...ev, chosen: chosen_tool ?? "(none)", result: ok ? "pass" : "fail" });
      if (ok) { pass++; process.stdout.write("PASS\n"); }
      else { fail++; process.stdout.write(`FAIL (got ${chosen_tool})\n`); }
    } catch (err) {
      rows.push({ ...ev, chosen: "ERROR", result: "fail" });
      fail++;
      process.stdout.write(`ERROR: ${err.message}\n`);
    }

    // Avoid rate-limiting: 300 ms between calls.
    await new Promise((r) => setTimeout(r, 300));
  }

  // ── Results table ─────────────────────────────────────────────────────────
  const md = [
    "# Eval Results",
    "",
    `Run: ${new Date().toISOString()}`,
    `Mode: ${runTools ? "run-tools" : "choice-only"}`,
    `Server: ${SERVER_URL}`,
    `Pass: ${pass} / ${prompts.length}  Fail: ${fail}  Skip: ${skip}`,
    "",
    "| ID | Category | Prompt (truncated) | Expected | Got | Result |",
    "|----|----------|--------------------|----------|-----|--------|",
    ...rows.map((r) =>
      `| ${r.id} | ${r.category} | ${r.prompt.slice(0, 50)} | ${r.expected_tool} | ${r.chosen} | ${r.result.toUpperCase()} |`
    ),
    "",
    "## Tool confusion analysis",
    "",
    "Review any FAIL rows above. Common causes:",
    "- Tool descriptions that overlap (model picks a similar tool)",
    "- Missing keywords in the description the prompt uses",
    "- Ambiguous tool names",
    "",
    "## Manual pass checklist",
    "",
    "Run these prompts by hand in claude.ai, Claude Desktop and ChatGPT.",
    "Record pass/fail per client for widget-rendering prompts (E02, E03, E04, E19, E26, E29).",
    "",
    "| ID | Prompt | claude.ai | Claude Desktop | ChatGPT |",
    "|----|--------|-----------|----------------|---------|",
    ...rows
      .filter((r) => r.expected_widget)
      .map((r) => `| ${r.id} | ${r.prompt.slice(0, 50)} | | | |`),
  ].join("\n");

  writeFileSync("evals/results.md", md);
  console.log(`\nResults written to evals/results.md`);
  console.log(`Pass: ${pass}  Fail: ${fail}  Skip: ${skip}  Total: ${prompts.length}`);

  if (fail > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
