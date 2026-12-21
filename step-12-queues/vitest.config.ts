import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

// Load DATABASE_URL from .dev.vars using an absolute path so it works
// regardless of which directory the vitest process starts in.
const __dir = dirname(fileURLToPath(import.meta.url));
let localDatabaseUrl = "";
try {
  for (const line of readFileSync(join(__dir, ".dev.vars"), "utf8").split("\n")) {
    const m = line.match(/^DATABASE_URL=(.+)/);
    if (m) { localDatabaseUrl = m[1].trim(); break; }
  }
} catch { /* no .dev.vars in CI or production */ }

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
        ...(localDatabaseUrl && { hyperdrives: { HYPERDRIVE: localDatabaseUrl } }),
        vars: { TEST_EMBEDDER: "1" },
        // new_sqlite_classes in wrangler.jsonc is a Cloudflare deploy-time hint;
        // Miniflare needs useSQLite: true set explicitly to provide the namespace.
        durableObjects: {
          USER_STATE: { className: "UserState", useSQLite: true },
        },
      },
    }),
  ],
  test: { testTimeout: 30000, hookTimeout: 60000 },
});
