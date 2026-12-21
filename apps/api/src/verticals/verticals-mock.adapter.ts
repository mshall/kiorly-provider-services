import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { answersSha256, estimateSha256, type Answers, type FormTemplateView, type PlanView, type Programme, type ProviderTarget, type ScorePoint, type Slot, type VerticalProduct } from './vertical-core';
import { FamilyViewFacts, FormDue, HoldFacts, ProviderFacts, ServiceFacts, VerticalPort, VerticalPortError } from './verticals.port';

/**
 * MOCK vertical products (VERTICALS_MODE=mock, the default): one practice, centre, agency and physio clinic with synthetic services, free times, forms, plans and an
 * exercise programme. It behaves like the contract (idempotent holds that expire, SLOT_UNAVAILABLE on overlap, FEATURE_DISABLED with the vertical's flag key, PLAN_CHANGED)
 * so the patient app is testable end to end. SYNTHETIC data only; nothing here is a real organisation, price, instrument licence or clinical wording.
 */
const TZ = 'Africa/Cairo';
const P: ProviderFacts[] = [
  { product: 'DENTAL', registrationId: 'pr_dental_mock', orgRef: 'mock-dental-1', name: 'Demo Dental Practice', nameAr: 'عيادة أسنان تجريبية', area: 'Maadi', areaAr: 'المعادي', timezone: TZ, homeVisits: false },
  { product: 'RADIOLOGY', registrationId: 'pr_radiology_mock', orgRef: 'mock-radiology-1', name: 'Demo Imaging Centre', nameAr: 'مركز أشعة تجريبي', area: 'Dokki', areaAr: 'الدقي', timezone: TZ, homeVisits: false },
  { product: 'NURSE', registrationId: null, orgRef: 'mock-nurse-1', name: 'Demo Home Nursing Agency', nameAr: 'وكالة تمريض منزلي تجريبية', area: 'Heliopolis', areaAr: 'مصر الجديدة', timezone: TZ, homeVisits: true },
  { product: 'PHYSIO', registrationId: null, orgRef: 'mock-physio-1', name: 'Demo Physiotherapy Centre', nameAr: 'مركز علاج طبيعي تجريبي', area: 'Zamalek', areaAr: 'الزمالك', timezone: TZ, homeVisits: true },
];
const S: Record<VerticalProduct, ServiceFacts[]> = {
  DENTAL: [{ serviceRef: 'dental-checkup', name: 'Check-up and cleaning', nameAr: 'كشف وتنظيف', durationMinutes: 30, atHome: false, priceMinor: 60000, currency: 'EGP', depositMinor: 10000, selfBookable: true }],
  RADIOLOGY: [{ serviceRef: 'xray-chest', name: 'Chest X-ray', nameAr: 'أشعة سينية على الصدر', durationMinutes: 15, atHome: false, priceMinor: 45000, currency: 'EGP', depositMinor: null, selfBookable: true }],
  NURSE: [{ serviceRef: 'nurse-home-visit', name: 'Home nursing visit', nameAr: 'زيارة تمريض منزلية', durationMinutes: 60, atHome: true, priceMinor: 50000, currency: 'EGP', depositMinor: null, selfBookable: true }],
  PHYSIO: [
    { serviceRef: 'physio-clinic', name: 'Physiotherapy session at the centre', nameAr: 'جلسة علاج طبيعي في المركز', durationMinutes: 45, atHome: false, priceMinor: 40000, currency: 'EGP', depositMinor: null, selfBookable: true },
    { serviceRef: 'physio-home', name: 'Physiotherapy session at home', nameAr: 'جلسة علاج طبيعي في المنزل', durationMinutes: 60, atHome: true, priceMinor: 65000, currency: 'EGP', depositMinor: 15000, selfBookable: true },
  ],
};
const FLAG: Record<VerticalProduct, { booking: string; forms: string }> = {
  DENTAL: { booking: 'dental.online_booking', forms: 'dental.digital_forms' }, RADIOLOGY: { booking: 'radiology.online_booking', forms: 'radiology.digital_forms' },
  NURSE: { booking: 'nurse.online_booking', forms: 'nurse.digital_forms' }, PHYSIO: { booking: 'clinic.physio_online_booking', forms: 'clinic.physio_digital_forms' },
};
const TEMPLATES: Record<string, FormTemplateView & { product: VerticalProduct }> = {
  'dental-history': { product: 'DENTAL', templateRef: 'dental-history', version: 2, status: 'PUBLISHED', kind: 'INTAKE', title: 'Medical history', titleAr: 'التاريخ المرضي', requiresSignature: false, wordingSha256: 'a'.repeat(64), fields: [
    { key: 'conditions', kind: 'MULTI', label: 'Do you have any of these?', labelAr: 'هل لديك أي مما يلي؟', options: [{ value: 'diabetes', label: 'Diabetes', labelAr: 'السكري' }, { value: 'heart', label: 'Heart condition', labelAr: 'مرض بالقلب' }, { value: 'bleeding', label: 'Bleeding disorder', labelAr: 'اضطراب نزيف' }, { value: 'none', label: 'None of these', labelAr: 'لا شيء مما سبق' }], required: true },
    { key: 'allergies', kind: 'TEXT', label: 'Allergies (medicines, latex)', labelAr: 'الحساسية (أدوية، لاتكس)', maxLength: 300 },
    { key: 'pregnant', kind: 'BOOLEAN', label: 'Could you be pregnant?', labelAr: 'هل يمكن أن تكوني حاملاً؟' }] },
  'dental-consent': { product: 'DENTAL', templateRef: 'dental-consent', version: 1, status: 'PUBLISHED', kind: 'CONSENT', title: 'Consent to examination', titleAr: 'الموافقة على الفحص', requiresSignature: true, wordingSha256: 'b'.repeat(64), fields: [
    { key: 'agree', kind: 'BOOLEAN', label: 'I agree to the examination described by the practice', labelAr: 'أوافق على الفحص كما وصفته العيادة', required: true },
    { key: 'signature', kind: 'SIGNATURE', label: 'Type your full name to sign', labelAr: 'اكتب اسمك الكامل للتوقيع', required: true }] },
  'imaging-safety': { product: 'RADIOLOGY', templateRef: 'imaging-safety', version: 1, status: 'PUBLISHED', kind: 'QUESTIONNAIRE', title: 'Imaging safety questions', titleAr: 'أسئلة السلامة قبل الأشعة', requiresSignature: false, wordingSha256: 'c'.repeat(64), fields: [
    { key: 'pregnant', kind: 'BOOLEAN', label: 'Could you be pregnant?', labelAr: 'هل يمكن أن تكوني حاملاً؟', required: true },
    { key: 'implants', kind: 'SINGLE', label: 'Metal implants or devices?', labelAr: 'هل لديك زرعات معدنية أو أجهزة؟', options: [{ value: 'no', label: 'No', labelAr: 'لا' }, { value: 'yes', label: 'Yes', labelAr: 'نعم' }, { value: 'unsure', label: 'Not sure', labelAr: 'غير متأكد' }], required: true }] },
  'home-safety': { product: 'NURSE', templateRef: 'home-safety', version: 1, status: 'PUBLISHED', kind: 'INTAKE', title: 'Before the first home visit', titleAr: 'قبل أول زيارة منزلية', requiresSignature: false, wordingSha256: 'd'.repeat(64), fields: [
    { key: 'pets', kind: 'BOOLEAN', label: 'Pets at home?', labelAr: 'هل توجد حيوانات أليفة في المنزل؟', required: true },
    { key: 'access', kind: 'TEXT', label: 'How should the nurse get in (floor, lift)?', labelAr: 'كيف تصل الممرضة (الدور، المصعد)؟', maxLength: 300 }] },
  'pain-nrs': { product: 'PHYSIO', templateRef: 'pain-nrs', version: 1, status: 'PUBLISHED', kind: 'OUTCOME', title: 'Pain score (0 to 10)', titleAr: 'درجة الألم (من 0 إلى 10)', requiresSignature: false, wordingSha256: 'e'.repeat(64), instrument: { code: 'NPRS', licence: 'CONFIRMED' }, fields: [
    { key: 'now', kind: 'SCALE', label: 'Your pain right now', labelAr: 'ألمك الآن', min: 0, max: 10, required: true },
    { key: 'worst', kind: 'SCALE', label: 'Your worst pain in the last 24 hours', labelAr: 'أسوأ ألم خلال 24 ساعة', min: 0, max: 10, required: true }] },
};
const DUE: Record<VerticalProduct, { templateRef: string; reason: FormDue['reason'] }[]> = {
  DENTAL: [{ templateRef: 'dental-history', reason: 'BEFORE_VISIT' }, { templateRef: 'dental-consent', reason: 'CONSENT' }],
  RADIOLOGY: [{ templateRef: 'imaging-safety', reason: 'BEFORE_VISIT' }], NURSE: [{ templateRef: 'home-safety', reason: 'BEFORE_VISIT' }], PHYSIO: [{ templateRef: 'pain-nrs', reason: 'OUTCOME_CHECK' }],
};
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

