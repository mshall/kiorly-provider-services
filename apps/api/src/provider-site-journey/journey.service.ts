import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { ApiError } from '@kiorly/platform/common/errors';
import type { RateLimiter } from '@kiorly/platform/common/rate-limit';
import type { Resolution } from '../provider-domains/provider-domains-public';
import type { IssueOutcome } from '../provider-site-booking/provider-site-booking-public';
import { PORTAL_PRODUCTS, isPortalProduct, portalLinkReady, ticketPath } from '../provider-site-portal/portal-core';
import { AdapterError, type AdapterGateway, type Operation, type ProductKey, type PublicProjection, type RequestAck, type StatusView } from '../provider-sites/provider-sites-public';
import { parseAvailability, parseCancel, parseCatalog, parseDetail, parseIdempotencyKey, parseQuote, parseRequest, parseRequestId, type Parsed } from './journey-input';
import type { JourneyLimits } from './journey-limits';
import { issueGuestSession, readGuestSession } from './journey-session';

type Headers = Record<string, string | string[] | undefined>;
export const GUEST_SESSION_HEADER = 'x-kiorly-guest-session';

/** The module that must be live in the published projection before a new journey can start for a product. */
export const JOURNEY_MODULES: Record<ProductKey, string> = {
  CLINIC: 'clinic.booking', PHARMACY: 'pharmacy.storefront', LAB: 'lab.booking', DENTAL: 'dental.request', RADIOLOGY: 'radiology.request', NURSING: 'nursing.visit_request',
};
const CLOSED_CODES = new Set(['PRACTICE_SYSTEM_NOT_WIRED', 'CENTRE_UNREACHABLE', 'CENTRE_NOT_LINKED', 'CAPABILITY_UNAVAILABLE', 'CLINIC_NOT_CONNECTED', 'LAB_NOT_CONNECTED', 'PHARMACY_NOT_CONNECTED', 'SITE_NOT_SERVING', 'BOOKING_INACTIVE', 'FEATURE_DISABLED', 'MARKETPLACE_HANDLE_UNAVAILABLE']);

export interface JourneyDeps {
  resolve(headers: Headers): Promise<Resolution>;
  projection(siteId: string): Promise<PublicProjection | null>;
  gateway: AdapterGateway;
  limiter: RateLimiter;
  limits: () => JourneyLimits;
  sessionSecret: () => Buffer | string;
  clientHash: (ip: string | undefined) => string;
  now: () => Date;
  /** V6 B04: issues the single-use ticket (V5-F handoff). Absent: linking is unavailable. */
  issueTicket?: (siteId: string, returnPath: string) => Promise<IssueOutcome>;
}
export interface Caller { headers: Headers; ip: string | undefined }
type Scope = { siteId: string; organizationId: string; branchId: string | null };
type SiteScope = Scope & { market: string };

const closed = (code: string, message = 'This is not available online right now'): ApiError => new ApiError(503, code, message, { closed: true });
const notFound = (): ApiError => new ApiError(404, 'REQUEST_NOT_FOUND', 'Request not found');
const digest = (...p: string[]): string => createHash('sha256').update(p.join('|')).digest('base64url');

/** Only a stable code leaves the server; adapter messages and details may carry internals or data and are dropped. */
export function publicError(e: AdapterError): ApiError {
  if (e.code === 'IDEMPOTENCY_MISMATCH') return new ApiError(409, 'IDEMPOTENCY_MISMATCH', 'This key was used for a different request');
  if (e.code === 'CLIENT_PRICE_REJECTED') return new ApiError(400, 'CLIENT_PRICE_REJECTED', 'The request is not valid');
  if (e.code === 'UNSUPPORTED' || e.code === 'NOT_YET' || e.code === 'NO_ADAPTER') return closed('OPERATION_UNAVAILABLE');
  const code = e.detail?.code;
  if (typeof code !== 'string' || !/^[A-Z][A-Z0-9_]{2,59}$/.test(code) || /^P\d/.test(code)) return closed('TEMPORARILY_UNAVAILABLE');
  if (CLOSED_CODES.has(code)) return closed(code);
  const status = code.endsWith('NOT_FOUND') ? 404 : /_(REQUIRED|INVALID)$/.test(code) ? 400 : 409;
  return new ApiError(status, code, 'The request could not be completed');
}

