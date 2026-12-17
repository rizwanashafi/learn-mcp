// Run: node scripts/apply-neon-migration.mjs <sql-file>
// DATABASE_URL must be set in the environment (owner connection string).
import postgres from "postgres";
import { readFileSync } from "fs";

const DATABASE_URL = process.env.DATABASE_URL;
const sqlFile = process.argv[2];

if (!DATABASE_URL) { console.error("DATABASE_URL not set"); process.exit(1); }
if (!sqlFile) { console.error("Usage: node scripts/apply-neon-migration.mjs <sql-file>"); process.exit(1); }

const sql = postgres(DATABASE_URL, { max: 1, ssl: "require" });
const script = readFileSync(sqlFile, "utf8");

// Split on semicolon+newline while ignoring semicolons inside dollar-quoted blocks.
const statements = [];
let current = "";
let inDollarQuote = false;
let dollarTag = "";
for (const line of script.split("\n")) {
  if (!inDollarQuote) {
    const match = line.match(/\$\w*\$/);
    if (match) { inDollarQuote = true; dollarTag = match[0]; }
  } else {
    if (line.includes(dollarTag)) { inDollarQuote = false; dollarTag = ""; }
  }
  current += line + "\n";
  if (!inDollarQuote && line.trimEnd().endsWith(";")) {
    const trimmed = current.trim();
    // Push the full block (comments are fine in SQL). Only skip blocks
    // that contain nothing but comments and whitespace.
    const sql_only = trimmed.replace(/--[^\n]*/g, "").trim();
    if (sql_only) statements.push(trimmed);
    current = "";
  }
}
if (current.trim()) statements.push(current.trim());

for (const stmt of statements) {
  try {
    await sql.unsafe(stmt);
    console.log("OK:", stmt.slice(0, 70).replace(/\n/g, " ") + (stmt.length > 70 ? "…" : ""));
  } catch (err) {
    if (err.message?.includes("already exists")) {
      console.warn("SKIP (already exists):", stmt.slice(0, 70).replace(/\n/g, " "));
    } else {
      console.error("FAIL:", stmt.slice(0, 80).replace(/\n/g, " "));
      console.error(err.message);
      await sql.end();
      process.exit(1);
    }
  }
}

await sql.end();
console.log("\nMigration applied successfully.");
