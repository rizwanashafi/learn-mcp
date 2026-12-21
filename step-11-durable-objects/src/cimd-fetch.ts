import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// Better Auth fetches an AI app's "client metadata document" from a web address
// the app gives us. That address is untrusted input, so this fetcher is strict.
// On Workers we cannot pin DNS ourselves, but Cloudflare's network never connects
// to private addresses. We add what we can: https only, a real public-looking
// hostname, a short timeout, and no redirects (a 304 "not modified" is allowed).

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function assertPublicHttps(url: URL) {
  const host = url.hostname.toLowerCase();
  const ipLiteral = host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host);
  const internal =
    host === "localhost" || !host.includes(".") || /\.(local|localhost|internal|lan|home)$/.test(host);
  if (url.protocol !== "https:") throw new Error("Metadata address must use https");
  if (url.username || url.password) throw new Error("Metadata address must not contain credentials");
  if (ipLiteral || internal) throw new Error("Metadata address must be a public hostname");
}

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  assertPublicHttps(url);
  const response = await fetch(url, {
    ...init,
    redirect: "manual",
    signal: init?.signal ?? AbortSignal.timeout(5000),
  });
  if (REDIRECT_STATUSES.has(response.status)) throw new Error("Metadata fetch must not follow redirects");
  return response;
};
