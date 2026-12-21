/**
 * OB-36 provider success after activation (mandate section 28): pure rules. Detects setup gaps for a provider organisation from what Kiorly already holds
 * (the onboarding application, the partner connection's PHI-free readiness snapshot, the marketplace listing), decides whether a nudge may go out
 * (consent, opt-out, frequency caps, holdout), and measures whether nudges help (resolution rate, nudged vs holdout). No I/O, no clock reads.
 */
import { createHash } from 'node:crypto';

export { SIGNALS, type SignalKind, WEIGHT, healthScore } from '@kiorly/platform/common/provider-health';
import { SIGNALS, type SignalKind, WEIGHT, healthScore } from '@kiorly/platform/common/provider-health';
export interface DetectedSignal { orgRef: string; product: string; signal: SignalKind; source: 'APPLICATION' | 'CONNECTION' | 'LISTING'; sourceRef: string; detail: Record<string, number | string | boolean> }

/**
 * The hub template per signal: a reminder, a short tutorial pointer and a recommendation, AR and EN. Purpose MARKETING (opt-in only, never falls back to another
 * channel, quiet hours and the unsubscribe link honoured). These are ops-registered hub templates: proposed by one super admin and ACTIVE only after a second
 * approves (founder gate GPS1 covers the wording); until then the hub answers TEMPLATE_UNKNOWN and nothing is sent.
 */
export const TEMPLATE_OF: Record<SignalKind, string> = {
  ABANDONED_ONBOARDING: 'kiorly.provider_success_onboarding', INCOMPLETE_SETUP: 'kiorly.provider_success_setup', UNACCEPTED_INVITES: 'kiorly.provider_success_invites',
  MISSING_CATALOGUE: 'kiorly.provider_success_catalogue', MISSING_AVAILABILITY: 'kiorly.provider_success_availability', INACTIVE_LISTING: 'kiorly.provider_success_listing', SUBSCRIPTION_ISSUE: 'kiorly.provider_success_subscription',
};
/** Weights for the activation health score (100 = nothing open). PROPOSED_DEFAULT. */
export const PURPOSE = 'MARKETING';
const tpl = (en: string, ar: string, subjectEn: string, subjectAr: string) => ({ purposes: [PURPOSE], variables: { org: 'orgName' }, required: ['org'], textEn: en, textAr: ar, subjectEn, subjectAr });
export const TEMPLATE_TEXT: Record<SignalKind, ReturnType<typeof tpl>> = {
  ABANDONED_ONBOARDING: tpl('{org}: your Kiorly application is waiting for you. Open the onboarding page to finish the next step; the help guide there walks you through it in a few minutes.', '{org}: طلب الانضمام إلى كيورلي بانتظارك. افتح صفحة الانضمام لإكمال الخطوة التالية؛ يشرحها دليل المساعدة هناك في دقائق.', 'Finish your Kiorly application', 'أكمل طلب الانضمام إلى كيورلي'),
  INCOMPLETE_SETUP: tpl('{org}: a few setup items are still open, so some features are limited. Open your setup checklist to see what is left; most items take a minute.', '{org}: ما زالت بعض خطوات الإعداد مفتوحة، لذلك بعض الخصائص محدودة. افتح قائمة الإعداد لترى ما تبقى؛ معظمها يستغرق دقيقة.', 'Finish your setup', 'أكمل الإعداد'),
  UNACCEPTED_INVITES: tpl('{org}: some team invitations have not been accepted yet. Remind your team or resend the invitations from the staff page.', '{org}: بعض دعوات الفريق لم تُقبل بعد. ذكّر فريقك أو أعد إرسال الدعوات من صفحة الفريق.', 'Team invitations waiting', 'دعوات الفريق بانتظار القبول'),
  MISSING_CATALOGUE: tpl('{org}: patients cannot book you yet because your services or prices are missing. Add them from the services page; we recommend starting with your most requested service.', '{org}: لا يستطيع المرضى الحجز لديك بعد لأن الخدمات أو الأسعار غير مضافة. أضفها من صفحة الخدمات؛ ننصح بالبدء بأكثر خدمة مطلوبة.', 'Add your services', 'أضف خدماتك'),
  MISSING_AVAILABILITY: tpl('{org}: there are no open times for patients to book. Add your working hours from the schedule page so you appear in search.', '{org}: لا توجد مواعيد متاحة للحجز. أضف ساعات العمل من صفحة الجدول لتظهر في نتائج البحث.', 'Add your working hours', 'أضف ساعات العمل'),
  INACTIVE_LISTING: tpl('{org}: your Kiorly listing is paused, so patients cannot find you. Open your listing settings to turn it back on when you are ready.', '{org}: صفحتك على كيورلي متوقفة مؤقتًا، لذلك لا يجدك المرضى. افتح إعدادات الصفحة لإعادة تشغيلها عندما تكون جاهزًا.', 'Your listing is paused', 'صفحتك متوقفة مؤقتًا'),
  SUBSCRIPTION_ISSUE: tpl('{org}: your Kiorly plan needs attention. Open the plan page to check it; your existing bookings are not affected.', '{org}: اشتراكك في كيورلي يحتاج إلى انتباه. افتح صفحة الاشتراك للتحقق منه؛ حجوزاتك الحالية لا تتأثر.', 'Check your plan', 'تحقق من اشتراكك'),
};

