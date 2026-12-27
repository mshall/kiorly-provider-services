/**
 * `/readyz` decision of the standalone renderer (AH-C2.b G2, W140).
 *
 * Default (READYZ_CHECK_UPSTREAM unset): unchanged, "configuration valid", no upstream call. Opt in with `READYZ_CHECK_UPSTREAM=true` to make the renderer report
 * not ready (503) while its ONE upstream, provider-services, is not ready, so a platform health check shows a renderer that can only answer 503 pages. The probe
 * calls the provider's own `GET /api/v1/health/ready` (its database and flag definitions; it never contacts any Marketplace service). Only a visible 2xx counts.
 * Sites disabled: never probes (the renderer answers 404 to every site request, so the upstream does not matter). `/healthz` (liveness) never probes.
 */
export interface ReadyConfig { enabled: boolean; apiOrigin: string; timeoutMs: number; checkUpstream: boolean; fetch?: typeof fetch }
export interface ReadyAnswer { status: 200 | 503; body: string }

export const UPSTREAM_READY_PATH = "/api/v1/health/ready";

export async function readyAnswer(cfg: ReadyConfig): Promise<ReadyAnswer> {
  if (!cfg.enabled) return { status: 200, body: "ready (sites disabled)" };
  if (!cfg.checkUpstream) return { status: 200, body: "ready" };
  try {
    const res = await (cfg.fetch ?? fetch)(new URL(UPSTREAM_READY_PATH, cfg.apiOrigin), { method: "GET", redirect: "error", signal: AbortSignal.timeout(cfg.timeoutMs), headers: { accept: "application/json" } });
    await res.body?.cancel();
    return res.status >= 200 && res.status < 300 ? { status: 200, body: "ready" } : { status: 503, body: "not ready (upstream)" };
  } catch {
    return { status: 503, body: "not ready (upstream)" };
  }
}
