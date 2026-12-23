import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

// Load DATABASE_URL for the Miniflare Hyperdrive override.
// Priority: process.env (CI sets DATABASE_URL as a job-level env var) → .dev.vars (local dev).
// Miniflare always needs a syntactically valid URL for the HYPERDRIVE binding (read from
// wrangler.jsonc via config:true). Without a real URL, tests that query Neon will fail with a
// connection error — the STEP17_DATABASE_URL secret must be set in GitHub for them to pass.
const __dir = dirname(fileURLToPath(import.meta.url));
let localDatabaseUrl = (process.env["DATABASE_URL"] ?? "").trim();
if (!localDatabaseUrl) {
  try {
    for (const line of readFileSync(join(__dir, ".dev.vars"), "utf8").split("\n")) {
      const m = line.match(/^DATABASE_URL=(.+)/);
      if (m) { localDatabaseUrl = m[1].trim(); break; }
    }
  } catch { /* no .dev.vars in CI */ }
}
// Fallback: a syntactically valid URL so Miniflare starts even without credentials.
// Tests that connect to Neon will fail with ECONNREFUSED — that is expected without the secret.
const hyperdriveUrl = localDatabaseUrl || "postgres://user:pass@localhost:5432/test";

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      // Don't call Workers AI or any other remote binding in tests.
      remoteBindings: false,
      // Miniflare reads wrangler.jsonc and needs the local connection string
      // for the HYPERDRIVE binding; it cannot read it from .dev.vars on its own.
      // TEST_EMBEDDER makes embed() return deterministic vectors without network.
      miniflare: {
        hyperdrives: { HYPERDRIVE: hyperdriveUrl },
        vars: { TEST_EMBEDDER: "1" },
        // new_sqlite_classes in wrangler.jsonc is a Cloudflare deploy-time hint;
        // Miniflare needs useSQLite: true set explicitly to provide the namespace.
        durableObjects: {
          USER_STATE: { className: "UserState", useSQLite: true },
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/setup.ts"],
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