function planOf(product: VerticalProduct): PlanView | null {
  const wording = { status: 'APPROVED' as const, text: 'I have read the plan and the estimate and I accept them. I can withdraw before treatment starts.', textAr: 'قرأت الخطة والتقدير وأوافق عليهما، ويمكنني الانسحاب قبل بدء العلاج.' };
  let p: Omit<PlanView, 'estimateSha256'> | null = null;
  if (product === 'DENTAL') p = { planRef: 'mock-dental-plan-1', version: 3, kind: 'TREATMENT', title: 'Treatment plan', titleAr: 'خطة العلاج', state: 'PRESENTED', acceptanceWording: wording, phases: [
    { phase: 1, title: 'Urgent care', titleAr: 'رعاية عاجلة', items: [{ ref: 'i1', label: 'Filling, tooth 36', labelAr: 'حشو، سن 36', sessionsPlanned: 1, sessionsDone: 0, status: 'PLANNED' }] },
    { phase: 2, title: 'Gum care', titleAr: 'علاج اللثة', items: [{ ref: 'i2', label: 'Deep cleaning', labelAr: 'تنظيف عميق', sessionsPlanned: 2, sessionsDone: 0, status: 'PLANNED' }] },
    { phase: 3, title: 'Restoration', titleAr: 'الترميم', items: [{ ref: 'i3', label: 'Crown, tooth 46', labelAr: 'تاج، سن 46', sessionsPlanned: 2, sessionsDone: 0, status: 'PLANNED' }] }],
    estimate: { currency: 'EGP', totalMinor: 610000, patientShareMinor: 610000, validUntil: `${day(30)}T23:59:59Z`, lines: [{ code: 'D2391', label: 'Filling', labelAr: 'حشو', quantity: 1, unitMinor: 60000 }, { code: 'D4341', label: 'Deep cleaning', labelAr: 'تنظيف عميق', quantity: 2, unitMinor: 75000 }, { code: 'D2740', label: 'Crown', labelAr: 'تاج', quantity: 1, unitMinor: 400000 }] } };
  if (product === 'PHYSIO') p = { planRef: 'mock-physio-plan-1', version: 1, kind: 'PROGRAMME', title: 'Lower back programme', titleAr: 'برنامج أسفل الظهر', state: 'IN_PROGRESS', acceptanceWording: wording, phases: [
    { phase: 1, title: 'Sessions', titleAr: 'الجلسات', items: [{ ref: 'p1', label: 'Physiotherapy session', labelAr: 'جلسة علاج طبيعي', sessionsPlanned: 10, sessionsDone: 4, status: 'IN_PROGRESS' }] }],
    estimate: { currency: 'EGP', totalMinor: 400000, patientShareMinor: 400000, lines: [{ code: 'PT-SESSION', label: 'Session', labelAr: 'جلسة', quantity: 10, unitMinor: 40000 }] } };
  if (product === 'NURSE') p = { planRef: 'mock-nurse-plan-1', version: 1, kind: 'CARE', title: 'Wound care at home', titleAr: 'العناية بالجرح في المنزل', state: 'PRESENTED', acceptanceWording: wording, phases: [
    { phase: 1, title: 'Two weeks', titleAr: 'أسبوعان', items: [{ ref: 'n1', label: 'Home visit', labelAr: 'زيارة منزلية', sessionsPlanned: 6, sessionsDone: 0, status: 'PLANNED' }] }],
    estimate: { currency: 'EGP', totalMinor: 300000, patientShareMinor: 300000, lines: [{ code: 'NV', label: 'Home visit', labelAr: 'زيارة منزلية', quantity: 6, unitMinor: 50000 }] } };
  return p ? { ...p, estimateSha256: estimateSha256(p.estimate) } : null;
}

