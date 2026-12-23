import { expect, it } from "vite-plus/test";
import { tenantKey, tenantObjectName, type TenantContext, type TenantEnvelope } from "../src/tenant";

const ctx: TenantContext = {
  userId: "user-abc",
  orgId: "org-xyz",
  role: "admin",
  tier: "shared",
};

it("tenantKey builds a namespaced KV key", () => {
  expect(tenantKey(ctx, "settings")).toBe("org:org-xyz:settings");
  expect(tenantKey(ctx, "cache", "products")).toBe("org:org-xyz:cache:products");
});

it("tenantKey with different orgs produces different keys", () => {
  const ctxB: TenantContext = { ...ctx, orgId: "org-other" };
  expect(tenantKey(ctx, "settings")).not.toBe(tenantKey(ctxB, "settings"));
});

it("tenantObjectName encodes both org and user", () => {
  expect(tenantObjectName(ctx)).toBe("org:org-xyz:user:user-abc");
});

it("tenantObjectName with different users produces different names", () => {
  const ctxB: TenantContext = { ...ctx, userId: "user-def" };
  expect(tenantObjectName(ctx)).not.toBe(tenantObjectName(ctxB));
});

it("TenantEnvelope type compiles with the required fields", () => {
  const envelope: TenantEnvelope = {
    orgId: "org-xyz",
    userId: "user-abc",
    requestId: "req-001",
  };
  expect(envelope.orgId).toBe("org-xyz");
  expect(envelope.userId).toBe("user-abc");
  expect(envelope.requestId).toBe("req-001");
});
