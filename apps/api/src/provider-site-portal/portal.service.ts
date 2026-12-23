import { ApiError } from '@kiorly/platform/common/errors';
import type { RateLimiter } from '@kiorly/platform/common/rate-limit';
import type { RedeemOutcome } from '../provider-site-booking/provider-site-booking-public';
import type { StatusView } from '../provider-sites/provider-sites-public';
import { PORTAL_PRODUCTS, readTicketPath, type PortalProduct } from './portal-core';

export interface Patient { sub: string; phone: string | null; phoneVerified: boolean; ip: string | undefined }
export interface OwnedRequest { siteId: string; organizationId: string; branchId: string | null; requestId: string; createdAt: string }
export interface PortalDeps {
  /** Consumes the single-use ticket (compare-and-set) and answers where it pointed. */
  redeem(ticket: string): Promise<RedeemOutcome>;
  site(siteId: string): Promise<{ organizationId: string; slug: string } | null>;
  /** The product's own claim rule (verified phone equals the request's phone). Throws when it refuses. */
  claim(product: PortalProduct, i: { siteId: string; organizationId: string; requestId: string; claimant: { sub: string; verifiedPhone: string; phoneVerified: true } }): Promise<{ claimed: number }>;
  /** Requests this account owns in the product system, newest first. */
  owned(product: PortalProduct, sub: string, limit: number): Promise<OwnedRequest[]>;
  status(product: PortalProduct, r: OwnedRequest, sub: string): Promise<(StatusView & { startsAt?: unknown; endsAt?: unknown }) | null>;
  limiter: RateLimiter;
  clientHash: (ip: string | undefined) => string;
}

const LIST_LIMIT = 20;
const unavailable = (): ApiError => new ApiError(404, 'LINK_NOT_AVAILABLE', 'This link cannot be used');

/** The signed-in patient's side of V6 B04. Nothing here searches by phone or takes a request id from the caller. */
export class ProviderSitePortalService {
  constructor(private readonly d: PortalDeps) {}

  private async hit(bucket: string, subject: string, limit: number, windowMs: number): Promise<void> {
    let r: { ok: boolean; retryAfterSec?: number };
    try { r = await this.d.limiter.hit(`psp:${bucket}:${subject}`, limit, windowMs); } catch { throw new ApiError(503, 'TEMPORARILY_UNAVAILABLE', 'Try again later'); }
    if (!r.ok) throw new ApiError(429, 'GROWTH_RATE_LIMITED', 'Too many requests, try again later', { retryAfterSec: r.retryAfterSec });
  }

  async link(who: Patient, body: unknown): Promise<{ linked: true }> {
    await this.hit('link-ip', this.d.clientHash(who.ip), 20, 3_600_000);
    await this.hit('link-sub', who.sub, 10, 3_600_000);
    // decided before the ticket is looked at: the answer says nothing about the ticket and does not burn it
    if (!who.phoneVerified || !who.phone) throw new ApiError(403, 'PHONE_VERIFICATION_REQUIRED', 'Verify your phone number first');
    const o = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    if (!o || Object.keys(o).some((k) => k !== 'ticket') || typeof o.ticket !== 'string') throw new ApiError(400, 'INPUT_INVALID', 'The request is not valid');
    const t = await this.d.redeem(o.ticket);
    if (!t.ok || t.intent !== 'SIGN_IN') throw unavailable();
    const target = readTicketPath(new URL(t.returnUrl).pathname);
    const site = target && (await this.d.site(t.siteId));
    if (!target || !site) throw unavailable();
    let claimed = 0;
    try {
      ({ claimed } = await this.d.claim(target.product, { siteId: t.siteId, organizationId: site.organizationId, requestId: target.requestId, claimant: { sub: who.sub, verifiedPhone: who.phone, phoneVerified: true } }));
    } catch { throw unavailable(); }
    if (claimed < 1) throw unavailable();
    return { linked: true };
  }

  async requests(who: Patient) {
    await this.hit('list-sub', who.sub, 30, 60_000);
    const items: Record<string, unknown>[] = [];
    for (const product of PORTAL_PRODUCTS) {
      for (const r of await this.d.owned(product, who.sub, LIST_LIMIT)) {
        const site = await this.d.site(r.siteId);
        const base = { product: product.toLowerCase(), reference: r.requestId, site: site?.slug ?? null, createdAt: r.createdAt };
        let v: Awaited<ReturnType<PortalDeps['status']>> = null;
        try { v = await this.d.status(product, r, who.sub); } catch { v = null; }
        items.push(v
          ? { ...base, available: true, request: v.request, payment: v.payment, fulfillment: v.fulfillment, release: v.release, updatedAt: v.updatedAt, ...(typeof v.startsAt === 'string' ? { startsAt: v.startsAt } : {}), ...(typeof v.endsAt === 'string' ? { endsAt: v.endsAt } : {}) }
          : { ...base, available: false });
      }
    }
    return { items: items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) };
  }
}
