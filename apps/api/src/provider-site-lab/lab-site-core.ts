import { createHash } from 'node:crypto';
import { AXES, applyEvent, transitionsOf, type Axis, type Compensation, type JourneyState } from '../provider-sites/provider-sites-public';

/**
 * V6-G: pure decisions of the Laboratory adapter for provider sites. No Nest, no Prisma, no I/O.
 * The existing lab modules (LabService over the Lab integration API, Kiorly Pay, the patient vault) stay the authority for prices, orders, specimens and results;
 * everything here only decides what the site may show, accept or refuse, and how a lab booking maps onto the shared journey axes.
 */
export const LAB_PRODUCT = 'LAB' as const;
export const LAB_MODULES = ['lab.booking'] as const;
export const QUOTE_TTL_MS = 15 * 60_000;
export const PAGE_SIZE = 20;
export const MAX_TESTS_PER_ORDER = 20;
export const MAX_WINDOW_DAYS = 14;
export const REQUEST_TTL_DAYS = 14;
/** After the end of a collection window plus this grace, a booking nobody collected counts as a missed visit. */
export const MISSED_GRACE_MINUTES = 60;

// ───────────── opaque references ─────────────
export type CollectionType = 'HOME' | 'WALK_IN';
export type Ref =
  | { kind: 'TEST'; labId: string; code: string }
  | { kind: 'PANEL'; labId: string; code: string }
  | { kind: 'BRANCH'; labId: string }
  | { kind: 'SLOT'; labId: string; collectionType: CollectionType; startsAt: string; endsAt: string }
  | { kind: 'REQUEST'; requestId: string };

const SAFE = /^[A-Za-z0-9_.:-]{1,80}$/;
const enc = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');
const dec = (s: string): string | null => { try { const v = Buffer.from(s, 'base64url').toString('utf8'); return enc(v) === s ? v : null; } catch { return null; } };
export const refOf = (r: Ref): string => {
  switch (r.kind) {
    case 'TEST': return `ts.${enc(r.labId)}.${enc(r.code)}`;
    case 'PANEL': return `pn.${enc(r.labId)}.${enc(r.code)}`;
    case 'BRANCH': return `br.${enc(r.labId)}`;
    case 'SLOT': return `sl.${enc(r.labId)}.${r.collectionType === 'HOME' ? 'h' : 'w'}.${enc(r.startsAt)}.${enc(r.endsAt)}`;
    case 'REQUEST': return `rq.${enc(r.requestId)}`;
  }
};
const isoOk = (t: string | null): t is string => !!t && !Number.isNaN(Date.parse(t)) && new Date(t).toISOString() === t;
export function parseRef(raw: unknown): Ref | null {
  if (typeof raw !== 'string' || raw.length > 400) return null;
  const [k, ...p] = raw.split('.');
  const d = (i: number): string | null => (p[i] && /^[A-Za-z0-9_-]+$/.test(p[i]!) ? dec(p[i]!) : null);
  if ((k === 'ts' || k === 'pn') && p.length === 2) { const a = d(0), b = d(1); return a && b && SAFE.test(a) && SAFE.test(b) ? { kind: k === 'ts' ? 'TEST' : 'PANEL', labId: a, code: b } : null; }
  if (k === 'br' && p.length === 1) { const a = d(0); return a && SAFE.test(a) ? { kind: 'BRANCH', labId: a } : null; }
  if (k === 'rq' && p.length === 1) { const a = d(0); return a && SAFE.test(a) ? { kind: 'REQUEST', requestId: a } : null; }
  if (k === 'sl' && p.length === 4 && (p[1] === 'h' || p[1] === 'w')) {
    const a = d(0), s = d(2), e = d(3);
    return a && SAFE.test(a) && isoOk(s) && isoOk(e) && Date.parse(e) > Date.parse(s) ? { kind: 'SLOT', labId: a, collectionType: p[1] === 'h' ? 'HOME' : 'WALK_IN', startsAt: s, endsAt: e } : null;
  }
  return null;
}