@Injectable()
export class MockVerticalAdapter implements VerticalPort {
  down = false;
  /** Flag keys switched OFF at the (mock) provider: the route answers 403 FEATURE_DISABLED with the key, like the real products. */
  readonly off = new Set<string>();
  readonly holds = new Map<string, HoldFacts & { holdRef: string; orgRef: string; serviceRef: string; startsAt: string; endsAt: string; patientRef: string }>();
  readonly submissions: { orgRef: string; templateRef: string; patientRef: string; answersSha256: string; score?: ScorePoint }[] = [];
  readonly accepted = new Map<string, { version: number; patientRef: string }>();
  readonly ticks = new Map<string, { programmeRef: string; patientRef: string; date: string; exerciseRef: string; done: number }>();
  readonly familyCalls: { patientRef: string; grantRef: string }[] = [];
  /** Test hook: the provider changes the plan after the patient read it (PLAN_CHANGED on accept). */
  planBump = 0;
  holdSeconds = 600;

  reset() { this.down = false; this.off.clear(); this.holds.clear(); this.submissions.length = 0; this.accepted.clear(); this.ticks.clear(); this.familyCalls.length = 0; this.planBump = 0; this.holdSeconds = 600; }
  private gate(t: ProviderTarget, key?: string) {
    if (this.down) throw new VerticalPortError('UNREACHABLE', 'provider unreachable', true);
    if (!P.some((p) => p.product === t.product && p.orgRef === t.orgRef && p.registrationId === t.registrationId)) throw new VerticalPortError('ORG_NOT_FOUND', 'unknown organisation', false, 404);
    if (key && this.off.has(key)) throw new VerticalPortError('FEATURE_DISABLED', 'switched off for this organisation', false, 403, { key, scope: 'org' });
  }
  private service(t: ProviderTarget, ref: string) { const s = S[t.product].find((x) => x.serviceRef === ref); if (!s) throw new VerticalPortError('SERVICE_NOT_FOUND', 'unknown service', false, 404); return s; }
  private sweep() { const now = Date.now(); for (const h of this.holds.values()) if (h.status === 'HELD' && Date.parse(h.expiresAt) <= now) h.status = 'EXPIRED'; }

