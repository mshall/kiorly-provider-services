import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { verifyKiorlyRequest } from '@kiorly/contracts';

type Mode = undefined | '409-identity' | '409' | 'timeout' | 'timeout-created' | '5xx' | '422-window' | '422-coverage';

/** In-process fake Kiorly marketplace API. Verifies the HMAC on every request (so client signing is under test). */
export class FakeKiorly {
  server!: Server;
  port = 0;
  providers: any[] = [];
  slots: { startsAt: string; endsAt: string }[] = [];
  /** clinicianId -> slots (overrides `slots` for in-clinic queries): lets a test give each provider a different earliest slot. */
  slotsByClinician = new Map<string, { startsAt: string; endsAt: string }[]>();
  bookings = new Map<string, any>();
  /** GRW-P2-S: provider-sponsored promotion commands. `promotionMode`: 'refuse:BUDGET_EXHAUSTED' (409 with that code on reserve), 'down' (503), 'not-applied' (the booking answer says the discount was dropped), 'review-refuse' (409 on a review decision). */
  promotionMode: string | undefined; promotionReservations = new Map<string, any>(); promotionReviews: any[] = [];
  holds = new Map<string, any>();
  calls: { method: string; path: string; body: any; headers: Record<string, any> }[] = [];
  /** Milliseconds the Clinic takes to answer POST /bookings (0 = immediately). */
  delayMs = 0;
  deposits = new Map<string, any>();
  payouts = new Map<string, any>();
  /** COM-2: commission rate views pushed to POST /commission-rates, in order. */
  commissionRates: any[] = [];
  reviewPushes: any[] = [];
  profileViews: any[] = [];
  consentPushes: { patientId: string; consents: any[] }[] = [];
  /** patient ids the clinic does not know: POST /patients/:id/consents answers 404 for them (stale KiorlyPatientLink). */
  unknownPatients = new Set<string>();
  bookingMode: Mode;
  holdMode: Mode;
  /** GRW-P1-G: a hold on a slot (clinician + start) that is already held answers 409 SLOT_TAKEN with alternatives, like the Clinic's transactional hold. */
  exclusiveHolds = false;
  /** Minutes the fake Clinic gives a hold (the real one: CLINIC_SLOT_HOLD_MINUTES, default 5, clamped 2 to 15). */
  holdMinutes = 5;
  /** Rev 2.3 (contracts 1.5.0): '422-coverage' answers every HOME slot query with 422 OUT_OF_COVERAGE regardless of the provider's coverage list. */
  slotsMode: Mode;
  carePlanMode: undefined | '422-not-offered' | '403-plans-off';
  carePlanAvailabilityCalls: any[] = [];
  carePlanRequests = new Map<string, any>();
  /** KNLAB01 (contracts 1.6.0): lab status pushes received at POST /lab-orders/:orderId/status, in order. `labStatusMode` makes the clinic answer 5xx (retry) or 404 (permanent). */
  labStatusPushes: { orderId: string; body: any }[] = [];
  labStatusMode: undefined | '5xx' | '404';
  /** Contracts 1.18.0: lab events about a Clinic-issued order, posted to POST /lab-order-documents/events, in order. `labEventMode` makes the Clinic answer 5xx (retry) or 404 (unknown order, definitive). */
  labDocEvents: { type: string; eventId?: string; data: any }[] = []; labEventMode: undefined | '5xx' | '404';
  /** eRx doctor notices (contracts 1.23.0): PrescriptionPharmacyChosen posted to POST /erx/events, in order. */
  erxEvents: { type: string; eventId?: string; data: any }[] = [];
  /** appointmentId -> visitAddress carried from the hold (Kiorly stores it encrypted; the fake keeps it so tests can assert what was sent). */
  addresses = new Map<string, any>();
  /** Link registry (contracts 1.11.0): code -> record served at GET /referral-links[/:code]. Empty = every code is unknown (404 REFERRAL_LINK_NOT_FOUND). */
  referralLinks = new Map<string, { code: string; orgRef: string; clinicRef: string | null; ownerScope: string; channelKind: string; status: 'ACTIVE' | 'PAUSED' | 'REVOKED'; createdAt: string; updatedAt: string; revokedAt: string | null }>();
  /** Kiorly admin market launch (ADR-060): the Clinic's signed /markets routes, simulated in memory. */
  markets: any[] = []; marketAudit = new Map<string, any[]>(); marketWrites: { method: string; path: string; body: any }[] = [];
  /** 'scope' = 403 MARKET_ADMIN_SCOPE_REQUIRED, '5xx' = the Clinic is down. */
  marketsMode: undefined | 'scope' | '5xx';
  /** Kiorly admin plans: the Clinic's public catalogue (GET /api/v1/public/plans, unsigned) and its signed /plans routes, simulated in memory. 'down' = the Clinic answers 503 to both. */
  plansPublic: any = { market: { code: 'EG', currency: 'EGP' }, plans: [] }; planWrites: { method: string; path: string; body: any }[] = []; publicPlanHits = 0;
  plansAdmin: { markets: any[]; plans: any[] } = { markets: [], plans: [] }; plansMode: undefined | 'down' | 'scope' | 'legacy-door';
  /** G-P0-03: answer of POST /waitlist/offers/:offerId/accept|decline. undefined = BOOKED (appointment apt_wl_<offerId>), 'unavailable' = outcome UNAVAILABLE, '5xx' = the Clinic is down. */
  waitlistOfferMode: undefined | 'unavailable' | '5xx';
  getBookingMode: Mode;
  /** Slice C: what the fake Clinic answers to GET /bookings/:ref/queue-estimate. */
  queueEstimate: Record<string, unknown> = { available: false, reason: 'FEATURE_DISABLED' };
  queueEstimateMode: '5xx' | undefined;
  cancelMode: Mode;
  autoConfirm = true;
  rejectReviews: string[] = [];
  depositRefundable: boolean | undefined = true;
  bad = 0;