// ───────────── multilingual search, aliases, approved panels ─────────────
const AR_DIACRITICS = /[ً-ٰٟـ]/g;
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
/** One comparison form for Arabic, English, French and Spanish: case, accents, Arabic diacritics, alef/yeh/teh-marbuta variants and Arabic-Indic digits are folded. */
export function normaliseText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(AR_DIACRITICS, '')
    .replace(/[إأآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[٠-٩]/g, (c) => String(AR_DIGITS.indexOf(c)))
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}
/**
 * Reviewed groups of terms that mean the same laboratory test, in the four site languages. A group helps a patient FIND a test; it never decides what a service request
 * means (see `mapLine`): equivalence on a request always goes to staff.
 */
export const ALIAS_GROUPS: ReadonlyArray<readonly string[]> = [
  ['cbc', 'complete blood count', 'full blood count', 'numeration formule sanguine', 'hemograma completo', 'صورة دم كاملة', 'صورة الدم', 'تحليل صورة دم'],
  ['hba1c', 'glycated haemoglobin', 'glycosylated hemoglobin', 'hemoglobine glyquee', 'hemoglobina glicosilada', 'سكر تراكمي', 'الهيموجلوبين السكري'],
  ['tsh', 'thyroid stimulating hormone', 'thyrotropine', 'tirotropina', 'هرمون الغدة الدرقية', 'هرمون منبه الغدة الدرقية'],
  ['fbs', 'fasting blood sugar', 'fasting glucose', 'glycemie a jeun', 'glucosa en ayunas', 'سكر صائم', 'سكر صايم', 'سكر الدم الصائم'],
  ['vitamin d', '25 oh vitamin d', 'vitamine d', 'vitamina d', 'فيتامين د'],
  ['lipid profile', 'lipid panel', 'bilan lipidique', 'perfil lipidico', 'دهون الدم', 'صورة دهون'],
  ['creat', 'creatinine', 'creatinina', 'كرياتينين'],
  ['alt', 'sgpt', 'alanine aminotransferase', 'انزيم الكبد'],
  ['ferritin', 'ferritine', 'ferritina', 'فيريتين', 'مخزون الحديد'],
];
const aliasSets: ReadonlyArray<ReadonlySet<string>> = ALIAS_GROUPS.map((g) => new Set(g.map(normaliseText)));

export interface LabTestRow {
  labId: string; code: string; name: string; nameAr: string | null; priceMinor: number; currency: string;
  sampleType: string | null; homeCollection: boolean; preparation: string | null; preparationAr: string | null; turnaroundHours: number | null;
  /** Extra approved aliases the lab itself published for this test. */
  aliases?: string[];
}
/** Approved panels. A panel exists at a branch only when the branch offers every member test; its price is the sum of the member prices the lab quotes. */
export interface PanelDef { code: string; nameEn: string; nameAr: string; members: readonly string[] }
export const PANEL_CATALOG: readonly PanelDef[] = [
  { code: 'CHECKUP_BASIC', nameEn: 'Basic health check', nameAr: 'فحص صحي أساسي', members: ['CBC', 'FBS', 'CREAT', 'ALT'] },
  { code: 'DIABETES_CHECK', nameEn: 'Diabetes check', nameAr: 'فحص السكري', members: ['FBS', 'HBA1C'] },
];
export const panelsAt = (rows: readonly LabTestRow[], labId: string): Array<{ def: PanelDef; tests: LabTestRow[] }> => {
  const mine = new Map(rows.filter((r) => r.labId === labId).map((r) => [r.code.toUpperCase(), r]));
  return PANEL_CATALOG.flatMap((def) => (def.members.every((c) => mine.has(c)) ? [{ def, tests: def.members.map((c) => mine.get(c)!) }] : []));
};

const termsOf = (t: LabTestRow): string[] => [t.code, t.name, t.nameAr ?? '', ...(t.aliases ?? [])].map(normaliseText).filter(Boolean);
const aliasSetsOf = (t: LabTestRow): ReadonlySet<string>[] => { const own = termsOf(t); return aliasSets.filter((s) => own.some((x) => s.has(x))); };
/** Score a test for a free-text query: code 100, exact name 90, alias 80, prefix 60, contains 40, none 0. */
export function scoreTest(t: LabTestRow, query: string): number {
  const q = normaliseText(query); if (!q) return 1;
  const own = termsOf(t);
  if (normaliseText(t.code) === q) return 100;
  if (own.some((x) => x === q)) return 90;
  if (aliasSetsOf(t).some((s) => s.has(q))) return 80;
  if (own.some((x) => x.startsWith(q))) return 60;
  if (own.some((x) => x.includes(q))) return 40;
  const qs = q.split(' ');
  if (qs.length > 1 && qs.every((w) => own.some((x) => x.includes(w)))) return 30;
  return 0;
}
export function searchTests(rows: readonly LabTestRow[], query: string | undefined): LabTestRow[] {
  return rows.map((r) => ({ r, s: scoreTest(r, query ?? '') })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.r.name.localeCompare(b.r.name) || a.r.labId.localeCompare(b.r.labId)).map((x) => x.r);
}

