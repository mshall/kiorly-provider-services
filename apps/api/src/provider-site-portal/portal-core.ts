/** V6 B04 pure rules: which products can be linked, the server-side return path of a ticket, and the switches. Contract: docs/PROVIDER_SITE_PATIENT_VIEW.md. */
export const PORTAL_LINK_VAR = 'PROVIDER_SITE_PORTAL_LINK_ENABLED';
export const portalLinkOn = (env: NodeJS.ProcessEnv = process.env): boolean => env[PORTAL_LINK_VAR] === 'true';
/** A link can only complete with the switch on AND a controlled https origin to point at (the same shape the V5-F handoff accepts). */
export const portalLinkReady = (env: NodeJS.ProcessEnv = process.env): boolean => portalLinkOn(env) && /^https:\/\/[a-z0-9.-]+$/.test(env.PROVIDER_SITE_PLATFORM_ORIGIN ?? '');

/** Only products whose claim rule needs a VERIFIED phone and that sit behind no founder-gated Passport portal flag. */
export const PORTAL_PRODUCTS = ['CLINIC', 'LAB'] as const;
export type PortalProduct = (typeof PORTAL_PRODUCTS)[number];
export const isPortalProduct = (p: string): p is PortalProduct => (PORTAL_PRODUCTS as readonly string[]).includes(p);

const ID = /^[A-Za-z0-9_-]{1,80}$/;
export const ticketPath = (product: PortalProduct, requestId: string): string | null => (ID.test(requestId) ? `/patient/site-requests/${product.toLowerCase()}/${requestId}` : null);

/** Reads back a path written by `ticketPath`. Any other handoff (another intent or shape) is not a request ticket. */
export function readTicketPath(path: string): { product: PortalProduct; requestId: string } | null {
  const m = /^\/patient\/site-requests\/(clinic|lab)\/([A-Za-z0-9_-]{1,80})$/.exec(path);
  return m ? { product: m[1]!.toUpperCase() as PortalProduct, requestId: m[2]! } : null;
}
