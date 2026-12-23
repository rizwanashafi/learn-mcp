// Prints the SQL for Better Auth's tables, for the exact plugins in src/auth.ts.
// Run: npm run auth:schema > migrations/0001_auth.sql
import { DatabaseSync } from "node:sqlite";
import { getMigrations } from "better-auth/db/migration";
import { createAuth, type AuthEnv } from "../src/auth";

const env = {
  DB: new DatabaseSync(":memory:") as never, // node:sqlite stands in for D1 only to print the SQL
  BETTER_AUTH_SECRET: "schema-generation-only-secret-0123456789",
  BETTER_AUTH_URL: "http://localhost:5173",
} satisfies AuthEnv;

const { compileMigrations } = await getMigrations(createAuth(env).options);
console.log(await compileMigrations());
