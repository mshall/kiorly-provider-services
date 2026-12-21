import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PARTNER_API_PATH, PARTNER_DEV_DEFAULTS, PARTNER_WEBHOOK_PATH, signWebhook, verifyKiorlyRequest } from '@kiorly/contracts';

/** The strict inbound-order validator of the REAL lab, built from the ratified contract (kiorly-lab.v1.openapi.json, 0.3.0). */
function inboundOrderValidator() {
  const spec = JSON.parse(readFileSync(createRequire(__filename).resolve('@kiorly/contracts/openapi/kiorly-lab.v1.openapi.json'), 'utf8'));
  const req = createRequire(createRequire(__filename).resolve('@kiorly/contracts/package.json')); // the Ajv the contracts package itself uses
  const AjvCls = req('ajv'); const fmt = req('ajv-formats');
  const ajv = new (AjvCls.default ?? AjvCls)({ strict: false, allErrors: true });
  (fmt.default ?? fmt)(ajv);
  const fix = (n: any): any => (Array.isArray(n) ? n.map(fix) : n && typeof n === 'object' ? Object.fromEntries(Object.entries(n).map(([k, v]) => [k, k === '$ref' ? String(v).replace('#/components/schemas/', '#/$defs/') : fix(v)])) : n);
  const defs = fix(spec.components.schemas);
  return ajv.compile({ ...defs.InboundLabOrder, $defs: defs });
}

export type PartnerKind = 'pharmacy' | 'lab';
/** Shapes and paths mirror the REAL Kiorly Pharmacy / Lab APIs (kiorly-contracts 1.4.0 PARTNER_API_PATH / PARTNER_DEV_DEFAULTS). */
const CFG = {
  pharmacy: { base: PARTNER_API_PATH.pharmacy, ...PARTNER_DEV_DEFAULTS.pharmacy, env: 'KIORLY_PHARMACY_BASE_URL', webhookPath: PARTNER_WEBHOOK_PATH.pharmacy },
  lab: { base: PARTNER_API_PATH.lab, ...PARTNER_DEV_DEFAULTS.lab, env: 'KIORLY_LAB_BASE_URL', webhookPath: PARTNER_WEBHOOK_PATH.lab },
} as const;

/** In-process fake of the Kiorly Pharmacy / Kiorly Lab APIs (contract-faithful; the REAL services are exercised by e2e/). Verifies HMAC on every request. */
export class FakePartner {
  server!: Server;
  port = 0;
  calls: { method: string; path: string; body: any; headers: Record<string, any> }[] = [];
  orders = new Map<string, any>();
  orderMode: undefined | 'reject' | '5xx' | 'timeout';
  rxMode: 'VALID' | 'INVALID' | 'PENDING' = 'VALID';
  cancelMode: undefined | '409';
  slots: { startsAt: string; endsAt: string }[] = [];
  bad = 0;
  /** Lab only: bodies that failed the contract's strict inbound-order schema (must stay empty), and the chain-of-custody the fake serves for nurse orders. */
  contractViolations: string[] = [];
  custody: { label: string; type: string; occurredAt: string; by: 'NURSE' | 'LAB'; temperatureC?: number }[] = [];
  private validateOrder: any = null;
  orderClients = new Map<string, string>();
  /** Lab only (1.18.0): LabOrderIssued/Cancelled/Superseded envelopes and critical acknowledgements received; modes make the lab refuse them. */
  labOrderEvents: any[] = []; resultDeliveryEvents: any[] = []; resultDeliveryMode: undefined | 'reject'; criticalAcks: any[] = []; orderEventMode: undefined | 'reject'; ackMode: undefined | '404'; facilityDecisions: any[] = []; facilityMode: undefined | 'refuse';
  /** The partner switched its own flag OFF (pharmacy.kiorly_orders / lab.kiorly_bookings): every call answers 403 FEATURE_DISABLED. */
  flagOff = false;
  catalogue = [
    { pharmacyId: 'ph_1', sku: 'PARA500', name: 'Paracetamol 500mg', nameAr: 'باراسيتامول ٥٠٠', activeIngredient: 'paracetamol', strength: '500mg', form: 'tablet', formAr: 'أقراص', priceMinor: 2500, rxRequired: false, controlled: false, available: true },
    { pharmacyId: 'ph_1', sku: 'AMOX500', name: 'Amoxicillin 500mg', strength: '500mg', form: 'capsule', priceMinor: 8000, rxRequired: true, controlled: false, available: true },
    { pharmacyId: 'ph_1', sku: 'VITC', name: 'Vitamin C 1000mg', strength: '1000mg', form: 'effervescent tablet', priceMinor: 4000, rxRequired: false, controlled: false, available: true },
    { pharmacyId: 'ph_1', sku: 'CTRL1', name: 'Controlled substance', priceMinor: 9999, rxRequired: true, controlled: true, available: true },
    { pharmacyId: 'ph_1', sku: 'OUT1', name: 'Out of stock item', priceMinor: 1000, rxRequired: false, controlled: false, available: false },
  ];
  labTests = [
    { labId: 'lab_1', labName: 'Nile Lab', code: 'CBC', name: 'Complete blood count', nameAr: 'صورة دم كاملة', priceMinor: 15000, sampleType: 'blood', sampleTypeAr: 'دم', homeCollection: true, preparation: 'No preparation needed', preparationAr: 'لا يلزم أي تحضير' },
    { labId: 'lab_1', labName: 'Nile Lab', code: 'TSH', name: 'Thyroid stimulating hormone', priceMinor: 20000, sampleType: 'blood', homeCollection: true },
  ];

