/**
 * V6-B11 guard (V6-K matrix A12): every request a public provider page can send must reach a staff inbox, or be a gap written down in docs/PROVIDER_SITE_INBOX_GAPS.json.
 * Nothing here is declared by hand: each product sends a real request through its adapter, and the PRODUCTION wiring of ProviderSiteWorklistModule is asked what staff
 * see. A new product, a lost source, a new gap or a closed gap all fail this file. It proves the path to the website worklist only, not arrival in a product's own system.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildWorld as labWorld, at as labAt, GUEST as labGuest, CONTACT as labContact, SITE_A as LAB_SITE } from '../provider-site-lab/lab-site.testkit';
import { refOf as labRef } from '../provider-site-lab/lab-site-core';
import { build as clinicBuild, SITE_A as CLINIC_SITE, at, slot, guest as clinicGuest } from '../provider-site-clinic/clinic-site.testkit';
import { refOf as clinicRef } from '../provider-site-clinic/clinic-site-core';
import { build as dentalBuild, SITE_A as DENTAL_SITE, T0 as DENTAL_T0, at as dentalAt } from '../provider-site-dental/dental-site.testkit';
import { encodeSlotRef } from '../provider-site-dental/dental-site-core';
import { build as pharmacyBuild, SITE_A as PHARMACY_SITE, guest as pharmacyGuest } from '../provider-site-pharmacy/pharmacy-site.testkit';
import { refOf as pharmacyRef } from '../provider-site-pharmacy/pharmacy-site-core';
import { buildWorld as radiologyWorld, DAY } from '../provider-site-radiology/radiology-site.testkit';
import { buildNursing, SITE as NURSING_SITE } from '../provider-site-nursing/nursing-site.testkit';
import { refOf as nursingRef } from '../provider-site-nursing/nursing-site-core';
import { NursingStaffAuthToken, ProviderSiteNursingModule } from '../provider-site-nursing/provider-site-nursing.module';
import type { StaffAuthPort } from '../provider-site-nursing/nursing-site.ports';
import { JOURNEY_MODULES } from '../provider-site-journey/journey.service';
import { LOCALES, MODULE_REGISTRY, PRODUCTS, presetModel, type ProductKey, type Quote, type RequestAck } from '../provider-sites/provider-sites-public';
import { ProviderSiteWorklistModule } from './worklist.module';
import { SiteWorklistService } from './worklist.service';

type Level = 'ACTIONS' | 'NO_CONFIRM' | 'VIEW_ONLY' | 'NONE';
interface Gap { product: ProductKey; level: Exclude<Level, 'ACTIONS'>; item: string; reason: string }
const repoFile = (p: string): string => readFileSync(resolve(__dirname, '../../../..', p), 'utf8');
const register = JSON.parse(repoFile('docs/PROVIDER_SITE_INBOX_GAPS.json')) as { levels: Record<string, string>; gaps: Gap[] };

interface Sent { site: { siteId: string; organizationId: string; branchId: string | null }; requestId: string; service: Record<string, unknown> }
const contact = { name: 'Test Patient', phone: '+201000000001' };

/** One real public request per product. `Record<ProductKey, …>` plus the key check below: a new product cannot be added without saying where its requests go. */
const SEND: Record<ProductKey, () => Promise<Sent>> = {
  CLINIC: async () => {
    const c = clinicBuild();
    for (const p of c.backend.providers) c.backend.slotsBy.set(`${p.providerId}|t1`, [slot(10)]);
    const resourceRef = clinicRef({ kind: 'SLOT', providerId: 'p1', typeId: 't1', startsAt: at(10) });
    const q = await c.call<Quote>(CLINIC_SITE, 'QUOTE', clinicGuest(), { serviceRefs: [clinicRef({ kind: 'SERVICE', providerId: 'p1', typeId: 't1' })], resourceRef });
    const a = await c.call<RequestAck>(CLINIC_SITE, 'REQUEST', clinicGuest(), { quoteId: q.quoteId, contact, payload: { consent: true } }, 'b11-clinic');
    return { site: CLINIC_SITE, requestId: a.requestId, service: { clinic: c.svc } };
  },
  DENTAL: async () => {
    const d = dentalBuild(); d.setNow(DENTAL_T0);
    const resourceRef = encodeSlotRef({ branchId: 'b1', serviceRef: 'svc-consult', clinicianId: 'a-d1', start: dentalAt(1, '10:00') });
    const q = await d.call<Quote>(DENTAL_SITE, 'QUOTE', clinicGuest(), { serviceRefs: ['svc-consult'], resourceRef });
    const a = await d.call<RequestAck>(DENTAL_SITE, 'REQUEST', clinicGuest(), { quoteId: q.quoteId, contact }, 'b11-dental');
    return { site: DENTAL_SITE, requestId: a.requestId, service: { dental: d.svc } };
  },
  LAB: async () => {
    const w = labWorld();
    const ref = labRef({ kind: 'TEST', labId: 'lab-1', code: 'CBC' });
    const found = await w.call<{ options: Array<{ resourceRef: string }> }>(LAB_SITE, 'AVAILABLE_RESOURCES', { serviceRef: ref, from: labAt(0), to: labAt(23, 0, 24), collectionType: 'WALK_IN' });
    const q = await w.call<Quote>(LAB_SITE, 'QUOTE', { serviceRefs: [ref], resourceRef: found.options[0]!.resourceRef });
    const a = await w.call<RequestAck>(LAB_SITE, 'REQUEST', { quoteId: q.quoteId, contact: labContact, payload: { consent: true } }, { actor: labGuest(), key: 'b11-lab' });
    return { site: LAB_SITE, requestId: a.requestId, service: { lab: w.svc } };
  },
  PHARMACY: async () => {
    const p = pharmacyBuild();
    const q = await p.call<Quote>(PHARMACY_SITE, 'QUOTE', pharmacyGuest(), { serviceRefs: [], lines: [{ ref: pharmacyRef({ kind: 'ITEM', branchId: 'br-1', sku: 'sku-a' }), qty: 1 }], fulfilment: { method: 'PICKUP' } });
    const a = await p.call<RequestAck>(PHARMACY_SITE, 'REQUEST', pharmacyGuest(), { quoteId: q.quoteId, contact, payload: {} }, 'b11-pharmacy');
    return { site: PHARMACY_SITE, requestId: a.requestId, service: { pharmacy: p.svc } };
  },
  RADIOLOGY: async () => {
    const w = await radiologyWorld();
    const q = await w.call<Quote>('QUOTE', { serviceRefs: ['ex-chest-xr'], payer: 'SELF_PAY' });
    const found = await w.call<{ options: Array<{ slotRef: string; startsAt: string }> }>('AVAILABLE_RESOURCES', { serviceRef: 'ex-chest-xr', from: `${DAY}T08:00:00Z`, to: `${DAY}T18:00:00Z` });
    const s = found.options[0]!;
    const a = await w.call<RequestAck>('REQUEST', { quoteId: q.quoteId, payload: { slotRef: s.slotRef, startsAt: s.startsAt, answers: { pregnancyPossible: 'NO', implants: 'NO' } } });
    return { site: { siteId: 'siteIND', organizationId: 'orgIND', branchId: 'B1' }, requestId: a.requestId, service: { radiology: w.svc } };
  },
  NURSING: async () => {
    const r = buildNursing();
    const ctx = (key?: string) => r.ctx({ guest: 'sess-b11', ...(key ? { idempotencyKey: key } : {}) });
    const q = await r.svc.quote(ctx(), { serviceRefs: [nursingRef({ kind: 'SERVICE', providerId: 'prv-1', typeId: 'inj' })], district: 'nasr-city', visits: 1, perWeek: 1 });
    const a = await r.svc.request(ctx('b11-nursing'), { quoteId: q.quoteId, contact, payload: { consent: true, careNeed: 'INJECTION', preferredFrom: '2027-01-04T08:00:00.000Z', preferredTo: '2027-01-04T12:00:00.000Z' } });
    expect(await r.store.getRequest(NURSING_SITE.siteId, a.requestId)).not.toBeNull(); // it IS stored: a patient can send it
    return { site: NURSING_SITE, requestId: a.requestId, service: {} };
  },
};

