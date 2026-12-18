import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { createAuth, type AuthEnv } from "./auth";
import { consentPage, signInPage } from "./pages";

const html = (body: string) =>
  new Response(body, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

// Everything except /mcp: sign-in pages, Better Auth's endpoints, and discovery.
// Returns undefined when the path is not one of ours.
export async function handleAuthRoutes(request: Request, env: AuthEnv): Promise<Response | undefined> {
  const { pathname } = new URL(request.url);
  if (pathname === "/sign-in") return html(signInPage);
  if (pathname === "/consent") return html(consentPage);

  if (pathname.startsWith("/api/auth/")) return createAuth(env).handler(request);

  // Discovery documents: where to sign in, and which server protects /mcp.
  if (pathname.startsWith("/.well-known/oauth-authorization-server")) {
    return oauthProviderAuthServerMetadata(createAuth(env))(request);
  }
  if (pathname.startsWith("/.well-known/oauth-protected-resource")) {
    return createAuth(env).handler(request);
  }
  return undefined;
}
