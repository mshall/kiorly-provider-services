/**
 * Runtime configuration of the standalone provider-site renderer. Environment only, validated once at start. Fail closed: an enabled renderer with a bad
 * provider API origin refuses to start (the container restarts and the platform health check shows it) instead of serving from a wrong upstream.
 *
 *   PROVIDER_SITES_ENABLED  "true" to serve; anything else (default) answers every site request with an empty 404 and makes no upstream call
 *   PROVIDER_API_ORIGIN     origin (scheme and host[:port], no path, no credentials) of provider-services; the ONLY upstream
 *   PORT                    listen port (default 4310)
 *   UPSTREAM_TIMEOUT_MS     upstream call timeout in ms (default 5000, 100..30000)
 *   READYZ_CHECK_UPSTREAM   "true" makes /readyz probe the provider API readiness (default off: unchanged, no upstream call; see ready.ts)
 *
 * There is no signing key here: the ingress signs the visitor host and provider-services verifies it. No Marketplace origin exists in this process.
 */
export interface RendererConfig { enabled: boolean; apiOrigin: string; port: number; timeoutMs: number; checkUpstream: boolean }

export function loadConfig(env: Record<string, string | undefined>): RendererConfig {
  const enabled = env.PROVIDER_SITES_ENABLED === "true";
  const raw = (env.PROVIDER_API_ORIGIN ?? "").trim();
  let apiOrigin = "";
  if (raw !== "") {
    let u: URL;
    try { u = new URL(raw); } catch { throw new Error("PROVIDER_API_ORIGIN is not a URL"); }
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) {
      throw new Error("PROVIDER_API_ORIGIN must be an origin: http(s)://host[:port], no path, query or credentials");
    }
    apiOrigin = u.origin;
  } else if (enabled) {
    throw new Error("PROVIDER_SITES_ENABLED is true but PROVIDER_API_ORIGIN is not set");
  }
  const port = env.PORT === undefined || env.PORT === "" ? 4310 : Number(env.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT is not a valid port");
  const t = env.UPSTREAM_TIMEOUT_MS === undefined || env.UPSTREAM_TIMEOUT_MS === "" ? 5000 : Number(env.UPSTREAM_TIMEOUT_MS);
  if (!Number.isInteger(t) || t < 100 || t > 30000) throw new Error("UPSTREAM_TIMEOUT_MS must be 100..30000");
  return { enabled, apiOrigin, port, timeoutMs: t, checkUpstream: env.READYZ_CHECK_UPSTREAM === "true" };
}
