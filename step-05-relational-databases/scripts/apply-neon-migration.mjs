// Run: node scripts/apply-neon-migration.mjs <sql-file>
// DATABASE_URL must be set in the environment.
import { neon } from "@neondatabase/serverless";
import { readFileSync } from "fs";

const DATABASE_URL = process.env.DATABASE_URL;
const sqlFile = process.argv[2];

if (!DATABASE_URL) { console.error("DATABASE_URL not set"); process.exit(1); }
if (!sqlFile) { console.error("Usage: node scripts/apply-neon-migration.mjs <sql-file>"); process.exit(1); }

const sql = neon(DATABASE_URL);
const script = readFileSync(sqlFile, "utf8");

const statements = script.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);

for (const stmt of statements) {
  try {
    await sql(stmt);
    console.log("OK:", stmt.slice(0, 70).replace(/\n/g, " ") + (stmt.length > 70 ? "…" : ""));
  } catch (err) {
    console.error("FAIL:", stmt.slice(0, 80).replace(/\n/g, " "));
    console.error(err.message);
    process.exit(1);
  }
}
console.log("\nMigration applied successfully.");
