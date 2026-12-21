/**
 * OB-15 Provider Operations Center: the queue catalogue (mandate §26). Pure data and pure functions only, so the detector, the SLA timers, routing and
 * the console share one definition. Every queue names its skill (who works it), its base priority, whether it blocks the onboarding workflow, the
 * actions that resolve it and the required action shown to ops (a code; the console localises it).
 */

export const QUEUES = [
  'MISSING_DOCUMENTS', 'LOW_CONFIDENCE_EXTRACTION', 'IDENTITY_MISMATCH', 'VERIFICATION_FAILURE', 'PROVIDER_OUTAGE', 'HIGH_RISK', 'DUPLICATE', 'REGULATORY',
  'CONTRACT', 'PAYMENT', 'PROVISIONING_FAILURE', 'MIGRATION_FAILURE', 'EXPIRING_CREDENTIAL', 'APPEAL', 'SUSPENDED_PROVIDER',
] as const;
export type Queue = (typeof QUEUES)[number];

export const SKILLS = ['DOCUMENTS', 'IDENTITY', 'RISK_COMPLIANCE', 'COMMERCIAL', 'TECHNICAL'] as const;
export type Skill = (typeof SKILLS)[number];

export type Priority = 'P1' | 'P2' | 'P3' | 'P4';
export const PRIORITIES: Priority[] = ['P1', 'P2', 'P3', 'P4'];
/** SLA per priority, in minutes (a queue can be tighter). */
export const SLA_MINUTES: Record<Priority, number> = { P1: 4 * 60, P2: 24 * 60, P3: 72 * 60, P4: 120 * 60 };

export const CASE_STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING_PROVIDER', 'AWAITING_APPROVAL', 'RESOLVED', 'CANCELLED'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
export const OPEN_STATUSES: CaseStatus[] = ['OPEN', 'IN_PROGRESS', 'WAITING_PROVIDER', 'AWAITING_APPROVAL'];

export const ACTIONS = [
  'VERIFY_TASK', 'REJECT_TASK', 'REQUEST_PROVIDER_ACTION', 'ACCEPT_EXTRACTION', 'CLEAR_RISK_SIGNAL', 'MARK_NOT_DUPLICATE', 'REJECT_APPLICATION',
  'LIFT_SUSPENSION', 'RETRY_PROVISIONING', 'UPHOLD_APPEAL', 'DENY_APPEAL', 'ACKNOWLEDGE',
] as const;
export type Action = (typeof ACTIONS)[number];

/** Actions that change a regulated, risk or final decision: a second ops person approves them (maker-checker). */
export const CHECKER_ACTIONS: ReadonlySet<Action> = new Set<Action>(['CLEAR_RISK_SIGNAL', 'MARK_NOT_DUPLICATE', 'REJECT_APPLICATION', 'LIFT_SUSPENSION', 'UPHOLD_APPEAL']);
/** Queues where even a task verification needs the checker (identity, risk and regulatory decisions). */
export const CHECKER_QUEUES: ReadonlySet<Queue> = new Set<Queue>(['IDENTITY_MISMATCH', 'HIGH_RISK', 'DUPLICATE', 'REGULATORY', 'APPEAL']);
export const needsChecker = (queue: Queue, action: Action) => CHECKER_ACTIONS.has(action) || (action === 'VERIFY_TASK' && CHECKER_QUEUES.has(queue));

export interface QueueDef { queue: Queue; skill: Skill; priority: Priority; slaMinutes?: number; blocking: boolean; requiredAction: string; actions: Action[]; signal: boolean }
const q = (queue: Queue, skill: Skill, priority: Priority, requiredAction: string, actions: Action[], o: { blocking?: boolean; slaMinutes?: number; signal?: boolean } = {}): QueueDef =>
  ({ queue, skill, priority, requiredAction, actions: [...actions, 'ACKNOWLEDGE'].filter((a, i, all) => all.indexOf(a) === i) as Action[], blocking: o.blocking ?? true, slaMinutes: o.slaMinutes, signal: o.signal ?? false });

