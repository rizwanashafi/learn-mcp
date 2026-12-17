import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Read DATABASE_URL from .dev.vars using an absolute path so this works
// regardless of which directory the vitest runner evaluates this config from.
const __dir = dirname(fileURLToPath(import.meta.url));
let localDatabaseUrl = "";
try {
  for (const line of readFileSync(join(__dir, ".dev.vars"), "utf8").split("\n")) {
    const m = line.match(/^DATABASE_URL=(.+)/);
    if (m) { localDatabaseUrl = m[1]!.trim(); break; }
  }
} catch { /* no .dev.vars in production or CI */ }

export default defineConfig({
	worker: {
		name: "learn-mcp-step-06",
		compatibilityDate: "2026-12-17",
		entrypoint,
		env: {
			DB: bindings.d1({ id: "078a5958-e570-44f7-92af-8502996da5a4" }),
			// Hyperdrive pools connections to Neon for the Worker.
			// In production, the id comes from `npx wrangler hyperdrive create`.
			// Locally, localConnectionString points at the step-06-dev Neon branch.
			HYPERDRIVE: bindings.hyperdrive({ id: "059f15e4ea8f44cd8437ff7a986c31ec", dev: { connectionString: localDatabaseUrl } }),
			// Owner connection — only used by test setup and migration scripts,
			// never touched by Worker tool code (which uses HYPERDRIVE).
			DATABASE_URL: bindings.secret(),
			BETTER_AUTH_SECRET: bindings.secret(),
			BETTER_AUTH_URL: bindings.secret(),
		},
	},
});
