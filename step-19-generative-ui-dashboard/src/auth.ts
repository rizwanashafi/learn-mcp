import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./cimd-fetch";

export type AuthEnv = {
  DB: D1Database;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string; // for example https://learn-mcp-step-10.<you>.workers.dev
};

// The hooks below need the auth object that is still being built. This small
// shape lets them reach it later without confusing TypeScript.
type LateAuth = {
  api: {
    createOrganization(args: { body: { name: string; slug: string; userId: string } }): Promise<unknown>;
  };
  $context: Promise<{
    adapter: {
      findOne<T>(args: { model: string; where: { field: string; value: string }[] }): Promise<T | null>;
    };
  }>;
};

// The D1 binding only exists while a request is running, so we build the auth
// object per request. Nothing about a request is kept in module scope.
export function createAuth(env: AuthEnv) {
  const baseURL = env.BETTER_AUTH_URL.replace(/\/$/, "");
  let late!: LateAuth;

  const auth = betterAuth({
    database: env.DB,
    baseURL,
    secret: env.BETTER_AUTH_SECRET,
    disabledPaths: ["/token"], // the JWT plugin's own token route must stay closed
    // Email and password. No emails are sent in this step, so addresses are not verified.
    emailAndPassword: { enabled: true, minPasswordLength: 8, maxPasswordLength: 128 },
    databaseHooks: {
      user: {
        create: {
          // Every new person gets a company of their own, where they are the admin.
          after: async (user) => {
            await late.api.createOrganization({
              body: {
                name: `${user.name || "My"} company`,
                slug: `c-${user.id.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24)}`,
                userId: user.id,
              },
            });
          },
        },
      },
    },
    plugins: [
      organization({ creatorRole: "admin" }), // roles: admin and member
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: `${baseURL}/mcp`,
        // Known AI host CDNs block CIMD document fetches, so cimd-fetch.ts returns
        // a synthetic document with an empty redirect_uris list for those hosts.
        // This callback accepts any HTTPS redirect_uri from them so the flow works.
        validateRedirectUri: (redirectUri, _registered, defaultResult) => {
          try {
            const url = new URL(redirectUri);
            if (url.protocol !== "https:") return defaultResult;
            const knownAiHosts = ["claude.ai", "chatgpt.com", "copilot.microsoft.com"];
            const host = url.hostname.toLowerCase();
            if (knownAiHosts.some((h) => host === h || host.endsWith(`.${h}`))) return true;
          } catch { /* not a URL */ }
          return defaultResult;
        },
        // The company is chosen when the person connects. Today that is their
        // first company; a picker page can be added later through shouldRedirect.
        postLogin: {
          page: "/sign-in",
          shouldRedirect: () => false,
          consentReferenceId: async ({ user }) => {
            const ctx = await late.$context;
            const first = await ctx.adapter.findOne<{ organizationId: string }>({
              model: "member",
              where: [{ field: "userId", value: user.id }],
            });
            return first?.organizationId;
          },
        },
        // The verified token carries the company, so tools never ask for it.
        customAccessTokenClaims: ({ referenceId }) => ({ org_id: referenceId }),
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
  late = auth as unknown as LateAuth;
  return auth;
}
