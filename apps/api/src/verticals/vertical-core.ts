import { createHash } from 'node:crypto';

/**
 * Patient side of the Kiorly vertical products (vertical world-class programme wave 2, wc-patient): online self-booking with held slots (S01), digital forms and
 * outcome questionnaires (S03, T02), plan acceptance (S16), home exercise adherence (T03) and the family view (N04). Pure rules only; I/O lives in the service and
 * the port adapters. Contracts 1.56.0 `openapi/kiorly-verticals.v1` (holds, forms, plan acceptance); the patient-side reads are the proposed additive 1.57.0 routes.
 */
export const VERTICAL_PRODUCTS = ['DENTAL', 'RADIOLOGY', 'NURSE', 'PHYSIO'] as const;
export type VerticalProduct = (typeof VERTICAL_PRODUCTS)[number];
export const isVerticalProduct = (v: unknown): v is VerticalProduct => typeof v === 'string' && (VERTICAL_PRODUCTS as readonly string[]).includes(v);

/** Where a provider organisation lives: Dental and Radiology through a partner registration, Nurse and Physio inside Kiorly Clinic (`clinic`). */
export interface ProviderTarget { product: VerticalProduct; registrationId: string | null; orgRef: string }
const REF = /^[A-Za-z0-9_.:~-]{1,80}$/;

/** Opaque provider id for the apps: `vp1.<base64url(json)>`. Decoding validates every part; a forged id can only name a registration that exists and is active (checked by the service). */
export function providerIdOf(t: ProviderTarget): string {
  return `vp1.${Buffer.from(JSON.stringify([t.product, t.registrationId ?? '', t.orgRef])).toString('base64url')}`;
}
export function parseProviderId(id: unknown): ProviderTarget | null {
  if (typeof id !== 'string' || !id.startsWith('vp1.') || id.length > 400) return null;
  let v: unknown;
  try { v = JSON.parse(Buffer.from(id.slice(4), 'base64url').toString('utf8')); } catch { return null; }
  if (!Array.isArray(v) || v.length !== 3) return null;
  const [product, reg, orgRef] = v as unknown[];
  if (!isVerticalProduct(product) || typeof reg !== 'string' || typeof orgRef !== 'string' || !REF.test(orgRef) || (reg !== '' && !REF.test(reg))) return null;
  if ((product === 'NURSE' || product === 'PHYSIO') !== (reg === '')) return null; // Clinic-hosted products have no registration; Dental and Radiology always do
  return { product, registrationId: reg || null, orgRef };
}

/** The hold reference sent to the provider (idempotent there): one per patient, provider, slot and app request key, so a retried tap never holds twice. */
export function holdRefOf(p: { sub: string; dependantId: string | null; providerId: string; serviceRef: string; startsAt: string; key: string }): string {
  return 'kxh_' + createHash('sha256').update([p.sub, p.dependantId ?? '', p.providerId, p.serviceRef, p.startsAt, p.key].join('|')).digest('base64url').slice(0, 40);
}