  async providers(product: VerticalProduct) { if (this.down) throw new VerticalPortError('UNREACHABLE', 'provider unreachable', true); return P.filter((p) => p.product === product && !this.off.has(FLAG[product].booking)); }
  async services(t: ProviderTarget) { this.gate(t, FLAG[t.product].booking); return S[t.product]; }
  async slots(t: ProviderTarget, serviceRef: string, from: string, to: string): Promise<Slot[]> {
    this.gate(t, FLAG[t.product].booking); const svc = this.service(t, serviceRef); this.sweep();
    const out: Slot[] = [];
    const start = Math.max(Date.parse(from), Date.now()), end = Math.min(Date.parse(to), Date.now() + 60 * 86_400_000);
    for (let d = new Date(new Date(start).toISOString().slice(0, 10) + 'T00:00:00Z').getTime(); d <= end; d += 86_400_000) {
      if (new Date(d).getUTCDay() === 5) continue; // closed on Fridays
      for (let m = 9 * 60; m + svc.durationMinutes <= 17 * 60; m += svc.durationMinutes) {
        const s = d + (m - 120) * 60_000; // 09:00-17:00 Cairo (UTC+2) in the synthetic calendar
        if (s <= Date.now() || s < start || s > end) continue;
        const e = s + svc.durationMinutes * 60_000;
        if ([...this.holds.values()].some((h) => h.orgRef === t.orgRef && (h.status === 'HELD' || h.status === 'CONFIRMED') && Date.parse(h.startsAt) < e && Date.parse(h.endsAt) > s)) continue;
        out.push({ startsAt: new Date(s).toISOString(), endsAt: new Date(e).toISOString(), clinicianRef: `${t.orgRef}-clinician-1` });
      }
    }
    return out;
  }
  async createHold(t: ProviderTarget, b: { holdRef: string; serviceRef: string; startsAt: string; endsAt: string; patientRef: string }) {
    this.gate(t, FLAG[t.product].booking); const svc = this.service(t, b.serviceRef); this.sweep();
    const same = [...this.holds.values()].find((h) => h.holdRef === b.holdRef);
    if (same) return { ...same };
    const s = Date.parse(b.startsAt), e = Date.parse(b.endsAt);
    if ([...this.holds.values()].some((h) => h.orgRef === t.orgRef && (h.status === 'HELD' || h.status === 'CONFIRMED') && Date.parse(h.startsAt) < e && Date.parse(h.endsAt) > s)) throw new VerticalPortError('SLOT_UNAVAILABLE', 'the time was just taken', false, 409);
    const holdId = `mh_${createHash('sha256').update(b.holdRef).digest('hex').slice(0, 16)}`;
    const h = { holdId, holdRef: b.holdRef, orgRef: t.orgRef, serviceRef: b.serviceRef, startsAt: b.startsAt, endsAt: b.endsAt, patientRef: b.patientRef, status: 'HELD' as const, expiresAt: new Date(Date.now() + this.holdSeconds * 1000).toISOString(), ...(svc.depositMinor ? { depositRequiredMinor: svc.depositMinor, currency: svc.currency } : {}) };
    this.holds.set(holdId, h);
    return { ...h };
  }
  private hold(t: ProviderTarget, id: string) { const h = this.holds.get(id); if (!h || h.orgRef !== t.orgRef) throw new VerticalPortError('HOLD_NOT_FOUND', 'unknown hold', false, 404); return h; }
  async confirmHold(t: ProviderTarget, holdId: string) {
    this.gate(t, FLAG[t.product].booking); this.sweep(); const h = this.hold(t, holdId);
    if (h.status === 'EXPIRED') throw new VerticalPortError('HOLD_EXPIRED', 'the hold expired', false, 409);
    if (h.status === 'RELEASED') throw new VerticalPortError('SLOT_UNAVAILABLE', 'the hold was released', false, 409);
    if (h.status === 'HELD') Object.assign(h, { status: 'CONFIRMED', bookingRef: `mb_${h.holdId.slice(3)}` });
    return { ...h };
  }
  async releaseHold(t: ProviderTarget, holdId: string) { this.gate(t); const h = this.hold(t, holdId); if (h.status === 'HELD' || h.status === 'CONFIRMED') h.status = 'RELEASED'; }