// ───────────── service request lines: mapping never decides equivalence ─────────────
export interface RequestLineIn { text?: string; code?: string }
export type LineMapping =
  | { status: 'MAPPED'; code: string; basis: 'EXACT_CODE' | 'EXACT_NAME' }
  | { status: 'NEEDS_STAFF'; reason: 'NO_MATCH' | 'AMBIGUOUS' | 'ALIAS_ONLY' | 'EMPTY_LINE'; candidates: string[] };
/**
 * The only automatic mappings are an exact code or an exact catalogue name that points to ONE test. A synonym, an abbreviation, a partial name, a name shared by several tests or
 * an unreadable line is NOT mapped: it goes to staff together with up to three suggestions. The suggestion is a hint for the reviewer, never a decision.
 */
export function mapLine(line: RequestLineIn, rows: readonly LabTestRow[]): LineMapping {
  const text = normaliseText(line.text); const code = normaliseText(line.code);
  if (!text && !code) return { status: 'NEEDS_STAFF', reason: 'EMPTY_LINE', candidates: [] };
  const uniq = (xs: LabTestRow[]): string[] => [...new Set(xs.map((x) => x.code))];
  if (code) {
    const hit = uniq(rows.filter((r) => normaliseText(r.code) === code));
    if (hit.length === 1) return { status: 'MAPPED', code: hit[0]!, basis: 'EXACT_CODE' };
  }
  const q = text || code;
  const names = uniq(rows.filter((r) => normaliseText(r.name) === q || normaliseText(r.nameAr) === q));
  if (names.length === 1) return { status: 'MAPPED', code: names[0]!, basis: 'EXACT_NAME' };
  if (names.length > 1) return { status: 'NEEDS_STAFF', reason: 'AMBIGUOUS', candidates: names.slice(0, 3) };
  const ranked = uniq(searchTests(rows, q));
  const aliasHit = rows.some((r) => aliasSetsOf(r).some((s) => s.has(q)));
  return { status: 'NEEDS_STAFF', reason: aliasHit ? 'ALIAS_ONLY' : 'NO_MATCH', candidates: ranked.slice(0, 3) };
}

// ───────────── time, windows, home collection ─────────────
export interface SlotRow { startsAt: string; endsAt: string }
export function normaliseWindow(from: unknown, to: unknown, now: Date): { ok: true; from: Date; to: Date } | { ok: false; code: 'WINDOW_INVALID' | 'WINDOW_TOO_LONG' | 'WINDOW_IN_PAST' } {
  const f = new Date(String(from)); const t = new Date(String(to));
  if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime()) || t <= f) return { ok: false, code: 'WINDOW_INVALID' };
  if (t.getTime() - f.getTime() > MAX_WINDOW_DAYS * 86_400_000) return { ok: false, code: 'WINDOW_TOO_LONG' };
  if (t.getTime() <= now.getTime()) return { ok: false, code: 'WINDOW_IN_PAST' };
  return { ok: true, from: f.getTime() < now.getTime() ? now : f, to: t };
}
export const usableSlots = (slots: readonly SlotRow[], now: Date, leadMinutes: number): SlotRow[] =>
  slots.filter((s) => Date.parse(s.startsAt) >= now.getTime() + leadMinutes * 60_000).sort((a, b) => a.startsAt.localeCompare(b.startsAt));