export interface SuccessConfig { abandonDays: number; perSignalCooldownDays: number; maxPerOrgPer30Days: number; holdoutPct: number; minCell: number; resolveWithinDays: number }
/** PROPOSED_DEFAULT (NEEDS_HUMAN): 7 days of silence, one reminder per signal a week, at most 3 per organisation in 30 days, 10 % holdout. */
export const DEFAULT_CONFIG: SuccessConfig = { abandonDays: 7, perSignalCooldownDays: 7, maxPerOrgPer30Days: 3, holdoutPct: 10, minCell: 5, resolveWithinDays: 14 };

const DAY = 86_400_000;
const CATALOGUE_STEPS = ['fees', 'appointment_types', 'nurse_services', 'nurse_prices', 'services', 'catalogue', 'prices', 'tests', 'price_list'];
const AVAILABILITY_STEPS = ['availability', 'doctor_availability', 'nurse_availability', 'schedule', 'hours', 'slots'];
const INVITE_STEPS = ['invite_receptionist', 'invite_staff', 'staff', 'team'];
const SUBSCRIPTION_STEPS = ['entitlement', 'subscription', 'plan'];
const PROVIDER_ACTION = ['DRAFT', 'AWAITING_SUBMISSION', 'AWAITING_DOCUMENTS', 'AWAITING_PROVIDER_ACTION', 'AWAITING_AGREEMENT', 'AWAITING_PAYMENT'];

export interface AppSnapshot { applicationId: string; orgRef: string; verticals: string[]; status: string; lastActivityAt: string; restrictedCapabilities: string[]; facts: { subscriptionReady?: boolean; workspaceProvisioned?: boolean; payReady?: boolean } }
export interface ConnectionSnapshot { id: string; kind: string; orgRef: string; status: string; updatedAt: Date; readiness: unknown }
export interface ListingSnapshot { id: string; orgRef: string; status: string; hasFees: boolean; nextSlotAt: Date | null; slotIndexedAt: Date | null }

const stepsOf = (readiness: unknown): Array<{ key: string; status: string }> => {
  const s = (readiness as { steps?: unknown })?.steps;
  return Array.isArray(s) ? s.filter((x): x is { key: string; status: string } => !!x && typeof x.key === 'string' && typeof x.status === 'string').slice(0, 60) : [];
};
const open = (steps: Array<{ key: string; status: string }>, keys: string[]) => steps.filter((s) => keys.includes(s.key) && s.status !== 'done' && s.status !== 'DONE' && s.status !== 'skipped');