export const QUEUE_DEFS: Record<Queue, QueueDef> = {
  MISSING_DOCUMENTS: q('MISSING_DOCUMENTS', 'DOCUMENTS', 'P3', 'REQUEST_MISSING_DOCUMENTS', ['REQUEST_PROVIDER_ACTION', 'REJECT_APPLICATION']),
  LOW_CONFIDENCE_EXTRACTION: q('LOW_CONFIDENCE_EXTRACTION', 'DOCUMENTS', 'P3', 'READ_DOCUMENT_BY_HAND', ['ACCEPT_EXTRACTION', 'REQUEST_PROVIDER_ACTION']),
  IDENTITY_MISMATCH: q('IDENTITY_MISMATCH', 'IDENTITY', 'P2', 'CONFIRM_IDENTITY', ['CLEAR_RISK_SIGNAL', 'REQUEST_PROVIDER_ACTION', 'REJECT_APPLICATION']),
  VERIFICATION_FAILURE: q('VERIFICATION_FAILURE', 'DOCUMENTS', 'P2', 'REVIEW_FAILED_VERIFICATION', ['VERIFY_TASK', 'REJECT_TASK', 'REQUEST_PROVIDER_ACTION', 'REJECT_APPLICATION']),
  PROVIDER_OUTAGE: q('PROVIDER_OUTAGE', 'TECHNICAL', 'P1', 'WAIT_FOR_PROVIDER_OR_VERIFY_BY_HAND', ['VERIFY_TASK'], { slaMinutes: 2 * 60, signal: true }),
  HIGH_RISK: q('HIGH_RISK', 'RISK_COMPLIANCE', 'P1', 'REVIEW_RISK', ['CLEAR_RISK_SIGNAL', 'REQUEST_PROVIDER_ACTION', 'REJECT_APPLICATION']),
  DUPLICATE: q('DUPLICATE', 'IDENTITY', 'P2', 'RESOLVE_DUPLICATE', ['MARK_NOT_DUPLICATE', 'REJECT_APPLICATION']),
  REGULATORY: q('REGULATORY', 'RISK_COMPLIANCE', 'P1', 'REVIEW_REGULATORY_SIGNAL', ['CLEAR_RISK_SIGNAL', 'REJECT_APPLICATION'], { slaMinutes: 4 * 60 }),
  CONTRACT: q('CONTRACT', 'COMMERCIAL', 'P3', 'CHASE_AGREEMENT', ['REQUEST_PROVIDER_ACTION']),
  PAYMENT: q('PAYMENT', 'COMMERCIAL', 'P2', 'CHASE_PAYMENT_SETUP', ['REQUEST_PROVIDER_ACTION'], { slaMinutes: 48 * 60 }),
  PROVISIONING_FAILURE: q('PROVISIONING_FAILURE', 'TECHNICAL', 'P1', 'FIX_AND_RETRY_PROVISIONING', ['RETRY_PROVISIONING']),
  MIGRATION_FAILURE: q('MIGRATION_FAILURE', 'TECHNICAL', 'P2', 'FIX_MIGRATION', [], { signal: true }),
  EXPIRING_CREDENTIAL: q('EXPIRING_CREDENTIAL', 'DOCUMENTS', 'P3', 'REQUEST_RENEWAL', ['REQUEST_PROVIDER_ACTION', 'VERIFY_TASK'], { blocking: false }),
  APPEAL: q('APPEAL', 'RISK_COMPLIANCE', 'P2', 'DECIDE_APPEAL', ['UPHOLD_APPEAL', 'DENY_APPEAL'], { slaMinutes: 72 * 60, signal: true }),
  SUSPENDED_PROVIDER: q('SUSPENDED_PROVIDER', 'RISK_COMPLIANCE', 'P1', 'REVIEW_SUSPENSION', ['LIFT_SUSPENSION', 'REQUEST_PROVIDER_ACTION', 'VERIFY_TASK']),
};
/** Queues a product, a verification registry or a migration may raise directly (the others come from the detector). */
export const SIGNAL_QUEUES: Queue[] = QUEUES.filter((x) => QUEUE_DEFS[x].signal);

