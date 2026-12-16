import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-12",
		entrypoint,
		env: {
			NOTES: bindings.kv({ id: "bb5630e4eb3f475195340e61e0aba0d8" }),
            DB: bindings.d1({ id: "7fe4416a-29fd-4938-947b-e0f981eb7041" }),        
            BETTER_AUTH_SECRET: bindings.secret(),
			BETTER_AUTH_URL: bindings.secret(),
		},
	},
});