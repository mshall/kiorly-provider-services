// Ported from kiorly-marketplace apps/web/src/provider-site at 925dac24 (W98, gap G2 bootstrap). The Marketplace copy is removed in the follow-up PR (S3).
import { isIP } from "node:net";
import { parseAnswer } from "./contract";
import { emptyDocument, renderDocument, type Document } from "./document";
import { isJourneyPath, journeyRefusal } from "./journey/proxy";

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
export interface SiteRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  /** Journey calls only. */
  body?: string;
  remoteAddress?: string;
}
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

const json = (status: number, body: string): SiteResponse => ({
  status,
  headers: { ...BASE_HEADERS, "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" },
  body,
});
const journeyError = (status: number, code: string): SiteResponse => json(status, JSON.stringify({ code, ...(status === 503 ? { closed: true } : {}) }));

/**
 * The one address the upstream per-address limits count. The ingress writes the visitor address as the LAST `X-Forwarded-For` entry; every entry before it
 * is whatever the visitor sent and is dropped. Exactly one address goes upstream, so provider-services keeps `TRUSTED_PROXY_HOPS=1`.
 */
function clientAddress(req: SiteRequest): string | undefined {
  const last = [req.headers["x-forwarded-for"]].flat().join(",").split(",").at(-1)?.trim() ?? "";
  if (isIP(last)) return last;
  return isIP(req.remoteAddress ?? "") ? req.remoteAddress : undefined;
}

/** One journey call passed upstream: status and JSON body come back as they are, headers do not. */
async function passJourney(req: SiteRequest, cfg: HandlerConfig): Promise<SiteResponse> {
  if (!cfg.enabled || !cfg.apiOrigin) return journeyError(403, "FEATURE_DISABLED");
  const body = req.body ?? "";
  const refused = journeyRefusal(req.method, req.url, req.headers["content-type"], body);
  if (refused) return journeyError(refused, refused === 404 ? "SITE_NOT_AVAILABLE" : "INPUT_INVALID");
  const forwarded: Record<string, string> = { accept: "application/json" };
  for (const h of INGRESS_HEADERS) {
    const v = req.headers[h];
    if (typeof v !== "string" || v === "") return journeyError(421, "SITE_NOT_AVAILABLE");
    forwarded[h] = v;
  }
  for (const h of ["x-kiorly-guest-session", "idempotency-key"]) {
    const v = req.headers[h];
    if (typeof v === "string" && v !== "") forwarded[h] = v;
  }
  const address = clientAddress(req);
  if (address) forwarded["x-forwarded-for"] = address;
  if (body) forwarded["content-type"] = "application/json";
  try {
    const res = await (cfg.fetch ?? fetch)(new URL(req.url, cfg.apiOrigin), {
      method: req.method, headers: forwarded, redirect: "error", signal: AbortSignal.timeout(cfg.timeoutMs ?? 10_000), ...(body ? { body } : {}),
    });
    const text = await res.text();
    JSON.parse(text); // anything that is not JSON is not an answer of the API
    return json(res.status, text);
  } catch {
    return journeyError(503, "TEMPORARILY_UNAVAILABLE");
  }
}

export async function handleProviderSite(req: SiteRequest, cfg: HandlerConfig): Promise<SiteResponse> {
  if (isJourneyPath(req.url)) return passJourney(req, cfg);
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
