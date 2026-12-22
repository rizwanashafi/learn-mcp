import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { createAuth, type AuthEnv } from "./auth";
import { consentPage, signInPage } from "./pages";

const html = (body: string) =>
  new Response(body, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

// CORS headers required so AI hosts (ChatGPT, Claude, Copilot) can call the
// OAuth2 token endpoint and discovery documents from their browser-side code.
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, DPoP",
  "Access-Control-Max-Age": "86400",
};

function withCors(response: Response): Response {
  const r = new Response(response.body, response);
  for (const [k, v] of Object.entries(CORS_HEADERS)) r.headers.set(k, v);
  return r;
}

// Everything except /mcp: sign-in pages, Better Auth's endpoints, and discovery.
// Returns undefined when the path is not one of ours.
export async function handleAuthRoutes(request: Request, env: AuthEnv): Promise<Response | undefined> {
  const { pathname } = new URL(request.url);
  if (pathname === "/sign-in") return html(signInPage);
  if (pathname === "/consent") return html(consentPage);

  // Handle CORS preflight for all auth and discovery paths.
  if (request.method === "OPTIONS" &&
      (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/"))) {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (pathname.startsWith("/api/auth/")) return withCors(await createAuth(env).handler(request));

  // Discovery documents: where to sign in, and which server protects /mcp.
  if (pathname.startsWith("/.well-known/oauth-authorization-server")) {
    return withCors(await oauthProviderAuthServerMetadata(createAuth(env))(request));
  }
  if (pathname.startsWith("/.well-known/oauth-protected-resource")) {
    return withCors(await createAuth(env).handler(request));
  }
  return undefined;
}