/** The worklist exactly as the application builds it: the module's own factory, given the services that hold the request. */
function productionWorklist(sent: Sent): SiteWorklistService {
  const providers = Reflect.getMetadata('providers', ProviderSiteWorklistModule) as Array<{ provide?: unknown; useFactory?: (...a: unknown[]) => SiteWorklistService }>;
  const factory = providers.find((p) => p.provide === SiteWorklistService)!.useFactory!;
  const idle = { staffList: async () => [], staffGet: async () => null, centreBranch: async () => null };
  const identity = { authorize: async () => ({ allowed: true }) };
  const registry = { listSitesByOrganization: async () => [sent.site], getSite: async () => sent.site };
  const s = (name: string) => sent.service[name] ?? idle;
  return factory({}, identity, registry, { addEvent: async () => undefined }, s('clinic'), s('dental'), s('lab'), s('pharmacy'), s('radiology'));
}

async function observe(product: ProductKey): Promise<{ level: Level; support: string; unavailable: string[] }> {
  const sent = await SEND[product]();
  const listed = await productionWorklist(sent).list('staff', { organizationId: sent.site.organizationId });
  const row = listed.items.find((r) => r.requestId === sent.requestId && r.product === product);
  const level: Level = !row ? 'NONE' : !row.actions.length ? 'VIEW_ONLY' : row.actions.includes('CONFIRM') ? 'ACTIONS' : 'NO_CONFIRM';
  return { level, support: listed.products.find((p) => p.product === product)!.support, unavailable: listed.unavailable };
}

