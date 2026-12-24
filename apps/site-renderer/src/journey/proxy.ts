// Ported from kiorly-marketplace apps/web/src/provider-site at 86b8c72b (PR #499, V6-B12R). This is the only copy: the Marketplace one is removed (S3).
/**
 * The journey calls of the page, passed to provider-services (the edge has one origin: this renderer). Only the routes of docs/PROVIDER_SITE_JOURNEY_API.md,
 * only the headers they need. Nothing is logged or cached; the signed edge headers are verified upstream, which picks the tenant.
 */
export const JOURNEY_PATH = "/api/v1/public/provider-sites/journey";
export const JOURNEY_BODY_LIMIT = 32 * 1024;
const PRODUCT = "(?:clinic|pharmacy|lab|dental|radiology|nursing)";
const ID = "[A-Za-z0-9_-]{4,80}";
const GET = new RegExp(`^(?:|/${PRODUCT}/requests/${ID})$`);
const POST = new RegExp(`^(?:/session|/${PRODUCT}/(?:catalog|service|availability|quote|requests|requests/${ID}/(?:cancel|portal-link)))$`);

export const isJourneyPath = (url: string): boolean => url === JOURNEY_PATH || url.startsWith(`${JOURNEY_PATH}/`) || url.startsWith(`${JOURNEY_PATH}?`);
/** 0 when the method and path are one of the journey routes, else the status to refuse with. */
export function journeyRefusal(method: string, url: string, contentType: string | string[] | undefined, body: string): number {
  const rest = url.slice(JOURNEY_PATH.length); // a query string never matches: the API takes none
  if (method === "GET") return GET.test(rest) ? 0 : 404;
  if (method !== "POST") return 405;
  if (!POST.test(rest)) return 404;
  if (Buffer.byteLength(body) > JOURNEY_BODY_LIMIT) return 413;
  // JSON only: a form on another origin cannot send it without a preflight, and none is granted
  return body && !String(contentType ?? "").toLowerCase().startsWith("application/json") ? 415 : 0;
}
