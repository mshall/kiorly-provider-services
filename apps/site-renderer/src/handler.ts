// Ported from kiorly-marketplace apps/web/src/provider-site at 925dac24 (W98, gap G2 bootstrap). The Marketplace copy is removed in the follow-up PR (S3).
import { parseAnswer } from "./contract";
import { emptyDocument, renderDocument, type Document } from "./document";

/**
 * The public request of one provider host. Fail-closed by construction: the renderer holds no signing key and never reads Host or X-Forwarded-Host. It forwards
 * ONLY the signed ingress headers to provider-services, which verifies them and picks the tenant. Anything unexpected is an empty, uncached page.
 */
export const INGRESS_HEADERS = ["x-kiorly-edge-host", "x-kiorly-edge-id", "x-kiorly-edge-ts", "x-kiorly-edge-sig"] as const;
/** Response headers of the SEO decision that the edge needs (caching, purge tags, robots). */
const PASS_HEADERS = ["cache-control", "cache-tag", "x-kiorly-cache-key", "x-robots-tag", "content-language", "vary"] as const;

export interface HandlerConfig {
  /** `PROVIDER_SITES_ENABLED === "true"`. Off: no upstream call, no content. */
  enabled: boolean;
  /** Origin of provider-services, from configuration only (never from the request). */
  apiOrigin: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}
export interface SiteRequest { method: string; url: string; headers: Record<string, string | string[] | undefined> }
export interface SiteResponse { status: number; headers: Record<string, string>; body: string }

const BASE_HEADERS = { "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin" };

function respond(status: number, doc: Document | null, extra: Record<string, string> = {}): SiteResponse {
  return {
    status,
    headers: { ...BASE_HEADERS, ...(doc ? { "content-type": "text/html; charset=utf-8", "content-security-policy": doc.csp } : {}), ...extra },
    body: doc?.html ?? "",
  };
}
const refuse = (status: number, extra: Record<string, string> = {}): SiteResponse =>
  respond(status, emptyDocument(), { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", ...extra });

export async function handleProviderSite(req: SiteRequest, cfg: HandlerConfig): Promise<SiteResponse> {
  if (!cfg.enabled || !cfg.apiOrigin) return refuse(404);
  if (req.method !== "GET" && req.method !== "HEAD") return refuse(405, { allow: "GET, HEAD" });

  const forwarded: Record<string, string> = { accept: "application/json" };
  for (const h of INGRESS_HEADERS) {
    const v = req.headers[h];
    if (typeof v !== "string" || v === "") return refuse(421);
    forwarded[h] = v;
  }

  // the path is passed through as the visitor wrote it (no URL resolution): normalising and refusing paths is the decision service's job
  const q = req.url.indexOf("?");
  const rawPath = q < 0 ? req.url : req.url.slice(0, q);
  if (!rawPath.startsWith("/")) return refuse(404);
  const params = new URLSearchParams(q < 0 ? "" : req.url.slice(q + 1));
  params.set("path", rawPath);

  let status: number;
  let upstreamHeaders: Headers;
  let body: unknown;
  try {
    const res = await (cfg.fetch ?? fetch)(new URL(`/api/v1/public/provider-sites/page?${params}`, cfg.apiOrigin), {
      headers: forwarded, redirect: "error", signal: AbortSignal.timeout(cfg.timeoutMs ?? 5000),
    });
    status = res.status;
    upstreamHeaders = res.headers;
    if (status === 403) return refuse(404); // the switch is off upstream
    body = await res.json();
  } catch {
    return refuse(503);
  }

  const answer = parseAnswer(body);
  if (!answer) return refuse(503);
  const passed = Object.fromEntries(PASS_HEADERS.flatMap((h) => { const v = upstreamHeaders.get(h); return v ? [[h, v]] : []; }));
  switch (answer.kind) {
    case "NOT_SERVED": return refuse(answer.status);
    case "REDIRECT": return respond(answer.status, null, { ...passed, location: answer.location });
    case "RENDER": {
      const doc = status === 200 ? renderDocument(answer.content, answer.seo) : null;
      if (!doc) return refuse(404);
      const out = respond(200, doc, passed);
      return req.method === "HEAD" ? { ...out, body: "" } : out;
    }
    default: return refuse(404); // NOT_FOUND, and PRIVATE: sign-in and private records are never served from a provider host
  }
}