  async start() {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.port = (this.server.address() as any).port;
    process.env.KIORLY_BASE_URL = `http://127.0.0.1:${this.port}/marketplace/v1`;
    return this;
  }
  async stop() { await new Promise((r) => this.server.close(r)); }
  reset() {
    this.delayMs = 0; this.providers = []; this.slots = []; this.slotsByClinician.clear(); this.bookings.clear(); this.holds.clear(); this.calls = []; this.deposits.clear(); this.payouts.clear(); this.commissionRates = []; this.reviewPushes = []; this.profileViews = []; this.consentPushes = []; this.unknownPatients.clear();
    this.markets = []; this.marketAudit.clear(); this.marketWrites = []; this.marketsMode = undefined;
    this.plansPublic = { market: { code: 'EG', currency: 'EGP' }, plans: [] }; this.planWrites = []; this.publicPlanHits = 0; this.plansAdmin = { markets: [], plans: [] }; this.plansMode = undefined;
    this.slotsMode = undefined; this.carePlanMode = undefined; this.carePlanRequests.clear(); this.carePlanAvailabilityCalls = []; this.addresses.clear(); this.labStatusPushes = []; this.labStatusMode = undefined; this.labDocEvents = []; this.labEventMode = undefined; this.erxEvents = []; this.referralLinks.clear();
    this.promotionMode = undefined; this.promotionReservations.clear(); this.promotionReviews = [];
    this.bookingMode = this.holdMode = this.getBookingMode = this.cancelMode = undefined; this.waitlistOfferMode = undefined; this.autoConfirm = true; this.exclusiveHolds = false; this.holdMinutes = 5; this.queueEstimate = { available: false, reason: 'FEATURE_DISABLED' }; this.queueEstimateMode = undefined; this.rejectReviews = []; this.depositRefundable = true; this.bad = 0;
  }
  callsTo(method: string, pathPart: string) { return this.calls.filter((c) => c.method === method && c.path.includes(pathPart)); }