  /**
   * `opts` makes this a SECOND partner of the same kind (another tenant): own client key/secret/webhook secret, own pharmacy / lab ids, and it does not touch the
   * env default connection. The registration for it is created by the test (PartnerRegistry.upsert with baseUrl = `url`).
   */
  constructor(public readonly kind: PartnerKind, private readonly opts: { clientKey?: string; clientSecret?: string; webhookSecret?: string; pharmacies?: { id: string; name: string }[]; setEnv?: boolean; nurseClientKey?: string; nurseClientSecret?: string } = {}) {}
  get nurseKey() { return this.opts.nurseClientKey ?? PARTNER_DEV_DEFAULTS.labNurse.clientKey; }
  get nurseSecret() { return this.opts.nurseClientSecret ?? PARTNER_DEV_DEFAULTS.labNurse.clientSecret; }
  get url() { return `http://127.0.0.1:${this.port}`; }
  get cfg() { return { ...CFG[this.kind], ...(this.opts.clientKey ? { clientKey: this.opts.clientKey } : {}), ...(this.opts.clientSecret ? { clientSecret: this.opts.clientSecret } : {}), ...(this.opts.webhookSecret ? { webhookSecret: this.opts.webhookSecret } : {}) }; }
  async start() {
    if (this.kind === 'lab') this.validateOrder = inboundOrderValidator();
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.port = (this.server.address() as any).port;
    if (this.opts.setEnv !== false) process.env[CFG[this.kind].env] = `http://127.0.0.1:${this.port}`; // host only: the client appends the contract path
    return this;
  }
  async stop() { await new Promise((r) => this.server.close(r)); }
  reset() { this.labOrderEvents = []; this.resultDeliveryEvents = []; this.resultDeliveryMode = undefined; this.criticalAcks = []; this.orderEventMode = undefined; this.ackMode = undefined; this.facilityDecisions = []; this.facilityMode = undefined; this.calls = []; this.orders.clear(); this.orderMode = undefined; this.rxMode = 'VALID'; this.cancelMode = undefined; this.slots = []; this.bad = 0; this.flagOff = false; this.contractViolations = []; this.custody = []; this.orderClients.clear(); }
  callsTo(method: string, part: string) { return this.calls.filter((c) => c.method === method && c.path.includes(part)); }

  /** Body + headers of a partner -> Kiorly outbox webhook, signed with the partner webhook secret. */
  event(type: string, data: Record<string, unknown>, o: { eventId?: string; aggregateId?: string; aggregateType?: string } = {}) {
    const body = JSON.stringify({ eventId: o.eventId ?? `pev_${Math.random().toString(36).slice(2)}`, type, aggregateType: o.aggregateType ?? (type.startsWith('Lab') ? 'LabReport' : 'PharmacyOrder'), aggregateId: o.aggregateId ?? String(data.orderId), target: 'KIORLY', occurredAt: new Date().toISOString(), data });
    const s = signWebhook({ secret: this.cfg.webhookSecret, body, eventType: type, clientKey: this.cfg.clientKey });
    return { path: this.cfg.webhookPath, headers: { ...s.headers, 'content-type': 'application/json' }, body };
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url!, 'http://x');
    const key = String(req.headers['x-kiorly-client-key'] ?? '');
    // lab: the KIORLY_BOOKING client and (KNLAB01) the KIORLY_NURSE client are two registrations of the same lab
    const secret = key === this.cfg.clientKey ? this.cfg.clientSecret : this.kind === 'lab' && key === this.nurseKey ? this.nurseSecret : '';
    const v = verifyKiorlyRequest({ headers: req.headers as any, method: req.method!, path: url.pathname, body: raw, secret });
    const send = (s: number, b: any) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (!secret || !v.ok) { this.bad++; return send(401, { code: 'BAD_HMAC' }); }
    const path = url.pathname.replace(this.cfg.base, '');
    if (!url.pathname.startsWith(this.cfg.base)) { this.bad++; return send(404, { code: 'WRONG_BASE_PATH' }); }
    const body = raw.length ? JSON.parse(raw.toString()) : undefined;
    this.calls.push({ method: req.method!, path, body, headers: req.headers });
    const m = req.method!;
    if (this.flagOff) return send(403, { statusCode: 403, code: 'FEATURE_DISABLED', key: this.kind === 'pharmacy' ? 'pharmacy.kiorly_orders' : 'lab.kiorly_bookings', scope: 'org' });
    const hang = () => new Promise<void>(() => undefined);

