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
		name: "learn-mcp-step-13",
		compatibilityDate: "2026-12-21",
		entrypoint,
		env: {
			DB: bindings.d1({ id: "2143ae5e-6721-423d-a6fe-3517b4ff5149" }),
			SETTINGS_KV: bindings.kv({ id: "79787e6278bc4ed6a2762d84cccf5968" }),
			HYPERDRIVE: bindings.hyperdrive({ id: "66f55ebe45754feb8cabec6a859d7931", dev: { connectionString: localDatabaseUrl } }),
			ORDER_IMPORTS_QUEUE: bindings.queue({ name: "learn-mcp-step-13-order-imports" }),
			// ORDER_PROCESSOR is intentionally omitted from the test/vitest config
			// (cloudflare.config.ts) because Miniflare's Workflow binding requires
			// remote access that is unavailable locally. The binding IS declared in
			// wrangler.jsonc so the deployed Worker has it. The Worker code guards
			// against undefined with `if (env.ORDER_PROCESSOR)`.
			// Owner connection — only used by test setup and migration scripts,
			// never touched by Worker tool code (which uses HYPERDRIVE).
			AI: bindings.ai(),
			DATABASE_URL: bindings.secret(),
			BETTER_AUTH_SECRET: bindings.secret(),
			BETTER_AUTH_URL: bindings.secret(),
		},
	},
});
