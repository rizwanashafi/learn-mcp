# Step 08: Semantic Search with pgvector — Notes

## Live server

`https://learn-mcp-step-08.rizwanashafi.workers.dev/mcp`

## What I built

Added semantic search to the Stockroom MCP server:

- **`search_sales_policy`** — finds the most relevant policy passages for a natural-language question, cites `[document:line]` and similarity %, abstains below the threshold instead of guessing
- **`find_products`** — searches the product catalogue by meaning rather than exact name
- **`add_policy_document`** — admin-only tool that embeds a new policy document line by line and stores it in Neon

**Supporting infrastructure:**
- pgvector extension on the Neon step-08 branch with HNSW cosine-distance indexes
- `policy_documents` and `policy_passages` tables with full RLS (same pattern as all other business tables)
- `src/embed.ts` — calls `@cf/baai/bge-m3` (1,024 dims) via the AI binding; falls back to a deterministic test embedder in Miniflare so tests pass without network
- `scripts/embed-policies.mjs` — bulk-embeds local policy files via the Workers AI REST API
- `evals/retrieval.json` + `scripts/eval-retrieval.mjs` — 12-question retrieval eval suite (`npm run eval:retrieval`)
- Sample policies for `acme-corp` slug: `discounts`, `returns`, `credit-terms`

## Test results

56/56 tests pass (3 test files):
- `tenant.test.ts` — tenant key helpers
- `tenant-router.test.ts` — shared vs enterprise routing
- `index.test.ts` — all tools including 4 new semantic-search tests:
  - add policy document → search retrieves it
  - non-admin blocked from adding
  - abstain test for low-similarity query
  - cross-tenant isolation (Company B cannot see Company A's passages)

## Verified in Claude Desktop

- `search_sales_policy` — correctly cited `[discounts:1]` for "maximum discount" query
- `add_policy_document` — created a `shipping` doc live; immediately searchable
- Semantic neighbors working (credit-terms surfacing alongside returns for related queries)
- 15 passages embedded across 3 policy documents (discounts, returns, credit-terms)

## What was hard

**The `stockroom_connector` role** was missing on the step-08 Neon branch — migrations 0001–0004 had to be re-applied before 0005 could run. Neon branches copy data but the role created by a previous migration script run on the owner connection is not always carried over.

**The AI binding in Miniflare** throws "needs to be run remotely" instead of returning `undefined`, so checking `if (!env.AI)` doesn't work. Fixed by catching the specific error message in `embed.ts` and falling back to the deterministic embedder — cleaner than relying on a miniflare `vars` override that didn't reach the Worker context.

**Two writes to the same document** (`add_policy_document` from Claude Desktop then `npm run embed` from the terminal) silently overwrote each other via the `ON CONFLICT` upsert. The LLM correctly flagged the inconsistency. Lesson: pick one ingestion path per document — tool or script, not both.

## What I will learn next on my own

- How HNSW graph parameters (`m`, `ef_construction`, `ef_search`) affect recall vs. speed, and how to tune them against the retrieval eval
- How `cacheScope: "private"` on search results prevents one company's cached answer from being served to another
- Whether `find_products` benefits from a hybrid BM25 + vector approach once product data is loaded

## Reflection

Semantic search feels like a step-change in what the server can do — policy lookup went from "exact SQL match" to "ask it a question and get a cited answer." The hardest part was not the vector math (pgvector handles that) but getting the plumbing right: RLS on vector tables, the test embedder fallback, and understanding that embeddings are only as useful as the data you feed them.