export interface HomeCoverage { governorates: string[]; /** governorate (normalised) -> allowed areas; absent key = whole governorate */ areas?: Record<string, string[]> }
export interface HomeAddress { line1?: string; governorate?: string; area?: string; notes?: string; phone?: string }
export type HomeDecision = { ok: true; verifiedBy: 'SERVICE_AREA' | 'LAB_AT_ORDER' } | { ok: false; code: 'HOME_ADDRESS_REQUIRED' | 'HOME_ADDRESS_UNSUPPORTED' | 'HOME_NOT_OFFERED' };
/** Coverage the lab declared is enforced here. Without a declared service area the lab itself still checks at order intake (a refusal is refunded by the existing booking flow). */
export function decideHome(addr: HomeAddress | undefined, offered: boolean, coverage: HomeCoverage | null): HomeDecision {
  if (!offered) return { ok: false, code: 'HOME_NOT_OFFERED' };
  if (!addr?.line1 || addr.line1.trim().length < 3 || !addr.governorate?.trim()) return { ok: false, code: 'HOME_ADDRESS_REQUIRED' };
  if (!coverage) return { ok: true, verifiedBy: 'LAB_AT_ORDER' };
  const g = normaliseText(addr.governorate);
  if (!coverage.governorates.map(normaliseText).includes(g)) return { ok: false, code: 'HOME_ADDRESS_UNSUPPORTED' };
  const allowed = coverage.areas && Object.entries(coverage.areas).find(([k]) => normaliseText(k) === g)?.[1];
  if (allowed && (!addr.area || !allowed.map(normaliseText).includes(normaliseText(addr.area)))) return { ok: false, code: 'HOME_ADDRESS_UNSUPPORTED' };
  return { ok: true, verifiedBy: 'SERVICE_AREA' };
}
export const addressHash = (a: HomeAddress | undefined): string | null => (a ? createHash('sha256').update(JSON.stringify([a.line1 ?? '', a.governorate ?? '', a.area ?? '', a.notes ?? ''].map((x) => normaliseText(x)))).digest('hex') : null);

// ───────────── quote ─────────────
export interface PricedQuote { lines: Array<{ code: string; name: string; nameAr: string | null; priceMinor: number }>; subtotalMinor: number; collectionFeeMinor: number; totalMinor: number; currency: string }
/** The lab's own quote is the only price. Collection fee (travel) is mandatory for home collection and is part of the total. */
export function priceFromLab(lab: { tests: Array<{ code: string; name: string; nameAr?: string; priceMinor: number }>; collectionFeeMinor: number }, wanted: readonly string[], collectionType: CollectionType, currency: string): PricedQuote | { error: 'TEST_NOT_AVAILABLE'; missing: string[] } {
  const by = new Map(lab.tests.map((t) => [t.code, t]));
  const missing = wanted.filter((c) => !by.has(c));
  if (missing.length) return { error: 'TEST_NOT_AVAILABLE', missing };
  const lines = wanted.map((c) => { const t = by.get(c)!; return { code: c, name: t.name, nameAr: t.nameAr ?? null, priceMinor: t.priceMinor }; });
  const subtotal = lines.reduce((s, l) => s + l.priceMinor, 0);
  const fee = collectionType === 'HOME' ? Math.max(0, lab.collectionFeeMinor ?? 0) : 0;
  return { lines, subtotalMinor: subtotal, collectionFeeMinor: fee, totalMinor: subtotal + fee, currency };
}