  private handleMarkets(m: string, path: string, body: any, send: (s: number, b: any) => void) {
    if (this.marketsMode === 'scope') return send(403, { code: 'MARKET_ADMIN_SCOPE_REQUIRED', message: 'This client may not manage markets' });
    if (this.marketsMode === '5xx') return send(503, { message: 'down' });
    const parts = path.split('/').filter(Boolean).slice(1); // after 'markets'
    if (m !== 'GET') this.marketWrites.push({ method: m, path, body });
    if (m === 'GET' && parts.length === 0) return send(200, this.markets);
    if (m === 'GET' && parts[0] === 'country-defaults') return send(200, [{ code: 'SA', nameEn: 'Saudi Arabia', nameAr: 'السعودية', defaultCurrency: 'SAR', defaultTimezone: 'Asia/Riyadh', defaultLocale: 'ar-SA', defaultPhoneRegion: 'SA', weekendDays: [5, 6], enabledLanguages: ['ar', 'en'] }]);
    if (m === 'POST' && parts.length === 0) {
      if (!body?.actor?.id) return send(403, { code: 'ACTOR_REQUIRED', message: 'actor' });
      if (this.markets.some((x) => x.code === body.code)) return send(409, { code: 'MARKET_EXISTS', message: 'exists' });
      const row = { id: `mk_${body.code}`, code: body.code, nameEn: body.nameEn ?? body.code, nameAr: '', status: 'DRAFT', operationalStatus: 'ACTIVE', operability: 'draft', readiness: { taxPack: { ok: false }, crossBorder: { required: false, approved: true }, hostCellKnown: true, commercialConfigured: false, blockers: [{ code: 'TAX_PACK_MISSING', message: 'x' }], canLaunch: false } };
      this.markets.push(row); return send(201, row);
    }
    const mk = this.markets.find((x) => x.id === parts[0]);
    if (!mk) return send(404, { code: 'MARKET_NOT_FOUND', message: 'Market not found' });
    if (m === 'GET' && parts.length === 1) return send(200, { market: mk, legal: { config: {}, crossBorderRequired: false, launchApproved: true, daysUntilExpiry: null }, commercial: { source: 'featureDefaults', config: {} } });
    if (m === 'GET' && parts[1] === 'audit') return send(200, { items: this.marketAudit.get(mk.id) ?? [], nextBefore: null });
    if (m === 'GET' && parts[1] === 'change-requests') return send(200, []);
    if (!body?.actor?.id) return send(403, { code: 'ACTOR_REQUIRED', message: 'actor' });
    if (!body.reason && ['launch', 'pause', 'disable', 'enable'].includes(parts[1]!)) return send(400, { code: 'REASON_REQUIRED', message: 'reason' });
    if (parts[1] === 'launch') {
      if (mk.status === 'LIVE') return send(409, { code: 'MARKET_ALREADY_LIVE', message: 'live' });
      if (!mk.readiness.canLaunch) return send(400, { code: 'TAX_PACK_MISSING', message: 'tax' });
      Object.assign(mk, { status: 'LIVE', operability: 'active' });
      this.marketAudit.set(mk.id, [{ id: 'a1', action: 'LAUNCH', actorId: `kiorly-admin:${body.actor.id}`, reason: body.reason }, ...(this.marketAudit.get(mk.id) ?? [])]);
      return send(200, mk);
    }
    if (parts[1] === 'tax-pack') { mk.readiness = { ...mk.readiness, taxPack: { ok: true }, blockers: [], canLaunch: true }; return send(200, mk); }
    return send(200, mk);
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url!, 'http://x');
    if (req.method === 'GET' && url.pathname === '/api/v1/public/plans') { // the Clinic's unauthenticated public catalogue (no signature)
      this.publicPlanHits++;
      if (this.plansMode === 'down') return this.send(res, 503, { message: 'down' });
      const cc = (url.searchParams.get('market') ?? '').toUpperCase();
      return cc === this.plansPublic.market.code ? this.send(res, 200, this.plansPublic) : this.send(res, 404, { message: `Market ${cc} not found` });
    }
    const v = verifyKiorlyRequest({ headers: req.headers as any, method: req.method!, path: url.pathname, body: raw, secret: 'kx_dev_secret_change_me' });
    if (!v.ok || req.headers['x-kiorly-client-key'] !== 'kx_dev_client') { this.bad++; return this.send(res, 401, { code: 'BAD_HMAC', reason: (v as any).reason }); }
    const path = url.pathname.replace('/marketplace/v1', '');
    const body = raw.length ? JSON.parse(raw.toString()) : undefined;
    this.calls.push({ method: req.method!, path, body, headers: req.headers });
    if (this.delayMs && req.method === 'POST' && path === '/bookings') await new Promise((r) => setTimeout(r, this.delayMs)); // multi-instance tests: a slow Clinic answer
    const m = req.method!;
    const send = (s: number, b: any) => this.send(res, s, b);
    const hang = () => new Promise<void>(() => undefined);