export interface Slot { startsAt: string; endsAt: string; clinicianRef?: string }
/** Slots grouped by the provider's local day, in time order, past starts and duplicates dropped. */
export function slotsByDay(slots: Slot[], timezone: string, now = Date.now()): { date: string; slots: Slot[] }[] {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const seen = new Set<string>();
  const out = new Map<string, Slot[]>();
  for (const s of [...slots].sort((a, b) => a.startsAt.localeCompare(b.startsAt))) {
    const t = Date.parse(s.startsAt);
    if (!Number.isFinite(t) || t <= now || Date.parse(s.endsAt) <= t) continue;
    const k = `${s.startsAt}|${s.clinicianRef ?? ''}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const d = day.format(new Date(t));
    (out.get(d) ?? out.set(d, []).get(d)!).push(s);
  }
  return [...out.entries()].map(([date, s]) => ({ date, slots: s }));
}

/** A slot request is checked before anything is held: a real window, in the future, inside the booking horizon, at most 8 hours long. */
export function checkSlotRequest(startsAt: string, endsAt: string, now = Date.now(), horizonDays = 120): 'OK' | 'SLOT_INVALID' | 'SLOT_IN_PAST' | 'SLOT_TOO_FAR' {
  const s = Date.parse(startsAt), e = Date.parse(endsAt);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s || e - s > 8 * 3600_000) return 'SLOT_INVALID';
  if (s <= now) return 'SLOT_IN_PAST';
  if (s > now + horizonDays * 86_400_000) return 'SLOT_TOO_FAR';
  return 'OK';
}

// ── plans (S16) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface EstimateLine { code: string; label: string; labelAr?: string; quantity: number; unitMinor: number | null; patientShareMinor?: number | null }
export interface PlanView {
  planRef: string; version: number; kind: 'TREATMENT' | 'CARE' | 'PROGRAMME'; title: string; titleAr?: string; state: 'PRESENTED' | 'ACCEPTED' | 'IN_PROGRESS' | 'COMPLETED' | 'WITHDRAWN';
  phases: { phase: number; title: string; titleAr?: string; items: { ref: string; label: string; labelAr?: string; sessionsPlanned: number; sessionsDone: number; status: string }[] }[];
  estimate: { currency: string; lines: EstimateLine[]; totalMinor: number | null; patientShareMinor: number | null; validUntil?: string };
  estimateSha256: string;
  /** Wording the patient accepts (provider-authored). Only APPROVED wording can be accepted remotely (counsel gate on remote acceptance stays at the provider). */
  acceptanceWording?: { status: 'APPROVED' | 'DRAFT'; text: string; textAr?: string };
}
/** Canonical form of the estimate the patient sees (keys sorted, no whitespace): the digest the provider checks on acceptance. */
export function canonicalEstimate(e: PlanView['estimate']): string {
  const sort = (v: unknown): unknown => (Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => [k, sort((v as Record<string, unknown>)[k])])) : v);
  return JSON.stringify(sort(e));
}
export const estimateSha256 = (e: PlanView['estimate']) => createHash('sha256').update(canonicalEstimate(e)).digest('hex');

/** Sessions left across the plan (the physio "6 of 10 left"). */
export function sessionsLeft(p: Pick<PlanView, 'phases'>): { done: number; planned: number; left: number } {
  let done = 0, planned = 0;
  for (const ph of p.phases) for (const i of ph.items) { planned += Math.max(0, i.sessionsPlanned); done += Math.min(Math.max(0, i.sessionsDone), Math.max(0, i.sessionsPlanned)); }
  return { done, planned, left: planned - done };
}

/** Whether the patient may accept now; the reason is shown to them. The provider decides again (PLAN_CHANGED when the version or digest moved). */
export function acceptability(p: PlanView, now = Date.now()): 'OK' | 'NOT_PRESENTED' | 'ESTIMATE_MISMATCH' | 'ESTIMATE_EXPIRED' | 'WORDING_NOT_APPROVED' {
  if (p.state !== 'PRESENTED') return 'NOT_PRESENTED';
  if (estimateSha256(p.estimate) !== p.estimateSha256) return 'ESTIMATE_MISMATCH'; // what we show is not what the provider signed off: never accept it
  if (p.estimate.validUntil && Date.parse(p.estimate.validUntil) < now) return 'ESTIMATE_EXPIRED';
  if (!p.acceptanceWording || p.acceptanceWording.status !== 'APPROVED') return 'WORDING_NOT_APPROVED';
  return 'OK';
}

// ── forms (S03) and outcome questionnaires (T02) ────────────────────────────────────────────────────────────────────────────────────────────────
export interface FormField { key: string; kind: 'TEXT' | 'NUMBER' | 'BOOLEAN' | 'SINGLE' | 'MULTI' | 'DATE' | 'SCALE' | 'SIGNATURE'; label: string; labelAr?: string; required?: boolean; options?: { value: string; label: string; labelAr?: string }[]; min?: number; max?: number; maxLength?: number }
export interface FormTemplateView { templateRef: string; version: number; status: 'PUBLISHED'; kind: 'INTAKE' | 'CONSENT' | 'QUESTIONNAIRE' | 'OUTCOME'; title: string; titleAr?: string; fields: FormField[]; wordingSha256: string; requiresSignature: boolean; instrument?: { code: string; licence: 'CONFIRMED' } }
export type Answers = Record<string, string | number | boolean | string[]>;

/** Field-by-field check of the answers against the published template; the provider checks again. Unknown keys are refused (nothing extra is sent). */
export function validateAnswers(t: Pick<FormTemplateView, 'fields'>, a: unknown): { ok: true; answers: Answers } | { ok: false; field: string; reason: 'REQUIRED' | 'TYPE' | 'RANGE' | 'OPTION' | 'UNKNOWN' | 'TOO_LONG' } {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { ok: false, field: '', reason: 'TYPE' };
  const given = a as Record<string, unknown>;
  const keys = new Set(t.fields.map((f) => f.key));
  for (const k of Object.keys(given)) if (!keys.has(k)) return { ok: false, field: k, reason: 'UNKNOWN' };
  const out: Answers = {};
  for (const f of t.fields) {
    const v = given[f.key];
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) { if (f.required) return { ok: false, field: f.key, reason: 'REQUIRED' }; continue; }
    const opts = new Set((f.options ?? []).map((o) => o.value));
    switch (f.kind) {
      case 'TEXT': case 'SIGNATURE': if (typeof v !== 'string') return { ok: false, field: f.key, reason: 'TYPE' }; if (v.length > (f.maxLength ?? (f.kind === 'SIGNATURE' ? 120 : 2000))) return { ok: false, field: f.key, reason: 'TOO_LONG' }; break;
      case 'NUMBER': case 'SCALE': if (typeof v !== 'number' || !Number.isFinite(v)) return { ok: false, field: f.key, reason: 'TYPE' }; if ((f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max) || (f.kind === 'SCALE' && !Number.isInteger(v))) return { ok: false, field: f.key, reason: 'RANGE' }; break;
      case 'BOOLEAN': if (typeof v !== 'boolean') return { ok: false, field: f.key, reason: 'TYPE' }; break;
      case 'DATE': if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) return { ok: false, field: f.key, reason: 'TYPE' }; break;
      case 'SINGLE': if (typeof v !== 'string') return { ok: false, field: f.key, reason: 'TYPE' }; if (!opts.has(v)) return { ok: false, field: f.key, reason: 'OPTION' }; break;
      case 'MULTI': if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return { ok: false, field: f.key, reason: 'TYPE' }; if ((v as string[]).some((x) => !opts.has(x))) return { ok: false, field: f.key, reason: 'OPTION' }; break;
    }
    out[f.key] = v as Answers[string];
  }
  return { ok: true, answers: out };
}
/** Digest of the answers (canonical JSON): the receipt Kiorly keeps instead of the answers themselves. */
export const answersSha256 = (a: Answers) => createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.keys(a).sort().map((k) => [k, a[k]])))).digest('hex');

export interface ScorePoint { at: string; score: number; max: number; band?: string }
/** T02: scores over time for the chart, oldest first, with the change since the first point (lower is better for pain instruments: `lowerIsBetter`). */
export function outcomeTrend(points: ScorePoint[], lowerIsBetter = true): { points: ScorePoint[]; change: number | null; improved: boolean | null } {
  const ps = points.filter((p) => Number.isFinite(p.score) && Number.isFinite(Date.parse(p.at))).sort((a, b) => a.at.localeCompare(b.at));
  if (ps.length < 2) return { points: ps, change: null, improved: null };
  const change = ps[ps.length - 1]!.score - ps[0]!.score;
  return { points: ps, change, improved: change === 0 ? null : lowerIsBetter ? change < 0 : change > 0 };
}

// ── home exercise programmes (T03) ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Exercise { ref: string; name: string; nameAr?: string; sets: number; reps?: number; holdSeconds?: number; perDay: number; days: number[]; mediaUrl?: string; mediaKind?: 'IMAGE' | 'VIDEO'; notes?: string; notesAr?: string }
export interface Programme { programmeRef: string; title: string; titleAr?: string; startsOn: string; endsOn?: string; timezone: string; exercises: Exercise[]; log: { date: string; exerciseRef: string; done: number }[] }
const dow = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay(); // 0 Sunday ... 6 Saturday

/** Today's list: each exercise due today with how many of its daily rounds are ticked. */
export function today(p: Programme, date: string): { exercise: Exercise; due: number; done: number }[] {
  if (date < p.startsOn || (p.endsOn && date > p.endsOn)) return [];
  return p.exercises.filter((e) => e.days.includes(dow(date))).map((e) => ({ exercise: e, due: e.perDay, done: Math.min(e.perDay, p.log.filter((l) => l.date === date && l.exerciseRef === e.ref).reduce((s, l) => s + l.done, 0)) }));
}
/** Adherence over the last `days` days up to `until` (inclusive): rounds done over rounds due, per day and overall. What the physio sees before the next session. */
export function adherence(p: Programme, until: string, days = 7): { rate: number | null; due: number; done: number; byDay: { date: string; due: number; done: number }[] } {
  const byDay: { date: string; due: number; done: number }[] = [];
  const end = Date.parse(`${until}T00:00:00Z`);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(end - i * 86_400_000).toISOString().slice(0, 10);
    const t = today(p, d);
    byDay.push({ date: d, due: t.reduce((s, x) => s + x.due, 0), done: t.reduce((s, x) => s + x.done, 0) });
  }
  const due = byDay.reduce((s, x) => s + x.due, 0), done = byDay.reduce((s, x) => s + x.done, 0);
  return { rate: due ? Math.round((done / due) * 100) : null, due, done, byDay };
}
/** A tick is for today or yesterday only (no back-filling a week), for an exercise due that day, never above its daily rounds. */
export function checkTick(p: Programme, t: { date: string; exerciseRef: string; done: number }, todayDate: string): 'OK' | 'DATE_NOT_ALLOWED' | 'NOT_DUE' | 'TOO_MANY' {
  const y = new Date(Date.parse(`${todayDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  if (t.date !== todayDate && t.date !== y) return 'DATE_NOT_ALLOWED';
  const row = today(p, t.date).find((x) => x.exercise.ref === t.exerciseRef);
  if (!row) return 'NOT_DUE';
  if (!Number.isInteger(t.done) || t.done < 1 || row.done + t.done > row.due) return 'TOO_MANY';
  return 'OK';
}

// ── family view (N04) ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type FamilyScope = 'VIEW' | 'VIEW_AND_PAY';
export interface FamilyGrantFacts { ownerSub: string; memberSub: string; scope: FamilyScope; status: 'ACTIVE' | 'REVOKED' | 'PENDING'; expiresAt: Date }
/** A family member reads (and, with VIEW_AND_PAY, pays) only while the owner's grant is active and unexpired. Messages and changes stay with the owner. */
export function familyMay(g: FamilyGrantFacts | null, member: string, action: 'VIEW' | 'PAY', now = Date.now()): boolean {
  if (!g || g.memberSub !== member || g.status !== 'ACTIVE' || g.expiresAt.getTime() <= now) return false;
  return action === 'VIEW' || g.scope === 'VIEW_AND_PAY';
}
export const FAMILY_MAX_DAYS = 365;