// ───────────── journey mapping ─────────────
export interface BookingFacts {
  status: string; paymentStatus: string | null; slotEndsAt: string; collectionType: CollectionType; rejectionReason: string | null; hasAuthorisedRelease: boolean; hadRelease: boolean;
  labStatus: string | null; specimen: { rejections: number; recollectionPending: boolean };
}
export interface Targets { request: string; payment: string; fulfillment: string; release: string }
const LAB_STAGE: Record<string, number> = { AWAITING_COLLECTION: 0, COLLECTED: 1, IN_LAB: 2, PARTIALLY_RESULTED: 2, AWAITING_VALIDATION: 2, VALIDATED: 3, RELEASED: 4 };
export function isMissedVisit(f: Pick<BookingFacts, 'status' | 'slotEndsAt' | 'labStatus'>, now: Date): boolean {
  const collected = f.status === 'COLLECTED' || f.status === 'RESULT_RELEASED' || (LAB_STAGE[f.labStatus ?? ''] ?? 0) >= 1;
  return f.status === 'SUBMITTED' && !collected && Date.parse(f.slotEndsAt) + MISSED_GRACE_MINUTES * 60_000 < now.getTime();
}
/** Maps the booking (authority: LabBooking, Pay, the vault) and the lab's own order status onto the four independent journey axes. */
export function deriveAxes(f: BookingFacts, now: Date): Targets {
  const request = f.status === 'REJECTED' ? 'DECLINED' : f.status === 'CANCELLED' ? 'CANCELLED' : ['SUBMITTED', 'COLLECTED', 'RESULT_RELEASED'].includes(f.status) ? 'CONFIRMED' : 'RECEIVED';
  const ps = f.paymentStatus;
  const payment = ps === 'REFUNDED' || ps === 'PARTIALLY_REFUNDED' ? 'REFUNDED' : ps === 'FAILED' ? 'FAILED' : ps === 'CREATED' || ps === null ? (f.status === 'PENDING_PAYMENT' ? 'PENDING' : 'PAID') : 'PAID';
  let stage = Math.max(LAB_STAGE[f.labStatus ?? ''] ?? 0, f.status === 'COLLECTED' ? 1 : 0, f.status === 'RESULT_RELEASED' ? 4 : 0);
  if (f.hasAuthorisedRelease) stage = 4;
  let fulfillment = 'NOT_STARTED';
  if (request === 'CONFIRMED' || request === 'CANCELLED' || request === 'DECLINED') {
    if (stage >= 4) fulfillment = 'COMPLETED';
    else if (stage === 3) fulfillment = 'PREPARED';
    else if (stage >= 1) fulfillment = 'IN_PROGRESS';
    if (f.specimen.recollectionPending && stage < 3) fulfillment = 'FAILED';
    else if (isMissedVisit(f, now)) fulfillment = 'FAILED';
  }
  const release = f.hasAuthorisedRelease ? 'RELEASED' : f.hadRelease ? 'WITHDRAWN' : 'NOT_RELEASED';
  return { request, payment, fulfillment, release };
}

/** Shortest forward path on an axis (the tables forbid jumps, so a skipped state is walked through explicitly). null = unreachable (a regression is never applied). */
function pathOn(axis: Axis, from: string, to: string): string[] | null {
  if (from === to) return [];
  const T = transitionsOf(axis); const q: Array<{ s: string; p: string[] }> = [{ s: from, p: [] }]; const seen = new Set([from]);
  while (q.length) { const { s, p } = q.shift()!; for (const n of T[s] ?? []) { if (seen.has(n)) continue; const np = [...p, n]; if (n === to) return np; seen.add(n); q.push({ s: n, p: np }); } }
  return null;
}
/** Applies the derived targets to the stored journey through the engine's own `applyEvent`, so duplicates, stale events and illegal jumps are decided in ONE place. */
export function syncJourney(j: JourneyState, t: Targets, at: string, tag: string): { state: JourneyState; compensations: Compensation[]; changed: boolean } {
  let state = j; const comps: Compensation[] = []; let changed = false;
  // payment before request so a refund that follows a cancellation is seen in the right order
  const order: Axis[] = ['request', 'payment', 'fulfillment', 'release'];
  for (const axis of order) {
    const path = pathOn(axis, state[axis], t[axis]);
    if (!path) continue;
    for (const to of path) {
      const r = applyEvent(state, { eventId: `${state.journeyId}:${axis}:${to}:${tag}`, axis, to, seq: state.seq[axis] + 1, at, correlationId: state.correlationId });
      state = r.state; comps.push(...r.compensations); if (r.outcome === 'APPLIED') changed = true;
    }
  }
  return { state, compensations: comps, changed };
}
export const journeyAxes = AXES;
/** A journey stays on the sweeper's list while anything can still change: a live request, or money that must still be returned. */
export const isOpenJourney = (j: { request: string; payment: string; fulfillment: string; release: string }): boolean => {
  if (['DECLINED', 'EXPIRED', 'CANCELLED'].includes(j.request)) return j.payment === 'PAID' || j.payment === 'REFUND_PENDING';
  return !(j.fulfillment === 'COMPLETED' && j.release === 'RELEASED');
};