    if (path === '/plans' || path.startsWith('/plans/')) {
      if (this.plansMode === 'down') return send(503, { message: 'down' });
      if (this.plansMode === 'scope') return send(403, { code: 'MARKET_ADMIN_SCOPE_REQUIRED', message: 'This client may not manage plans' });
      if (m === 'GET' && path === '/plans') return send(200, this.plansAdmin);
      if (this.plansMode === 'legacy-door' && !(m === 'PATCH' || (m === 'POST' && path.endsWith('/prices')))) {
        return send(404, { statusCode: 404, message: `Cannot ${m} ${path}` });
      }
      if (!body?.actor?.id) return send(403, { code: 'ACTOR_REQUIRED', message: 'actor' });
      this.planWrites.push({ method: m, path, body });
      if (m === 'POST' && path === '/plans') {
        if (this.plansAdmin.plans.some((x) => x.key === body.key)) return send(409, { code: 'PLAN_KEY_EXISTS', message: 'PlanKey exists' });
        const created = { id: `pl_${String(body.key).toLowerCase()}`, key: body.key, nameEn: body.nameEn, nameAr: body.nameAr ?? '', isPublic: false, visibility: 'DRAFT', sortOrder: body.sortOrder ?? 0, entitlements: [], prices: [] };
        this.plansAdmin.plans.push(created);
        return send(200, created);
      }
      const parts = path.split('/').filter(Boolean);
      const plan = this.plansAdmin.plans.find((x) => x.id === parts[1]);
      if (!plan) return send(404, { code: 'PLAN_NOT_FOUND', message: 'Plan not found' });
      if (m === 'POST' && parts[2] === 'clone') {
        if (this.plansAdmin.plans.some((x) => x.key === body.targetKey)) return send(409, { code: 'PLAN_KEY_EXISTS', message: 'PlanKey exists' });
        const cloned = { ...plan, id: `pl_${String(body.targetKey).toLowerCase()}`, key: body.targetKey, nameEn: body.nameEn ?? `${plan.nameEn} copy`, isPublic: false, visibility: 'DRAFT', prices: [], entitlements: [...(plan.entitlements ?? [])] };
        this.plansAdmin.plans.push(cloned);
        return send(200, { ...cloned, pricesCopied: false });
      }
      if (m === 'PUT' && parts[2] === 'entitlements') {
        plan.entitlements = body.entitlements;
        return send(200, { planId: plan.id, entitlements: plan.entitlements, appliesToExistingSubscribers: true });
      }
      if (m === 'PATCH') { Object.assign(plan, Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'actor'))); return send(200, plan); }
      if (m === 'POST' && parts[2] === 'prices') {
        if (!body.marketId || !this.plansAdmin.markets.some((x) => x.id === body.marketId)) return send(400, { code: 'UNKNOWN_MARKET', message: 'Unknown marketId' });
        if (!(Number(body.amount) >= 0)) return send(400, { code: 'AMOUNT_INVALID', message: 'amount invalid' });
        if (body.preview) return send(200, { preview: true, priceVersion: 1, supersedes: false, impact: { tenantsAffected: 0, mrrDelta: '0.00' } });
        const row = { id: `pp_${plan.prices.length + 1}`, planId: plan.id, marketId: body.marketId, currency: body.currency, interval: body.interval, unit: body.unit, amount: String(body.amount), includedClinicians: body.includedClinicians ?? 1, extraClinicianAmount: null, cohortKey: null, priceVersion: plan.prices.length + 1, validFrom: body.validFrom ?? new Date().toISOString(), validTo: null };
        plan.prices.push(row); return send(200, { ...row, impact: null });
      }
    }
    if (path === '/markets' || path.startsWith('/markets/')) return this.handleMarkets(m, path, body, send);
    if (m === 'GET' && path === '/providers') {
      const since = url.searchParams.get('updatedSince');
      const items = this.providers.filter((p) => !since || p.updatedAt >= since);
      return send(200, { items, page: 1, pageSize: 100, total: items.length });
    }
    if (m === 'GET' && path === '/referral-links') {
      const since = url.searchParams.get('updatedSince');
      const items = [...this.referralLinks.values()].filter((l) => !since || l.updatedAt >= since).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
      return send(200, { items, nextCursor: null });
    }
    if (m === 'GET' && /^\/referral-links\/[^/]+$/.test(path)) {
      const rec = this.referralLinks.get(path.split('/')[2]!.toUpperCase());
      return rec ? send(200, rec) : send(404, { statusCode: 404, code: 'REFERRAL_LINK_NOT_FOUND', message: 'No referral link with this code' });
    }
    if (m === 'GET' && /^\/clinics\/[^/]+\/slots$/.test(path)) {
      const loc = url.searchParams.get('serviceLocation') ?? 'IN_CLINIC';
      const district = url.searchParams.get('district');
      if (loc === 'HOME') {
        if (!district) return send(400, { code: 'DISTRICT_REQUIRED', message: 'district required for HOME' });
        const prov = this.providers.find((p) => p.clinicianId === url.searchParams.get('clinicianId'));
        const covered: string[] = prov?.coverageDistricts ?? [];
        if (this.slotsMode === '422-coverage' || (covered.length && !covered.includes(district))) return send(422, { statusCode: 422, code: 'OUT_OF_COVERAGE', message: 'District is not covered', district, alternatives: [] });
        return send(200, { slots: this.slots.map((s) => ({ ...s, serviceLocation: 'HOME', district })) });
      }
      const own = this.slotsByClinician.get(url.searchParams.get('clinicianId') ?? '');
      return send(200, { slots: (own ?? this.slots).map((s) => ({ ...s, serviceLocation: 'IN_CLINIC', district: null })) });
    }
    if (m === 'POST' && path === '/holds') {
      if (this.holdMode === '409') return send(409, { code: 'SLOT_TAKEN', message: 'Slot not available', alternatives: this.slots.slice(1, 4) });
      if (this.holdMode === '5xx') return send(503, { message: 'down' });
      if (this.exclusiveHolds && [...this.holds.values()].some((h) => h.clinicianId === body.clinicianId && h.startsAt === body.startsAt)) return send(409, { code: 'SLOT_TAKEN', message: 'Slot not available', alternatives: this.slots.filter((x) => x.startsAt !== body.startsAt).slice(0, 3) });
      const prov = this.providers.find((p) => p.clinicianId === body.clinicianId);
      const fee = prov?.provider?.fees?.find((f: any) => f.appointmentTypeId === body.typeId);
      const homeType = (fee?.serviceLocation ?? (prov?.serviceLocations?.length === 1 ? prov.serviceLocations[0] : 'IN_CLINIC')) === 'HOME';
      if (homeType) {
        if (!body.visitAddress?.district) return send(422, { code: 'VISIT_ADDRESS_REQUIRED', message: 'visitAddress required for HOME visit types' });
        const covered: string[] = prov?.coverageDistricts ?? [];
        if (this.holdMode === '422-coverage' || (covered.length && !covered.includes(body.visitAddress.district))) return send(422, { statusCode: 422, code: 'OUT_OF_COVERAGE', message: 'District is not covered', district: body.visitAddress.district });
      }
      const id = `hold_${this.holds.size + 1}`;
      const h = { id, ...body, expiresAt: new Date(Date.now() + this.holdMinutes * 60_000).toISOString() };
      this.holds.set(body.externalRef, h);
      return send(201, h);
    }
    if (m === 'DELETE' && path.startsWith('/holds/')) return send(200, { ok: true });
    const wo = path.match(/^\/waitlist\/offers\/([^/]+)\/(accept|decline)$/);
    if (m === 'POST' && wo) { // Clinic marketplace-waitlist.service acceptOffer / declineOffer
      if (this.waitlistOfferMode === '5xx') return send(503, { message: 'down' });
      if (wo[2] === 'decline') return send(200, { offerId: wo[1], outcome: 'DECLINED', appointmentId: null });
      return send(200, this.waitlistOfferMode === 'unavailable' ? { offerId: wo[1], outcome: 'UNAVAILABLE', appointmentId: null } : { offerId: wo[1], outcome: 'BOOKED', appointmentId: `apt_wl_${wo[1]}` });
    }
    const pm = path.match(/^\/promotions\/([^/]+)\/(reserve|release|review-decision)$/);
    if (m === 'POST' && pm) {
      const [, pid, action] = pm;
      if (this.promotionMode === 'down') return send(503, { message: 'down' });
      if (action === 'reserve') {
        if (this.promotionMode?.startsWith('refuse:')) return send(409, { code: this.promotionMode.slice(7), message: 'refused' });
        const prior = this.promotionReservations.get(body.idempotencyKey); if (prior) return send(200, { reservationRef: prior.reservationRef, expiresAt: prior.expiresAt });
        const r = { ...body, promotionId: pid, reservationRef: `prs_fake_${this.promotionReservations.size + 1}`, expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(), state: 'RESERVED' };
        this.promotionReservations.set(body.idempotencyKey, r); return send(200, { reservationRef: r.reservationRef, expiresAt: r.expiresAt });
      }
      if (action === 'release') { const r = [...this.promotionReservations.values()].find((x) => x.reservationRef === body.reservationRef); if (r) r.state = 'RELEASED'; return send(200, { released: !!r }); }
      if (this.promotionMode === 'review-refuse') return send(409, { code: 'REVIEW_ALREADY_DECIDED', message: 'decided' });
      this.promotionReviews.push({ promotionId: pid, ...body }); return send(200, { id: pid, status: 'IN_REVIEW' });
    }
    if (m === 'POST' && path === '/bookings') {
      const key = req.headers['idempotency-key'] as string;
      if (this.bookings.has(key)) return send(200, this.bookings.get(key));
      if (this.bookingMode === '422-coverage') return send(422, { statusCode: 422, code: 'OUT_OF_COVERAGE', message: 'District is not covered anymore' });
      if (this.bookingMode === '409-identity') return send(409, { code: 'PATIENT_IDENTITY_CONFLICT', message: 'phone and national id match different patients' });
      if (this.bookingMode === '409') return send(409, { code: 'SLOT_TAKEN', message: 'taken', alternatives: this.slots.slice(1, 4) });
      if (this.bookingMode === '5xx') return send(502, { message: 'bad gateway' });
      if (this.bookingMode === 'timeout') return hang();
      const b = this.makeBooking(key, body);
      this.bookings.set(key, b);
      if (this.bookingMode === 'timeout-created') return hang();
      return send(201, b);
    }
    if (m === 'GET' && /^\/bookings\/[^/]+\/queue-estimate$/.test(path)) return this.queueEstimateMode === '5xx' ? send(503, {}) : send(200, this.queueEstimate);
    const bm = path.match(/^\/bookings\/([^/]+)(?:\/(cancel|reschedule|deposit-paid))?$/);
    if (bm) {
      const [, ref, action] = bm;
      if (m === 'GET' && !action) {
        if (this.getBookingMode === '5xx') return send(503, {});
        if (this.getBookingMode === 'timeout') return hang();
        const b = this.bookings.get(ref);
        return b ? send(200, b) : send(404, { message: 'Booking not found' });
      }
      const b = this.bookings.get(ref);
      if (!b) return send(404, { message: 'Booking not found' });
      if (action === 'cancel') {
        if (this.cancelMode === '422-window') return send(422, { code: 'CANCELLATION_WINDOW_CLOSED', message: 'window closed' });
        b.status = 'CANCELLED'; b.cancelledBy = 'PATIENT'; b.depositRefundable = this.depositRefundable;
        return send(200, b);
      }
      if (action === 'reschedule') {
        if (this.cancelMode === '409') return send(409, { code: 'SLOT_TAKEN', alternatives: this.slots.slice(0, 3) });
        b.startsAt = body.startsAt; b.endsAt = body.endsAt ?? b.endsAt; b.rescheduleCount++;
        return send(200, b);
      }
      if (action === 'deposit-paid') {
        const ex = this.deposits.get(body.paymentRef);
        if (!ex) this.deposits.set(body.paymentRef, { ref, ...body });
        return send(200, this.deposits.get(body.paymentRef));
      }
    }
    if (m === 'POST' && path === '/lab-order-documents/events') {
      if (this.labEventMode === '5xx') return send(503, {});
      if (this.labEventMode === '404') return send(404, { code: 'LAB_ORDER_UNKNOWN' });
      this.labDocEvents.push({ type: body.type, eventId: body.eventId, data: body.data });
      return send(200, { applied: true, type: body.type });
    }
    if (m === 'POST' && path === '/erx/events') {
      this.erxEvents.push({ type: body.type, eventId: body.eventId, data: body.data });
      return send(200, { outcome: 'APPLIED' });
    }
    if (m === 'POST' && /^\/lab-orders\/[^/]+\/status$/.test(path)) {
      if (this.labStatusMode === '5xx') return send(503, {});
      if (this.labStatusMode === '404') return send(404, { code: 'LAB_HANDOFF_NOT_FOUND' });
      this.labStatusPushes.push({ orderId: decodeURIComponent(path.split('/')[2]), body });
      return send(200, { applied: true, status: body.status });
    }
    if (m === 'POST' && path === '/care-plan-availability') {
      this.carePlanAvailabilityCalls.push(body);
      if (this.carePlanMode === '403-plans-off') return send(403, { code: 'FEATURE_DISABLED', key: 'clinic.session_plans', message: 'off' });
      if (body.plan?.kind === 'WEEKS' && ![1, 2, 3].includes(body.plan.weeks)) return send(400, { code: 'PLAN_WEEKS_INVALID', message: 'Choose 1, 2 or 3 weeks' });
      const day = (n: number) => new Date(Date.parse(`${body.plan.startDate}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
      const days = Array.from({ length: 7 }, (_, n) => ({ date: day(n), slots: n === 2 ? [] : [{ startsAt: `${day(n)}T08:00:00.000Z`, endsAt: `${day(n)}T08:30:00.000Z` }] }));
      return send(200, { timezone: 'Africa/Cairo', location: body.typeId === 'typ_clinic' ? 'CLINIC' : 'HOME', plan: { kind: body.plan.kind, from: day(0), to: day(7), visitsWanted: 2, perWeek: 2, periodDays: null }, days, suggestion: [days[0]!.slots[0]!.startsAt, days[4]!.slots[0]!.startsAt], shortfall: 0 });
    }
    if (m === 'POST' && path === '/care-plan-requests') {
      if (this.carePlanMode === '403-plans-off') return send(403, { code: 'FEATURE_DISABLED', key: 'clinic.session_plans', message: 'off' });
      if (this.carePlanMode === '422-not-offered') return send(422, { code: 'CARE_PLANS_NOT_OFFERED', message: 'provider does not offer care plans' });
      const ex = this.carePlanRequests.get(body.requestRef);
      if (ex) return send(200, ex.ack);
      const ack = { requestRef: body.requestRef, status: 'RECEIVED', carePlanId: null };
      this.carePlanRequests.set(body.requestRef, { body, ack });
      return send(200, ack);
    }
    if (m === 'POST' && path === '/commission-rates') { this.commissionRates.push(body); return send(200, { applied: true }); }
    if (m === 'POST' && path === '/payouts') {
      const ex = this.payouts.get(body.payoutRef);
      if (!ex) this.payouts.set(body.payoutRef, body);
      return send(200, this.payouts.get(body.payoutRef));
    }
    if (m === 'POST' && path === '/reviews/aggregate') {
      this.reviewPushes.push(body);
      return send(200, { accepted: body.reviews.length, rejected: body.reviews.filter((r: any) => this.rejectReviews.includes(r.reviewId)).map((r: any) => ({ reviewId: r.reviewId, reason: 'NOT_A_COMPLETED_VISIT' })) });
    }
    if (m === 'POST' && path === '/analytics/profile-views') { this.profileViews.push(body); return send(200, { accepted: body.items.length, rejected: [] }); }
    const cp = path.match(/^\/patients\/([^/]+)\/consents$/);
    if (m === 'POST' && cp && this.unknownPatients.has(cp[1])) return send(404, { code: 'PATIENT_NOT_FOUND' });
    if (m === 'POST' && cp) { this.consentPushes.push({ patientId: cp[1], consents: body.consents }); return send(200, body.consents); }
    const dl = path.match(/^\/deposit-links\/([^/]+)\/paid$/);
    if (m === 'POST' && dl) { this.deposits.set(body.paymentRef, { link: dl[1], ...body }); return send(200, { ok: true }); }
    return send(404, { message: `no route ${m} ${path}` });
  }

  makeBooking(key: string, body: any) {
    const hold = [...this.holds.values()].find((h) => h.externalRef === body.holdExternalRef);
    if (body.serviceLocation === 'HOME' && hold?.visitAddress) this.addresses.set(`apt_${this.bookings.size + 1}`, hold.visitAddress);
    return {
      serviceLocation: body.serviceLocation ?? 'IN_CLINIC',
      appointmentId: `apt_${this.bookings.size + 1}`, clinicId: body.clinicId, clinicianId: body.clinicianId, patientId: `pat_${body.patient.phone}`, typeId: body.typeId, startsAt: body.startsAt, endsAt: body.endsAt,
      status: this.autoConfirm ? 'CONFIRMED' : 'SCHEDULED', externalReference: key, bookingSource: 'KIORLY_MARKETPLACE', marketplaceConfirmationDueAt: this.autoConfirm ? null : new Date(Date.now() + 3600_000).toISOString(),
      cancelledBy: null, cancellationReason: null, depositRefundable: null, rescheduleCount: 0,
      ...(body.sponsoredDiscount ? { sponsoredDiscount: this.promotionMode === 'not-applied' ? { applied: false, promotionId: body.sponsoredDiscount.promotionId, reservationRef: body.sponsoredDiscount.reservationRef, reason: 'NOT_NEW_TO_CLINIC' } : { applied: true, promotionId: body.sponsoredDiscount.promotionId, reservationRef: body.sponsoredDiscount.reservationRef, amountMinor: body.sponsoredDiscount.amountMinor, currency: body.sponsoredDiscount.currency } } : {}),
    };
  }
  private send(res: ServerResponse, status: number, body: any) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  /** A Kiorly PublishedProviderDto (shape of marketplace-provider-profile.service.ts). */
  static provider(o: { market?: string; profession?: string; edition?: string; serviceLocations?: string[]; coverageDistricts?: string[]; assignsClinician?: boolean; register?: string; homeSurcharge?: number; feeServiceLocation?: string; id?: string; clinicId?: string; clinicianId?: string; status?: string; specialty?: string; nameEn?: string; nameAr?: string; area?: string; governorate?: string; fee?: number; updatedAt?: string; tenantId?: string; lat?: number; lng?: number; gender?: string; languages?: string[]; depositAmount?: number; depositRequired?: boolean; typeId?: string }) {
    const id = o.id ?? 'lst_1';
    return {
      ...(o.market ? { market: o.market } : {}), ...(o.profession ? { profession: o.profession } : {}), ...(o.edition ? { edition: o.edition } : {}), ...(o.serviceLocations ? { serviceLocations: o.serviceLocations } : {}), ...(o.coverageDistricts ? { coverageDistricts: o.coverageDistricts } : {}),
      ...(o.assignsClinician !== undefined ? { assignsClinician: o.assignsClinician } : {}), ...(o.register ? { verification: { register: o.register } } : {}),
      listingId: id, tenantId: o.tenantId ?? 'tn_1', clinicId: o.clinicId ?? 'cl_1', clinicianId: o.clinicianId ?? 'dr_1', status: o.status ?? 'LIVE', completenessPercent: 90, updatedAt: o.updatedAt ?? new Date().toISOString(),
      provider: { displayNameEn: o.nameEn ?? 'Dr Sara Hassan', displayNameAr: o.nameAr ?? 'د. سارة حسن', specialty: o.specialty ?? 'dermatology', languages: o.languages ?? ['ar', 'en'], gender: o.gender ?? 'FEMALE', governorate: o.governorate ?? 'Cairo', area: o.area ?? 'Maadi', cancellationPolicy: { hoursBefore: 'NEEDS_HUMAN' },
        fees: [{ appointmentTypeId: o.typeId ?? 'typ_1', nameEn: 'Consultation', nameAr: 'كشف', amount: o.fee ?? 300, currency: 'EGP', ...(o.depositAmount ? { depositAmount: o.depositAmount } : {}), ...(o.depositRequired ? { depositRequired: true } : {}), ...(o.feeServiceLocation ? { serviceLocation: o.feeServiceLocation } : {}), ...(o.homeSurcharge !== undefined ? { homeSurcharge: o.homeSurcharge } : {}) }], payers: [] },
      clinic: { nameEn: 'Nile Clinic', nameAr: 'عيادة النيل', addressEn: '1 Street Maadi', addressAr: 'شارع ١ المعادي', latitude: o.lat ?? 29.96, longitude: o.lng ?? 31.25, phone: '+20221234567', logoUrl: null, clinicalSpecialty: o.specialty ?? 'dermatology', parking: true, wheelchairAccess: true, amenities: [], photos: [] },
    };
  }
}


/** Event payloads (`data`) as the kiorly-contracts 1.5.0 schemas define them; tests pass these to `ctx.webhook(type, data)`. Never any address/phone. */
export const homeEvents = {
  assigned: (o: { bookingId: string; appointmentId?: string; clinicId?: string; name?: string; badge?: string; profession?: string }) => ({
    appointmentId: o.appointmentId ?? 'apt_1', clinicId: o.clinicId ?? 'cl_1', externalReference: o.bookingId, serviceLocation: 'HOME',
    assignee: { clinicianId: 'clin_9', displayName: o.name ?? 'Nurse Mona Adel', photoUrl: 'https://cdn.kiorly.test/p/clin_9.jpg', badge: o.badge ?? 'Verified nurse', profession: o.profession ?? 'NURSE' }, assignedAt: new Date().toISOString(),
  }),
  enRoute: (o: { bookingId: string; appointmentId?: string; clinicId?: string; etaMinutes?: number }) => ({
    appointmentId: o.appointmentId ?? 'apt_1', clinicId: o.clinicId ?? 'cl_1', externalReference: o.bookingId, serviceLocation: 'HOME', enRouteAt: new Date().toISOString(), ...(o.etaMinutes !== undefined ? { etaMinutes: o.etaMinutes } : {}),
  }),
  abortedUnsafe: (o: { bookingId: string; appointmentId?: string; clinicId?: string; district?: string }) => ({
    appointmentId: o.appointmentId ?? 'apt_1', clinicId: o.clinicId ?? 'cl_1', externalReference: o.bookingId, serviceLocation: 'HOME', abortedAt: new Date().toISOString(), reasonCategory: 'UNSAFE_ENVIRONMENT', noShow: false, depositAction: 'HOLD_FOR_REVIEW', ...(o.district ? { district: o.district } : {}),
  }),
  safetyAlert: (o: { alertId?: string; bookingId?: string; appointmentId?: string; clinicId?: string; kind?: 'TIMER_EXPIRED' | 'SOS' | 'UNSAFE_ABORT'; raisedAt?: string; district?: string; deliverTo?: string[] }) => ({
    alertId: o.alertId ?? 'alert_1', clinicId: o.clinicId ?? 'cl_1', appointmentId: o.appointmentId ?? 'apt_1', ...(o.bookingId ? { externalReference: o.bookingId } : {}), kind: o.kind ?? 'SOS', raisedAt: o.raisedAt ?? new Date().toISOString(),
    deliverTo: o.deliverTo ?? ['ORG_SAFETY_CONTACT', 'KIORLY_OPS'], deliverWithinSeconds: 60, ...(o.district ? { district: o.district } : {}),
  }),
  carePlanConfirmed: (o: { carePlanId?: string; requestRef: string; clinicId?: string; visits: { appointmentId: string; startsAt: string; endsAt: string }[] }) => ({
    carePlanId: o.carePlanId ?? 'cp_1', clinicId: o.clinicId ?? 'cl_1', requestRef: o.requestRef, edition: 'NURSE', confirmedAt: new Date().toISOString(), visits: o.visits,
  }),
  carePlanEnded: (o: { carePlanId?: string; requestRef?: string; clinicId?: string; reason?: string; completed?: number; cancelledAppointmentIds?: string[] }) => ({
    carePlanId: o.carePlanId ?? 'cp_1', clinicId: o.clinicId ?? 'cl_1', requestRef: o.requestRef ?? null, endedAt: new Date().toISOString(), reason: o.reason ?? 'COMPLETED', visitsCompleted: o.completed ?? 0, cancelledAppointmentIds: o.cancelledAppointmentIds ?? [],
  }),
};