/** Every open signal for the given snapshots. One signal per (organisation, signal, source); counts and step keys only. */
export function detectSignals(i: { apps: AppSnapshot[]; connections: ConnectionSnapshot[]; listings: ListingSnapshot[]; now: Date; cfg: SuccessConfig }): DetectedSignal[] {
  const out: DetectedSignal[] = [];
  const stale = (at: number) => at < i.now.getTime() - i.cfg.abandonDays * DAY;
  for (const a of i.apps) {
    const product = a.verticals[0] ?? 'CLINIC';
    if (PROVIDER_ACTION.includes(a.status) && stale(Date.parse(a.lastActivityAt))) out.push({ orgRef: a.orgRef, product, signal: 'ABANDONED_ONBOARDING', source: 'APPLICATION', sourceRef: a.applicationId, detail: { status: a.status, daysSilent: Math.floor((i.now.getTime() - Date.parse(a.lastActivityAt)) / DAY) } });
    if (['ACTIVATED', 'RESTRICTED'].includes(a.status)) {
      if (a.restrictedCapabilities.length || a.facts.workspaceProvisioned === false) out.push({ orgRef: a.orgRef, product, signal: 'INCOMPLETE_SETUP', source: 'APPLICATION', sourceRef: a.applicationId, detail: { restricted: a.restrictedCapabilities.length, workspace: a.facts.workspaceProvisioned !== false } });
      if (a.facts.subscriptionReady === false) out.push({ orgRef: a.orgRef, product, signal: 'SUBSCRIPTION_ISSUE', source: 'APPLICATION', sourceRef: a.applicationId, detail: { subscriptionReady: false } });
    }
  }
  for (const c of i.connections) {
    if (c.status === 'CHANGES_REQUESTED' && stale(c.updatedAt.getTime())) out.push({ orgRef: c.orgRef, product: c.kind, signal: 'ABANDONED_ONBOARDING', source: 'CONNECTION', sourceRef: c.id, detail: { status: c.status } });
    if (c.status === 'PAUSED') out.push({ orgRef: c.orgRef, product: c.kind, signal: 'INACTIVE_LISTING', source: 'CONNECTION', sourceRef: c.id, detail: { status: c.status } });
    if (!['APPROVED', 'LIVE'].includes(c.status)) continue;
    const steps = stepsOf(c.readiness);
    const add = (signal: SignalKind, keys: string[]) => { const o = open(steps, keys); if (o.length) out.push({ orgRef: c.orgRef, product: c.kind, signal, source: 'CONNECTION', sourceRef: c.id, detail: { openSteps: o.map((s) => s.key).join(',') } }); };
    add('MISSING_CATALOGUE', CATALOGUE_STEPS); add('MISSING_AVAILABILITY', AVAILABILITY_STEPS); add('UNACCEPTED_INVITES', INVITE_STEPS); add('SUBSCRIPTION_ISSUE', SUBSCRIPTION_STEPS);
    const pending = Number((c.readiness as { counts?: { invitesPending?: unknown } })?.counts?.invitesPending ?? 0);
    if (pending > 0 && !out.some((s) => s.sourceRef === c.id && s.signal === 'UNACCEPTED_INVITES')) out.push({ orgRef: c.orgRef, product: c.kind, signal: 'UNACCEPTED_INVITES', source: 'CONNECTION', sourceRef: c.id, detail: { invitesPending: pending } });
  }
  for (const l of i.listings) {
    if (l.status === 'PAUSED') out.push({ orgRef: l.orgRef, product: 'CLINIC', signal: 'INACTIVE_LISTING', source: 'LISTING', sourceRef: l.id, detail: { status: l.status } });
    else if (l.status === 'LIVE') {
      if (!l.hasFees) out.push({ orgRef: l.orgRef, product: 'CLINIC', signal: 'MISSING_CATALOGUE', source: 'LISTING', sourceRef: l.id, detail: { fees: 0 } });
      if (l.slotIndexedAt && !l.nextSlotAt) out.push({ orgRef: l.orgRef, product: 'CLINIC', signal: 'MISSING_AVAILABILITY', source: 'LISTING', sourceRef: l.id, detail: { nextSlotInDays: 'none' } });
    }
  }
  const seen = new Set<string>();
  return out.filter((s) => { const k = `${s.orgRef}|${s.signal}|${s.sourceRef}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Deterministic holdout: the same organisation and signal always land in the same cohort (no randomness to store, no re-rolls). */
export function cohortOf(orgRef: string, signal: string, holdoutPct: number): 'TREATMENT' | 'HOLDOUT' {
  const n = parseInt(createHash('sha256').update(`ob36|${orgRef}|${signal}`).digest('hex').slice(0, 8), 16) % 100;
  return n < holdoutPct ? 'HOLDOUT' : 'TREATMENT';
}


export type NudgeDecision = { send: true } | { send: false; status: 'SKIPPED_HOLDOUT' | 'SKIPPED_NO_CONSENT' | 'SKIPPED_OPTED_OUT' | 'SKIPPED_CAP' | 'SKIPPED_NO_CONTACT'; reason: string };
/** Consent first (recorded, not assumed), then opt-out, then the per-signal cooldown and the per-organisation monthly cap. The holdout is never nudged. */
export function decideNudge(i: { cohort: string; consent: boolean; optedOut: boolean; hasContact: boolean; lastForSignal: Date | null; sentLast30Days: number; now: Date; cfg: SuccessConfig }): NudgeDecision {
  if (i.cohort === 'HOLDOUT') return { send: false, status: 'SKIPPED_HOLDOUT', reason: 'control group (measures whether nudges help)' };
  if (i.optedOut) return { send: false, status: 'SKIPPED_OPTED_OUT', reason: 'the organisation opted out' };
  if (!i.consent) return { send: false, status: 'SKIPPED_NO_CONSENT', reason: 'no recorded consent for setup reminders' };
  if (!i.hasContact) return { send: false, status: 'SKIPPED_NO_CONTACT', reason: 'no recorded WhatsApp opt-in on the partner connection' };
  if (i.lastForSignal && i.lastForSignal.getTime() > i.now.getTime() - i.cfg.perSignalCooldownDays * DAY) return { send: false, status: 'SKIPPED_CAP', reason: `one reminder per signal every ${i.cfg.perSignalCooldownDays} days` };
  if (i.sentLast30Days >= i.cfg.maxPerOrgPer30Days) return { send: false, status: 'SKIPPED_CAP', reason: `at most ${i.cfg.maxPerOrgPer30Days} reminders per organisation in 30 days` };
  return { send: true };
}

/**
 * Do nudges help? Among signals first seen in the window and old enough to judge (resolveWithinDays), the share resolved within that time:
 * NUDGED (treatment with at least one SENT nudge) vs HOLDOUT. Cells below minCell are suppressed. Uplift = nudged rate minus holdout rate, in points.
 */
export function effectiveness(signals: Array<{ signal: string; cohort: string; firstSeenAt: Date; resolvedAt: Date | null; sent: number }>, now: Date, cfg: SuccessConfig) {
  const judged = signals.filter((s) => s.firstSeenAt.getTime() <= now.getTime() - cfg.resolveWithinDays * DAY);
  const rate = (xs: typeof judged) => {
    if (xs.length < cfg.minCell) return { n: xs.length, resolvedPct: null as number | null, suppressed: xs.length > 0 };
    const ok = xs.filter((s) => s.resolvedAt && s.resolvedAt.getTime() - s.firstSeenAt.getTime() <= cfg.resolveWithinDays * DAY).length;
    return { n: xs.length, resolvedPct: Math.round((ok / xs.length) * 1000) / 10, suppressed: false };
  };
  const cell = (xs: typeof judged) => {
    const nudged = rate(xs.filter((s) => s.cohort === 'TREATMENT' && s.sent > 0)); const holdout = rate(xs.filter((s) => s.cohort === 'HOLDOUT'));
    return { nudged, holdout, upliftPoints: nudged.resolvedPct !== null && holdout.resolvedPct !== null ? Math.round((nudged.resolvedPct - holdout.resolvedPct) * 10) / 10 : null };
  };
  return { resolveWithinDays: cfg.resolveWithinDays, overall: cell(judged), bySignal: SIGNALS.map((k) => ({ signal: k, ...cell(judged.filter((s) => s.signal === k)) })) };
}