// ───────────── released reports: only authorised versions ─────────────
export interface ReleasedReport { recordId: string; reportId: string | null; version: number; verifyStatus: string; active: boolean; signedAt: string | null }
export interface ReleaseView { current: { recordId: string; version: number; signedAt: string | null } | null; superseded: number[]; withdrawn: number[]; corrected: boolean }
/** Authorised = verified by the lab, active in the vault, not withdrawn. Only the newest authorised version is current; older ones are listed as superseded, withdrawn ones never carry a link. */
export function releaseView(reports: readonly ReleasedReport[]): ReleaseView {
  const ok = reports.filter((r) => r.verifyStatus === 'VERIFIED' && r.active).sort((a, b) => b.version - a.version);
  const cur = ok[0] ?? null;
  return {
    current: cur ? { recordId: cur.recordId, version: cur.version, signedAt: cur.signedAt } : null,
    superseded: ok.slice(1).map((r) => r.version).sort((a, b) => a - b),
    withdrawn: reports.filter((r) => r.verifyStatus === 'WITHDRAWN' || !r.active).map((r) => r.version).sort((a, b) => a - b),
    corrected: ok.length > 1 || reports.some((r) => r.version > 1 && r.verifyStatus === 'VERIFIED' && r.active),
  };
}

export interface TaskFacts { request: string; payment: string; fulfillment: string; release: string; collectionType: CollectionType; preparation: string[]; missed: boolean; recollectionPending: boolean; requestState: string | null }
/** What the patient still has to do, from derived state only (the server re-checks every action). */
export function outstandingTasks(f: TaskFacts): string[] {
  const t: string[] = [];
  if (['DECLINED', 'EXPIRED', 'CANCELLED'].includes(f.request)) return f.payment === 'PAID' || f.payment === 'REFUND_PENDING' ? ['AWAIT_REFUND'] : [];
  if (f.requestState === 'NEEDS_STAFF' || f.requestState === 'RECEIVED') t.push('AWAIT_STAFF_REVIEW');
  if (f.payment === 'PENDING' || f.payment === 'FAILED') t.push('PAY');
  if (f.request === 'CONFIRMED' && f.fulfillment === 'NOT_STARTED' && !f.missed) { t.push(f.collectionType === 'HOME' ? 'BE_AT_HOME_FOR_COLLECTION' : 'VISIT_BRANCH_FOR_COLLECTION'); if (f.preparation.length) t.push('FOLLOW_PREPARATION'); }
  if (f.missed) t.push('REBOOK_COLLECTION');
  if (f.recollectionPending) t.push('ATTEND_RECOLLECTION');
  if (f.fulfillment === 'IN_PROGRESS' && f.release === 'NOT_RELEASED') t.push('AWAIT_RESULT');
  return t;
}

// ───────────── ownership, guest ─────────────
export const GUEST_PREFIX = 'guest:';
export const isGuestSub = (sub: string): boolean => sub.startsWith(GUEST_PREFIX);
const h = (tag: string, v: string): string => createHash('sha256').update(`${tag}:${v}`).digest('hex');
export const guestSessionHash = (siteId: string, sessionId: string): string => h('lab-site-guest', `${siteId}|${sessionId}`);
export const phoneHash = (siteId: string, phone: string): string => h('lab-site-phone', `${siteId}|${normalisePhone(phone) ?? phone}`);
export const actorKeyOf = (kind: string, subjectId: string): string => h('lab-site-actor', `${kind}|${subjectId}`);
export function normalisePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\s().-]/g, '');
  return /^\+?[0-9]{8,15}$/.test(s) ? (s.startsWith('+') ? s : `+${s}`) : null;
}
export function validContact(c: unknown): { ok: true; name: string; phone: string } | { ok: false; code: 'CONTACT_REQUIRED' | 'CONTACT_INVALID' } {
  if (!c || typeof c !== 'object') return { ok: false, code: 'CONTACT_REQUIRED' };
  const o = c as Record<string, unknown>;
  const name = typeof o.name === 'string' ? o.name.trim() : ''; const phone = normalisePhone(o.phone);
  if (!name || o.phone === undefined) return { ok: false, code: 'CONTACT_REQUIRED' };
  if (name.length < 2 || name.length > 80 || /[<>\u0000-\u001f]/.test(name) || !phone) return { ok: false, code: 'CONTACT_INVALID' };
  return { ok: true, name, phone };
}