  async formsDue(t: ProviderTarget, patientRef: string): Promise<FormDue[]> {
    this.gate(t, FLAG[t.product].forms);
    return DUE[t.product].map((d) => {
      const tp = TEMPLATES[d.templateRef]!;
      const mine = this.submissions.filter((s) => s.orgRef === t.orgRef && s.templateRef === d.templateRef && s.patientRef === patientRef);
      const scores = tp.kind === 'OUTCOME' ? mine.map((s) => s.score!).filter(Boolean) : undefined;
      return { templateRef: tp.templateRef, version: tp.version, kind: tp.kind, title: tp.title, titleAr: tp.titleAr, reason: d.reason, ...(mine.length ? { lastSubmittedAt: mine[mine.length - 1]!.score?.at ?? new Date().toISOString() } : {}), ...(scores ? { scores } : {}) };
    });
  }
  async formTemplate(t: ProviderTarget, templateRef: string) {
    this.gate(t, FLAG[t.product].forms);
    const tp = TEMPLATES[templateRef];
    if (!tp || tp.product !== t.product) throw new VerticalPortError('TEMPLATE_NOT_FOUND', 'unknown form', false, 404);
    const { product: _p, ...view } = tp; void _p;
    return view;
  }
  async submitForm(t: ProviderTarget, templateRef: string, b: { version: number; patientRef: string; answers: Answers; wordingSha256: string; submittedAt: string }) {
    const tp = await this.formTemplate(t, templateRef);
    if (b.version !== tp.version || b.wordingSha256 !== tp.wordingSha256) throw new VerticalPortError('FORM_CHANGED', 'the form changed; reload it', false, 409);
    const sha = answersSha256(b.answers);
    const score = tp.kind === 'OUTCOME' ? { at: b.submittedAt, score: tp.fields.filter((f) => f.kind === 'SCALE').reduce((s, f) => s + Number(b.answers[f.key] ?? 0), 0), max: tp.fields.filter((f) => f.kind === 'SCALE').reduce((s, f) => s + (f.max ?? 0), 0) } : undefined;
    this.submissions.push({ orgRef: t.orgRef, templateRef, patientRef: b.patientRef, answersSha256: sha, ...(score ? { score } : {}) });
    return { submissionId: `ms_${this.submissions.length}`, answersSha256: sha, ...(score ? { score } : {}) };
  }