/** The anonymous patient journey over the adapter gateway. Order of every call: resolve the signed host, then rate limit, session and input, then the adapter. */
export class ProviderSiteJourneyService {
  private readonly log = new Logger('ProviderSiteJourney');
  private readonly inFlight = new Set<string>();
  constructor(private readonly d: JourneyDeps) {}

  private async hit(bucket: string, subject: string, limit: number, windowMs = 60_000): Promise<void> {
    let r: { ok: boolean; retryAfterSec?: number };
    try { r = await this.d.limiter.hit(`psj:${bucket}:${subject}`, limit, windowMs); } catch { throw closed('TEMPORARILY_UNAVAILABLE'); }
    if (!r.ok) throw new ApiError(429, 'GROWTH_RATE_LIMITED', 'Too many requests, try again later', { retryAfterSec: r.retryAfterSec });
  }

  private async site(c: Caller, bucket: string, perIp: number): Promise<SiteScope> {
    // The address limit comes before any lookup, so a flood cannot reach the registry.
    await this.hit(`ip-${bucket}`, this.d.clientHash(c.ip), perIp);
    const r = await this.d.resolve(c.headers);
    // only the canonical host serves; an alias, an unknown host and an unsigned caller get the same closed answer
    if (r.kind !== 'SERVE' || r.action !== 'RENDER') throw new ApiError(404, 'SITE_NOT_AVAILABLE', 'This site is not available');
    return { siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, market: r.market };
  }

  private product(slug: string): ProductKey {
    const p = slug.toUpperCase() as ProductKey;
    if (slug !== slug.toLowerCase() || !Object.prototype.hasOwnProperty.call(JOURNEY_MODULES, p)) throw new ApiError(404, 'PRODUCT_NOT_AVAILABLE', 'Not available on this site');
    return p;
  }

  /** The published view is read fresh; if a product system behind it cannot answer, the page is told it is closed, not that there is nothing. */
  private async projection(siteId: string): Promise<PublicProjection | null> {
    try { return await this.d.projection(siteId); } catch { this.log.warn('journey closed: the published view could not be read'); throw closed('TEMPORARILY_UNAVAILABLE'); }
  }

  /** New journeys need a published, entitled module (read fresh). Returns the locale to answer in. */
  private async published(scope: Scope, product: ProductKey, wanted: string | null): Promise<string> {
    const p = await this.projection(scope.siteId);
    if (!p?.products.some((x) => x.product === product && x.moduleRefs.includes(JOURNEY_MODULES[product]))) throw new ApiError(404, 'PRODUCT_NOT_AVAILABLE', 'Not available on this site');
    if (!this.d.gateway.has(product)) throw closed('OPERATION_UNAVAILABLE');
    return wanted && (p.locales as readonly string[]).includes(wanted) ? wanted : p.defaultLocale;
  }

  private guest(c: Caller, scope: Scope): string {
    const raw = c.headers[GUEST_SESSION_HEADER];
    const sub = readGuestSession(this.d.sessionSecret(), scope.siteId, raw, this.d.now());
    if (!sub) throw new ApiError(401, 'GUEST_SESSION_INVALID', 'Start a new session');
    return sub;
  }

  private async call<T>(scope: Scope, product: ProductKey, op: Operation, locale: string, subjectId: string | null, input: unknown, idempotencyKey?: string): Promise<T> {
    try {
      return await this.d.gateway.call<T>({ siteId: scope.siteId, organizationId: scope.organizationId, branchId: scope.branchId, product, source: 'DIRECT' }, op, { locale, actor: { kind: 'GUEST', ...(subjectId ? { subjectId } : {}) }, ...(idempotencyKey ? { idempotencyKey } : {}) }, input);
    } catch (e) {
      const out = e instanceof AdapterError ? publicError(e) : closed('TEMPORARILY_UNAVAILABLE');
      if (out.getStatus() >= 500) this.log.warn(`journey closed product=${product} op=${op} code=${out.code}`);
      throw out;
    }
  }

