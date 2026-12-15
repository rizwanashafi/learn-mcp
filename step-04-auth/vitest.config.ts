import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Run the tests inside the Workers runtime, using our Wrangler config.
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
});