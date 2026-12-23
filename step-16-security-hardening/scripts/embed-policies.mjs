#!/usr/bin/env node
// Embeds policy documents and product descriptions into the step-08 Neon branch.
//
// Prerequisites:
//   - DATABASE_URL in .dev.vars (Neon owner connection string)
//   - WORKERS_AI_API_TOKEN in .dev.vars.workers-ai (keep it out of .dev.vars so
//     Wrangler does not accidentally pick it up during deploys)
//   - data/embed-config.json has real org IDs (replace REPLACE_WITH_... values)
//
// Run:
//   npm run embed

import { readFileSync, readdirSync } from "fs";
import { join, dirname, basename } from "path";
import { fileURLToPath } from "url";
import postgres from "postgres";

const __dir = dirname(fileURLToPath(import.meta.url));
const root  = join(__dir, "..");

// ── Load secrets ──────────────────────────────────────────────────────────────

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

const devVars     = loadEnvFile(join(root, ".dev.vars"));
const aiVars      = loadEnvFile(join(root, ".dev.vars.workers-ai"));

const DATABASE_URL        = devVars.DATABASE_URL;
const WORKERS_AI_API_TOKEN = aiVars.WORKERS_AI_API_TOKEN;

if (!DATABASE_URL)        { console.error("Missing DATABASE_URL in .dev.vars"); process.exit(1); }
if (!WORKERS_AI_API_TOKEN) {
  console.error("Missing WORKERS_AI_API_TOKEN in .dev.vars.workers-ai");
  console.error("Create .dev.vars.workers-ai with: WORKERS_AI_API_TOKEN=<your token>");
  console.error("Get a token at: https://dash.cloudflare.com/profile/api-tokens");
  process.exit(1);
}

// ── Load config ───────────────────────────────────────────────────────────────

const config = JSON.parse(readFileSync(join(root, "data/embed-config.json"), "utf8"));

for (const company of config.companies) {
  if (company.orgId.startsWith("REPLACE_WITH")) {
    console.error(`Fill in the orgId for "${company.slug}" in data/embed-config.json`);
    process.exit(1);
  }
}

// ── Workers AI embed ──────────────────────────────────────────────────────────

const CF_ACCOUNT_ID = devVars.CF_ACCOUNT_ID || aiVars.CF_ACCOUNT_ID;
if (!CF_ACCOUNT_ID) {
  console.error("Missing CF_ACCOUNT_ID in .dev.vars or .dev.vars.workers-ai");
  process.exit(1);
}

async function embedTexts(texts) {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/ai/run/@cf/baai/bge-m3`,
    {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${WORKERS_AI_API_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: texts }),
    },
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Workers AI error ${res.status}: ${text}`);
  }
  const { result } = await res.json();
  for (const vec of result.data) {
    if (vec.length !== 1024) throw new Error(`Expected 1024-dim, got ${vec.length}`);
  }
  return result.data;
}

// ── Database helper ───────────────────────────────────────────────────────────

function setTenant(sql, orgId) {
  return sql`SELECT set_config('app.tenant_id', ${orgId}, true)`;
}

// ── Embed policies ────────────────────────────────────────────────────────────

const sql = postgres(DATABASE_URL, { ssl: "require" });

try {
  for (const company of config.companies) {
    const { slug, orgId } = company;
    const policyDir = join(root, "data/policies", slug);

    let files;
    try { files = readdirSync(policyDir).filter(f => f.endsWith(".txt")); }
    catch { console.warn(`No policies folder for ${slug}, skipping.`); continue; }

    console.log(`\n── ${slug} (${orgId}) ──`);

    for (const file of files) {
      const docName  = basename(file, ".txt");
      const content  = readFileSync(join(policyDir, file), "utf8").trim();
      const passages = content.split("\n").map(l => l.trim()).filter(Boolean);

      console.log(`  ${docName}: ${passages.length} passages`);

      // Embed all passages in one API call.
      const vectors = await embedTexts(passages);

      await sql.begin(async (tx) => {
        await setTenant(tx, orgId);

        // Upsert the document (replace if it already exists).
        const [doc] = await tx`
          INSERT INTO policy_documents (org_id, name)
          VALUES (${orgId}, ${docName})
          ON CONFLICT (org_id, name) DO UPDATE SET created_at = NOW()
          RETURNING id
        `;

        // Delete old passages, then insert fresh ones.
        await tx`DELETE FROM policy_passages WHERE document_id = ${doc.id} AND org_id = ${orgId}`;

        for (let i = 0; i < passages.length; i++) {
          const vec = `[${vectors[i].join(",")}]`;
          await tx`
            INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
            VALUES (${orgId}, ${doc.id}, ${i + 1}, ${passages[i]}, ${vec}::vector)
          `;
        }
        console.log(`    ✓ inserted ${passages.length} passages`);
      });
    }
  }

  // ── Embed product descriptions ──────────────────────────────────────────────
  console.log("\n── product descriptions ──");

  // Fetch products that have a description but no embedding yet.
  const products = await sql`
    SELECT id, org_id, description FROM products
    WHERE description IS NOT NULL AND description_embedding IS NULL
    LIMIT 500
  `;

  if (products.length === 0) {
    console.log("  all products already have embeddings");
  } else {
    const vectors = await embedTexts(products.map(p => p.description));
    for (let i = 0; i < products.length; i++) {
      const vec = `[${vectors[i].join(",")}]`;
      await sql`
        UPDATE products SET description_embedding = ${vec}::vector
        WHERE id = ${products[i].id}
      `;
    }
    console.log(`  ✓ embedded ${products.length} product descriptions`);
  }

  console.log("\nDone.");
} finally {
  await sql.end();
}