  async capabilities(c: Caller) {
    const scope = await this.site(c, 'read', this.d.limits().readPerMinIp);
    const p = await this.projection(scope.siteId);
    if (!p) throw new ApiError(404, 'SITE_NOT_AVAILABLE', 'This site is not available');
    // V6 B04: named only when a link could complete, so the page never offers an action that would fail
    const accountLink = portalLinkReady() && this.d.issueTicket ? PORTAL_PRODUCTS.filter((x) => this.d.gateway.has(x)).map((x) => x.toLowerCase()) : [];
    return { defaultLocale: p.defaultLocale, locales: p.locales, market: scope.market, ...(accountLink.length ? { accountLink } : {}), products: p.products.map((x) => ({ product: x.product.toLowerCase(), open: x.moduleRefs.includes(JOURNEY_MODULES[x.product]) && this.d.gateway.has(x.product) })) };
  }

  async session(c: Caller) {
    const scope = await this.site(c, 'session', this.d.limits().sessionPerMinIp);
    return issueGuestSession(this.d.sessionSecret(), scope.siteId, this.d.now());
  }

  private async read(c: Caller, slug: string, op: Operation, parse: (product: ProductKey) => Parsed<unknown>) {
    const l = this.d.limits();
    const scope = await this.site(c, 'read', l.readPerMinIp);
    const product = this.product(slug);
    const { locale, input } = parse(product);
    const loc = await this.published(scope, product, locale);
    await this.hit('site-read', scope.siteId, l.readPerMinSite);
    return this.call<unknown>(scope, product, op, loc, null, input);
  }
  async catalog(c: Caller, slug: string, body: unknown) { return this.read(c, slug, 'PUBLIC_CATALOG', () => parseCatalog(body)); }
  async detail(c: Caller, slug: string, body: unknown) {
    const found = await this.read(c, slug, 'SERVICE_DETAIL', () => parseDetail(body));
    if (!found) throw new ApiError(404, 'SERVICE_NOT_FOUND', 'Not found');
    return found;
  }
  async availability(c: Caller, slug: string, body: unknown) { return this.read(c, slug, 'AVAILABLE_RESOURCES', (p) => parseAvailability(p, body)); }

  async quote(c: Caller, slug: string, body: unknown) {
    const l = this.d.limits();
    const scope = await this.site(c, 'quote', l.quotePerMinIp);
    const product = this.product(slug);
    const sub = this.guest(c, scope);
    const { locale, input } = parseQuote(product, body);
    const loc = await this.published(scope, product, locale);
    await this.hit('site-quote', scope.siteId, l.quotePerMinSite);
    return this.call<unknown>(scope, product, 'QUOTE', loc, sub, input);
  }

  /** The client's key is only unique for its own session: without the namespace a guessed key would replay another guest's answer. */
  private async once<T>(scope: Scope, product: ProductKey, sub: string, clientKey: string, run: (key: string) => Promise<T>): Promise<T> {
    const key = digest('v1', scope.siteId, product, sub, clientKey);
    if (this.inFlight.has(key)) throw new ApiError(409, 'IN_PROGRESS', 'The first attempt is still running');
    this.inFlight.add(key);
    try { return await run(key); } finally { this.inFlight.delete(key); }
  }

