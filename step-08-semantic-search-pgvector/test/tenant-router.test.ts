import { expect, it } from "vite-plus/test";
import { connectionFor } from "../src/tenant-router";
import type { TenantContext } from "../src/tenant";

const sharedCtx: TenantContext = {
  userId: "user-1",
  orgId: "org-shared",
  role: "admin",
  tier: "shared",
};

const enterpriseCtx: TenantContext = {
  userId: "user-2",
  orgId: "org-ent",
  role: "admin",
  tier: "enterprise",
  hyperdriveBinding: "HYPERDRIVE_ACME",
};

const mockEnv = {
  HYPERDRIVE: { connectionString: "postgresql://shared/db" },
  SETTINGS_KV: {} as KVNamespace,
  HYPERDRIVE_ACME: { connectionString: "postgresql://acme/db" },
} as const;

it("connectionFor returns shared connection for shared-tier context", () => {
  expect(connectionFor(sharedCtx, mockEnv)).toBe("postgresql://shared/db");
});

it("connectionFor returns dedicated connection for enterprise-tier context", () => {
  expect(connectionFor(enterpriseCtx, mockEnv)).toBe("postgresql://acme/db");
});

it("connectionFor throws when enterprise binding is declared but not present in env", () => {
  const envWithoutBinding = {
    HYPERDRIVE: { connectionString: "postgresql://shared/db" },
    SETTINGS_KV: {} as KVNamespace,
  };
  expect(() => connectionFor(enterpriseCtx, envWithoutBinding)).toThrow("HYPERDRIVE_ACME");
  expect(() => connectionFor(enterpriseCtx, envWithoutBinding)).toThrow("not present");
});

it("connectionFor throws when tier is enterprise but hyperdriveBinding is not configured", () => {
  const noBinding: TenantContext = { ...enterpriseCtx, hyperdriveBinding: undefined };
  expect(() => connectionFor(noBinding, mockEnv)).toThrow("no Hyperdrive binding configured");
});

it("connectionFor never falls back to shared for enterprise tier (security invariant)", () => {
  // An enterprise tenant with any binding problem must throw, not silently
  // use the shared database. Test both misconfiguration cases together.
  const noBindingCtx: TenantContext = { ...enterpriseCtx, hyperdriveBinding: undefined };
  const missingEnv = { HYPERDRIVE: { connectionString: "postgresql://shared/db" }, SETTINGS_KV: {} as KVNamespace };

  expect(() => connectionFor(noBindingCtx, mockEnv)).toThrow();
  expect(() => connectionFor(enterpriseCtx, missingEnv)).toThrow();

  // Shared-tier context must still work normally with any env.
  expect(() => connectionFor(sharedCtx, missingEnv)).not.toThrow();
  expect(connectionFor(sharedCtx, missingEnv)).toBe("postgresql://shared/db");
});