  async plans(t: ProviderTarget, _patientRef: string) {
    this.gate(t); const p = planOf(t.product); if (!p) return [];
    const acc = this.accepted.get(`${t.orgRef}:${p.planRef}`);
    const bumped = this.planBump ? { ...p, version: p.version + this.planBump, estimate: { ...p.estimate, totalMinor: (p.estimate.totalMinor ?? 0) + 1000 * this.planBump } } : p;
    const view = this.planBump ? { ...bumped, estimateSha256: estimateSha256(bumped.estimate) } : bumped;
    return [acc ? { ...view, state: 'ACCEPTED' as const } : view];
  }
  async acceptPlan(t: ProviderTarget, planRef: string, b: { planVersion: number; estimateSha256: string; patientRef: string }) {
    this.gate(t, 'kiorly.patient_plan_acceptance');
    const [p] = await this.plans(t, b.patientRef);
    if (!p || p.planRef !== planRef) throw new VerticalPortError('PLAN_NOT_FOUND', 'unknown plan', false, 404);
    if (p.version !== b.planVersion || p.estimateSha256 !== b.estimateSha256) throw new VerticalPortError('PLAN_CHANGED', 'the plan or estimate changed since you read it', false, 409);
    this.accepted.set(`${t.orgRef}:${planRef}`, { version: b.planVersion, patientRef: b.patientRef });
  }

  async programmes(t: ProviderTarget, patientRef: string): Promise<Programme[]> {
    this.gate(t, 'clinic.physio_hep_app');
    if (t.product !== 'PHYSIO') return [];
    const log = [...this.ticks.values()].filter((x) => x.patientRef === patientRef && x.programmeRef === 'mock-hep-1').map(({ date, exerciseRef, done }) => ({ date, exerciseRef, done }));
    return [{ programmeRef: 'mock-hep-1', title: 'Home exercises: lower back', titleAr: 'تمارين منزلية: أسفل الظهر', startsOn: day(-14), endsOn: day(28), timezone: TZ, log, exercises: [
      { ref: 'ex-bridge', name: 'Bridge', nameAr: 'تمرين الجسر', sets: 2, reps: 10, perDay: 2, days: [0, 1, 2, 3, 4, 5, 6], notes: 'Slow and controlled', notesAr: 'ببطء وتحكم' },
      { ref: 'ex-cat-camel', name: 'Cat-camel stretch', nameAr: 'تمرين القطة والجمل', sets: 1, reps: 10, perDay: 1, days: [0, 1, 2, 3, 4, 5, 6] },
      { ref: 'ex-walk', name: 'Walk', nameAr: 'مشي', sets: 1, holdSeconds: 900, perDay: 1, days: [0, 2, 4] }] }];
  }
  async logAdherence(t: ProviderTarget, programmeRef: string, b: { patientRef: string; date: string; exerciseRef: string; done: number; tickRef: string }) {
    this.gate(t, 'clinic.physio_hep_app');
    if (programmeRef !== 'mock-hep-1') throw new VerticalPortError('PROGRAMME_NOT_FOUND', 'unknown programme', false, 404);
    if (!this.ticks.has(b.tickRef)) this.ticks.set(b.tickRef, { programmeRef, patientRef: b.patientRef, date: b.date, exerciseRef: b.exerciseRef, done: b.done });
  }
  async familyView(t: ProviderTarget, patientRef: string, grantRef: string): Promise<FamilyViewFacts> {
    this.gate(t, 'nurse.family_portal');
    if (t.product !== 'NURSE') throw new VerticalPortError('FEATURE_DISABLED', 'family view is a Nurse feature', false, 403, { key: 'nurse.family_portal', scope: 'org' });
    this.familyCalls.push({ patientRef, grantRef });
    const at = (d: number, h: number) => new Date(Date.parse(`${day(d)}T00:00:00Z`) + (h - 2) * 3600_000).toISOString();
    return {
      schedule: [{ ref: 'v-next', startsAt: at(1, 10), endsAt: at(1, 11), state: 'CONFIRMED', kind: 'VISIT' }, { ref: 'v-after', startsAt: at(3, 10), endsAt: at(3, 11), state: 'CONFIRMED', kind: 'VISIT' }],
      carePlan: { title: 'Wound care at home', titleAr: 'العناية بالجرح في المنزل', goals: ['Wound closed in two weeks', 'Walks to the door unaided'], goalsAr: ['التئام الجرح خلال أسبوعين', 'المشي إلى الباب دون مساعدة'] },
      visitSummaries: [{ ref: 'v-last', at: at(-1, 10), summary: 'Dressing changed; healing as expected.', summaryAr: 'تم تغيير الضماد؛ الالتئام كما هو متوقع.' }],
      invoices: [{ invoiceRef: 'mock-inv-n1', issuedAt: at(-1, 12), totalMinor: 50000, balanceMinor: 50000, currency: 'EGP' }],
    };
  }
}