  async request(c: Caller, slug: string, body: unknown, idempotencyKey: unknown) {
    const l = this.d.limits();
    const scope = await this.site(c, 'request', l.requestPerMinIp);
    const product = this.product(slug);
    const sub = this.guest(c, scope);
    const clientKey = parseIdempotencyKey(idempotencyKey);
    const { locale, input } = parseRequest(product, body);
    const loc = await this.published(scope, product, locale);
    return this.once(scope, product, sub, clientKey, async (key) => {
      await this.hit('site-request', scope.siteId, l.requestPerMinSite);
      await this.hit('session-request', digest(scope.siteId, sub), l.requestPerHourSession, 3_600_000);
      await this.hit('phone-request', digest(scope.siteId, input.contact.phone.replace(/\D/g, '')), l.requestPerDayPhone, 86_400_000);
      const a = await this.call<RequestAck>(scope, product, 'REQUEST', loc, sub, input, key);
      return { requestId: a.requestId, correlationId: a.correlationId, state: a.state, expectedResponse: a.expectedResponse, paymentRequired: a.paymentRequired, reservationExpiresAt: a.reservationExpiresAt };
    });
  }

  private view(v: StatusView & { startsAt?: unknown; endsAt?: unknown }) {
    return { requestId: v.requestId, request: v.request, payment: v.payment, fulfillment: v.fulfillment, release: v.release, updatedAt: v.updatedAt, ...(typeof v.startsAt === 'string' ? { startsAt: v.startsAt } : {}), ...(typeof v.endsAt === 'string' ? { endsAt: v.endsAt } : {}) };
  }

  /** Status and cancel do not need the module to be still published: a patient keeps access to a request they already made. The adapter enforces ownership. */
  async status(c: Caller, slug: string, id: string) {
    const scope = await this.site(c, 'status', this.d.limits().statusPerMinIp);
    const product = this.product(slug);
    const sub = this.guest(c, scope);
    const requestId = parseRequestId(id); if (!requestId) throw notFound();
    if (!this.d.gateway.has(product)) throw closed('OPERATION_UNAVAILABLE');
    const v = await this.call<StatusView | null>(scope, product, 'STATUS', 'ar', sub, { requestId });
    if (!v) throw notFound();
    return this.view(v);
  }

  /** V6 B04: a ticket only the session that made the request can ask for; it is useless without a Passport account whose verified phone matches (docs/PROVIDER_SITE_PATIENT_VIEW.md). */
  async portalLink(c: Caller, slug: string, id: string) {
    if (!portalLinkReady()) throw new ApiError(403, 'FEATURE_DISABLED', 'Linking site requests is not enabled in this environment');
    const scope = await this.site(c, 'portal-link', this.d.limits().cancelPerMinIp);
    const product = this.product(slug);
    const sub = this.guest(c, scope);
    if (!isPortalProduct(product)) throw new ApiError(404, 'PRODUCT_NOT_AVAILABLE', 'Not available on this site');
    const requestId = parseRequestId(id); if (!requestId) throw notFound();
    if (!this.d.gateway.has(product) || !this.d.issueTicket) throw closed('OPERATION_UNAVAILABLE');
    await this.hit('session-portal-link', digest(scope.siteId, sub), 10, 3_600_000);
    // ownership first: the adapter answers only the guest session that made the request
    if (!(await this.call<StatusView | null>(scope, product, 'STATUS', 'ar', sub, { requestId }))) throw notFound();
    const path = ticketPath(product, requestId); if (!path) throw notFound();
    const out = await this.d.issueTicket(scope.siteId, path);
    if (!out.ok) throw closed('TEMPORARILY_UNAVAILABLE');
    return { url: out.url, expiresAt: out.record.expiresAt.toISOString() };
  }

  async cancel(c: Caller, slug: string, id: string, body: unknown, idempotencyKey: unknown) {
    const scope = await this.site(c, 'cancel', this.d.limits().cancelPerMinIp);
    const product = this.product(slug);
    const sub = this.guest(c, scope);
    const clientKey = parseIdempotencyKey(idempotencyKey);
    const { locale, input } = parseCancel(body);
    const requestId = parseRequestId(id); if (!requestId) throw notFound();
    if (!this.d.gateway.has(product)) throw closed('OPERATION_UNAVAILABLE');
    return this.once(scope, product, sub, clientKey, async (key) => this.view(await this.call<StatusView>(scope, product, 'CANCEL', locale ?? 'ar', sub, { requestId, ...input }, key)));
  }
}
