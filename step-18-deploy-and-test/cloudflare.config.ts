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
		name: "learn-mcp-step-18",
		compatibilityDate: "2026-12-22",
		entrypoint,
		env: {
			DB: bindings.d1({ id: "ee386ec0-eff1-4f7c-b507-f05f7b676e8f" }),
			SETTINGS_KV: bindings.kv({ id: "e14c342bde2149ac90b543ba6f7da7c8" }),
			HYPERDRIVE: bindings.hyperdrive({ id: "464ac82fe1f5440fbd9b1b755a25662a", dev: { connectionString: localDatabaseUrl } }),
			ORDER_IMPORTS_QUEUE: bindings.queue({ name: "learn-mcp-step-18-order-imports" }),
			// ORDER_PROCESSOR and SALES_REPORT are intentionally omitted from the test/vitest
			// config (cloudflare.config.ts) because Miniflare's Workflow binding requires
			// remote access that is unavailable locally. Both bindings ARE declared in
			// wrangler.jsonc so the deployed Worker has them. Worker code guards
			// against undefined with optional-chaining / `if (env.*)` checks.
			// Owner connection â€” only used by test setup and migration scripts,
			// never touched by Worker tool code (which uses HYPERDRIVE).
			AI: bindings.ai(),
			DATABASE_URL: bindings.secret(),
			BETTER_AUTH_SECRET: bindings.secret(),
			BETTER_AUTH_URL: bindings.secret(),
		},
	},
});

