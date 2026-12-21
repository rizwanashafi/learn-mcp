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
		name: "learn-mcp-step-12",
		compatibilityDate: "2026-12-21",
		entrypoint,
		env: {
			DB: bindings.d1({ id: "79f984b2-a3e3-4eac-af64-c51110b8020c" }),
			SETTINGS_KV: bindings.kv({ id: "55123a6f1f9943d1a5c9fd69e0cdbb04" }),
			// Hyperdrive pools connections to Neon for the Worker.
			// In production, the id comes from `npx wrangler hyperdrive create`.
			// Locally, localConnectionString points at the step-12 Neon branch.
			HYPERDRIVE: bindings.hyperdrive({ id: "35740ec3820e47d5858b4854dd4233b1", dev: { connectionString: localDatabaseUrl } }),
			// Queue for background bulk order imports.
			ORDER_IMPORTS_QUEUE: bindings.queue({ name: "learn-mcp-step-12-order-imports" }),
			// Owner connection — only used by test setup and migration scripts,
			// never touched by Worker tool code (which uses HYPERDRIVE).
			AI: bindings.ai(),
			DATABASE_URL: bindings.secret(),
			BETTER_AUTH_SECRET: bindings.secret(),
			BETTER_AUTH_URL: bindings.secret(),
		},
	},
});