/** Provider message templates (e-mail through the MessagingHub). Ids and the application reference only: never document contents or health data. */
export const MESSAGE_TEMPLATES = ['DOCUMENTS_NEEDED', 'RESUBMIT_DOCUMENT', 'CREDENTIAL_RENEWAL', 'AGREEMENT_REMINDER', 'PAYMENT_SETUP_REMINDER', 'APPEAL_RECEIVED', 'APPEAL_DECIDED', 'UNDER_REVIEW'] as const;
export type MessageTemplate = (typeof MESSAGE_TEMPLATES)[number];
const MSG: Record<MessageTemplate, { en: [string, string]; ar: [string, string] }> = {
  DOCUMENTS_NEEDED: { en: ['Documents needed for your application', 'Some documents are still needed for application {ref}. Please sign in to Kiorly to upload them.'], ar: ['مستندات مطلوبة لطلبك', 'ما زالت بعض المستندات مطلوبة للطلب {ref}. يرجى تسجيل الدخول إلى كيورلي لرفعها.'] },
  RESUBMIT_DOCUMENT: { en: ['Please upload a document again', 'We could not accept a document of application {ref}. Please sign in to Kiorly and upload a clear, current copy.'], ar: ['يرجى رفع مستند مرة أخرى', 'لم نتمكن من قبول أحد مستندات الطلب {ref}. يرجى تسجيل الدخول إلى كيورلي ورفع نسخة واضحة وسارية.'] },
  CREDENTIAL_RENEWAL: { en: ['A licence is due for renewal', 'A licence or registration on application {ref} expires soon. Please upload the renewed copy in Kiorly.'], ar: ['ترخيص يقترب موعد تجديده', 'ينتهي قريباً ترخيص أو قيد مرتبط بالطلب {ref}. يرجى رفع النسخة المجددة على كيورلي.'] },
  AGREEMENT_REMINDER: { en: ['Your agreement is waiting', 'The agreement for application {ref} is waiting for your signature in Kiorly.'], ar: ['الاتفاقية بانتظارك', 'اتفاقية الطلب {ref} بانتظار توقيعك على كيورلي.'] },
  PAYMENT_SETUP_REMINDER: { en: ['Finish your payment setup', 'Payment setup for application {ref} is not finished yet. Please complete it in Kiorly.'], ar: ['أكمل إعداد المدفوعات', 'لم يكتمل إعداد المدفوعات للطلب {ref} بعد. يرجى إكماله على كيورلي.'] },
  APPEAL_RECEIVED: { en: ['We received your appeal', 'We received your appeal about application {ref}. A reviewer who did not take the first decision will look at it.'], ar: ['استلمنا تظلمك', 'استلمنا تظلمك بخصوص الطلب {ref}. سيراجعه موظف لم يشارك في القرار الأول.'] },
  APPEAL_DECIDED: { en: ['Your appeal was decided', 'Your appeal about application {ref} was decided. Sign in to Kiorly to see the outcome.'], ar: ['صدر قرار تظلمك', 'صدر قرار بشأن تظلمك على الطلب {ref}. سجّل الدخول إلى كيورلي لمعرفة النتيجة.'] },
  UNDER_REVIEW: { en: ['Your application is under review', 'Application {ref} is being reviewed by our team. We will contact you if anything else is needed.'], ar: ['طلبك قيد المراجعة', 'يراجع فريقنا الطلب {ref}. سنتواصل معك إذا احتجنا إلى أي شيء آخر.'] },
};
export function renderMessage(t: MessageTemplate, locale: 'en' | 'ar', ref: string) {
  const [subject, body] = MSG[t][locale];
  return { subject, body: body.replace('{ref}', ref) };
}

/** Priority from the queue and the application's risk tier: HIGH moves one step up, BLOCK is always P1. */
export function priorityFor(queue: Queue, riskTier: string): Priority {
  const base = PRIORITIES.indexOf(QUEUE_DEFS[queue].priority);
  if (riskTier === 'BLOCK') return 'P1';
  return PRIORITIES[Math.max(0, base - (riskTier === 'HIGH' ? 1 : 0))]!;
}
export const slaMinutesFor = (queue: Queue, priority: Priority) => Math.min(QUEUE_DEFS[queue].slaMinutes ?? Infinity, SLA_MINUTES[priority]);
export const slaDueAt = (queue: Queue, priority: Priority, from: Date) => new Date(from.getTime() + slaMinutesFor(queue, priority) * 60_000);

/**
 * Escalation level from SLA elapsed time: 0 on time, 1 at 75 % (warning), 2 at breach (supervisor), 3 at 150 % (super admin). The clock is paused
 * while the case waits for the provider (the pause has already moved slaDueAt).
 */
export function escalationLevel(c: { createdAt: Date; slaDueAt: Date; slaPausedAt?: Date | null }, now: Date): number {
  const at = c.slaPausedAt ?? now;
  const total = c.slaDueAt.getTime() - c.createdAt.getTime();
  if (total <= 0) return 2;
  const used = (at.getTime() - c.createdAt.getTime()) / total;
  return used >= 1.5 ? 3 : used >= 1 ? 2 : used >= 0.75 ? 1 : 0;
}

export interface AgentLoad { sub: string; skills: string[]; active: boolean; maxOpen: number; open: number }
/** Skill routing: the active agent with the skill and spare capacity who has the fewest open cases (ties by id, so the choice is deterministic). */
export function pickAgent(agents: AgentLoad[], skill: Skill, exclude: string[] = []): string | null {
  const ok = agents.filter((a) => a.active && a.skills.includes(skill) && a.open < a.maxOpen && !exclude.includes(a.sub));
  ok.sort((a, b) => a.open - b.open || a.sub.localeCompare(b.sub));
  return ok[0]?.sub ?? null;
}