    if (this.kind === 'pharmacy') {
      if (m === 'GET' && path === '/pharmacies') return send(200, { items: this.opts.pharmacies ? this.opts.pharmacies.map((p) => ({ id: p.id, name: p.name, delivery: { enabled: true, feeMinor: 3000 }, pickup: true })) : [{ id: 'ph_1', name: 'Nile Pharmacy', delivery: { enabled: true, feeMinor: 3000, radiusKm: 8 }, pickup: true, prepMinutes: 20 }, { id: 'ph_2', name: 'Pickup Only', delivery: { enabled: false, feeMinor: 0 }, pickup: true }] });
      if (m === 'GET' && path === '/catalogue') { const q = (url.searchParams.get('q') ?? '').toLowerCase(); return send(200, { items: this.catalogue.filter((i) => !q || i.name.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q) || ((i as any).nameAr ?? '').includes(q)) }); }
      if (m === 'POST' && path === '/catalogue/quote') {
        const items = body.items.map((l: any) => { const c = this.catalogue.find((x) => x.sku === l.sku); return c ? { sku: c.sku, name: c.name, ...((c as any).nameAr ? { nameAr: (c as any).nameAr } : {}), ...(c.strength ? { strength: c.strength } : {}), ...(c.form ? { form: c.form } : {}), ...((c as any).formAr ? { formAr: (c as any).formAr } : {}), qty: l.qty, unitPriceMinor: c.priceMinor, rxRequired: c.rxRequired, controlled: c.controlled, available: c.available } : { sku: l.sku, name: 'unknown', qty: l.qty, unitPriceMinor: 0, rxRequired: false, controlled: false, available: false }; });
        return send(200, { items, delivery: { feeMinor: body.delivery?.method === 'DELIVERY' ? 3000 : 0 } });
      }
      if (m === 'POST' && path === '/orders') {
        const key = body.orderId as string; // the real pharmacy is idempotent on orderId (= Kiorly order id = Idempotency-Key)
        if (this.orders.has(key)) return send(200, { ...this.orders.get(key), replayed: true });
        if (this.orderMode === 'timeout') return hang();
        if (this.orderMode === '5xx') return send(503, {});
        if (this.orderMode === 'reject') return send(409, { statusCode: 409, code: 'BRANCH_NOT_OPTED_IN', message: 'Branch is not accepting Kiorly orders' });
        const o = { orderId: key, status: 'RECEIVED', slaDueAt: new Date(Date.now() + 600_000).toISOString() };
        this.orders.set(key, o);
        return send(201, { ...o, replayed: false });
      }
      if (m === 'POST' && path === '/prescriptions/validate') return send(200, { status: this.rxMode, reason: this.rxMode === 'INVALID' ? 'PRESCRIBER_NOT_VERIFIED' : undefined });
      if (m === 'POST' && /^\/orders\/[^/]+\/cancel$/.test(path)) return this.cancelMode === '409' ? send(409, { code: 'ALREADY_DISPENSED' }) : send(201, { status: 'CANCELLED' });
    } else {
      if (m === 'GET' && path === '/tests') { const q = (url.searchParams.get('q') ?? '').toLowerCase(); return send(200, { items: this.labTests.filter((t) => !q || t.name.toLowerCase().includes(q) || t.code.toLowerCase() === q || ((t as any).nameAr ?? '').includes(q)) }); }
      if (m === 'POST' && path === '/tests/quote') return send(200, { tests: body.testCodes.map((c: string) => this.labTests.find((t) => t.code === c)).filter(Boolean).map((t: any) => ({ code: t.code, name: t.name, ...(t.nameAr ? { nameAr: t.nameAr } : {}), priceMinor: t.priceMinor })), collectionFeeMinor: body.collectionType === 'HOME' ? 5000 : 0 });
      if (m === 'GET' && /^\/labs\/[^/]+\/slots$/.test(path)) { const f = new Date(url.searchParams.get('from')!).getTime(), t = new Date(url.searchParams.get('to')!).getTime(); return send(200, { slots: this.slots.filter((s) => new Date(s.startsAt).getTime() >= f && new Date(s.startsAt).getTime() <= t) }); }
      if (m === 'GET' && /^\/orders\/[^/]+\/custody$/.test(path)) {
        const ref = decodeURIComponent(path.split('/')[2]);
        if (key !== this.nurseKey) return send(404, { code: 'NOT_AVAILABLE_FOR_CLIENT' });
        const o = this.orders.get(ref);
        if (!o || this.orderClients.get(ref) !== key) return send(404, { code: 'ORDER_NOT_FOUND' });
        const labels = [...new Set(this.custody.map((e) => e.label))];
        return send(200, { sourceRef: ref, orderNumber: o.orderNumber, status: o.status, collectedAt: null, receivedAt: null, specimens: labels.map((l) => ({ label: l, accessionNumber: 'ACC-1', status: 'COLLECTED', custody: this.custody.filter((e) => e.label === l).map(({ label: _l, ...e }) => ({ ...e, temperatureC: e.temperatureC ?? null, location: null })) })) });
      }
      if (m === 'POST' && path === '/orders') {
        if (this.validateOrder && !this.validateOrder(body)) { this.contractViolations.push(JSON.stringify(this.validateOrder.errors?.slice(0, 3))); return send(400, { code: 'VALIDATION_FAILED' }); }
        if (key === this.nurseKey && !body.nurseCollection) return send(400, { code: 'NURSE_COLLECTION_REQUIRED' });
        if (key !== this.nurseKey && body.nurseCollection) return send(400, { code: 'VALIDATION_FAILED' });
        const key2 = body.sourceRef as string; // the real lab is idempotent on (client, sourceRef) and answers 200 with created:false on replay
        if (this.orders.has(key2)) return send(200, { ...this.orders.get(key2), created: false });
        if (this.orderMode === '5xx') return send(503, {});
        if (this.orderMode === 'reject') return send(key === this.nurseKey ? 422 : 409, { statusCode: 409, code: key === this.nurseKey ? 'TWO_IDENTIFIERS_REQUIRED' : 'SLOT_FULL' });
        const o = { orderId: `lbo_${this.orders.size + 1}`, orderNumber: `TL-${this.orders.size + 1}`, status: 'AWAITING_COLLECTION' };
        this.orders.set(key2, o);
        this.orderClients.set(key2, key);
        return send(200, { ...o, created: true });
      }
      // contracts 1.17/1.18: the issuer's order envelope, and the doctor's critical-result acknowledgement (the real lab verifies; this fake only records and answers like it)
      if (m === 'POST' && path === '/facility/decision') { this.facilityDecisions.push(body); if (this.facilityMode === 'refuse') return send(403, { code: 'TWO_REVIEWERS_REQUIRED' }); return send(200, { state: body.action === 'APPROVE' ? 'VERIFIED' : body.action === 'REJECT' ? 'REJECTED' : body.action === 'REVOKE' ? 'REVOKED' : 'SUSPENDED' }); }
      if (m === 'POST' && path === '/result-delivery-events') { this.resultDeliveryEvents.push(body); if (this.resultDeliveryMode === 'reject') return send(400, { code: 'EVENT_CONTRACT_VIOLATION' }); return send(200, { applied: true }); } // kiorly-lab 30bf1be
      if (m === 'POST' && path === '/lab-order-events') { this.labOrderEvents.push(body); if (this.orderEventMode === 'reject') return send(422, { code: 'EVENT_CONTRACT_VIOLATION' }); return send(200, { duplicate: false, status: 'AVAILABLE' }); }
      if (m === 'POST' && path === '/critical-acknowledgements') { this.criticalAcks.push(body); if (this.ackMode === '404') return send(404, { code: 'CRITICAL_ALERT_NOT_FOUND' }); return send(200, { acknowledged: true, duplicate: false }); }
      if (m === 'POST' && /^\/orders\/[^/]+\/cancel$/.test(path)) return this.cancelMode === '409' ? send(409, { code: 'ALREADY_COLLECTED' }) : send(200, { orderId: 'x', status: 'CANCELLED' });
    }
    if (m === 'POST' && path === '/commission-rates') return send(200, { applied: true }); // COM-2: the partner records the rate view Kiorly reports
    return send(404, { message: `no route ${m} ${path}` });
  }
}