describe('V6-B11: a website request has a path into a staff inbox, or a written gap', () => {
  it('covers every product a public page can send a request for', () => {
    expect(Object.keys(SEND).sort()).toEqual([...PRODUCTS].sort());
    expect(Object.keys(JOURNEY_MODULES).sort()).toEqual([...PRODUCTS].sort());
  });

  it('the gap register is well formed and names each product once', () => {
    const names = register.gaps.map((g) => g.product);
    expect(new Set(names).size).toBe(names.length);
    for (const g of register.gaps) {
      expect(PRODUCTS).toContain(g.product);
      expect(Object.keys(register.levels)).toContain(g.level);
      expect([g.product, g.item.length > 0 && g.reason.length > 20]).toEqual([g.product, true]);
    }
  });

  it.each([...PRODUCTS])('%s: what staff see matches the register', async (product) => {
    const seen = await observe(product);
    const gap = register.gaps.find((g) => g.product === product);
    expect(seen.unavailable).toEqual([]); // a source that throws is a broken inbox, never a gap
    expect([product, seen.level]).toEqual([product, gap?.level ?? 'ACTIONS']);
    expect(seen.support === 'NOT_AVAILABLE').toBe(seen.level === 'NONE');
    if (gap) console.warn(`INBOX GAP ${product}: ${gap.level} (${gap.item}) ${gap.reason}`);
  });

  it('Nursing staff authorisation still denies everyone (B05): when that changes, give Nursing a worklist source and remove its gap', async () => {
    const providers = Reflect.getMetadata('providers', ProviderSiteNursingModule) as Array<{ provide?: unknown; useValue?: unknown }>;
    const auth = providers.find((p) => p.provide === NursingStaffAuthToken)!.useValue as StaffAuthPort;
    const who = await auth.rolesOf('anyone', NURSING_SITE);
    expect([who.roles.size, register.gaps.some((g) => g.product === 'NURSING' && g.level === 'NONE')]).toEqual([0, true]);
  });

  it.each([...PRODUCTS])('%s: the quick-launch primary action opens a module the journey serves, with real wording', (product) => {
    const m = presetModel(product, { organizationId: 'org-b11', displayNameI18n: { en: 'Sample' }, locales: [...LOCALES] });
    const ctas = m.pages.flatMap((p) => p.sections).filter((s) => s.type === 'CTA');
    expect(ctas).toHaveLength(1);
    expect(ctas[0]!.moduleRef).toBe(JOURNEY_MODULES[product]);
    expect(MODULE_REGISTRY[ctas[0]!.moduleRef!]!.product).toBe(product);
    for (const l of LOCALES) expect((ctas[0]!.ctaLabelI18n![l] ?? '').trim()).toMatch(/\p{L}{3,}/u);
  });
});
