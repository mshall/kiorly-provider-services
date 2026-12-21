/**
 * Guided WhatsApp / email onboarding copy for partner intake (ADR-101 via MessagingHub).
 * MOCK by default — never invents Meta template IDs as approved; uses internal template keys.
 */
import { providerOnboarding } from '@kiorly/engines';
import type { ProviderPolicyAdvice } from './provider-policy-advice';

export type GuidedLocale = 'en' | 'ar';

const GUIDE: Record<string, { en: string; ar: string }> = {
  SUBMITTED: {
    en: 'We received your Kiorly connection request. Next: upload licence documents, confirm payout label, and wait for ops review. Fixtures never auto-approve credentials.',
    ar: 'استلمنا طلب الربط بكيورلي. التالي: ارفع مستندات الترخيص، أكّد تسمية الدفع، وانتظر مراجعة الفريق. الاختبارات لا تعتمد التراخيص تلقائيا.',
  },
  DOC_HINT: {
    en: 'Required documents for your vertical: {{docs}}. Required registries: {{creds}}.',
    ar: 'المستندات المطلوبة لقطاعك: {{docs}}. السجلات المطلوبة: {{creds}}.',
  },
  CHANGES_REQUESTED: {
    en: 'Kiorly needs a change before go-live. Open Connect in your product settings for the reason, then re-submit.',
    ar: 'يحتاج كيورلي إلى تعديل قبل الإطلاق. افتح الربط في إعدادات منتجك لمعرفة السبب ثم أعد الإرسال.',
  },
  LIVE: {
    en: 'You are live on Kiorly. Patients can find and book with you.',
    ar: 'أنت الآن على كيورلي. يمكن للمرضى العثور عليك والحجز عندك.',
  },
};

export function guidedBodies(event: 'SUBMITTED' | 'CHANGES_REQUESTED' | 'LIVE' | 'REJECTED' | 'PAUSED', locale: GuidedLocale, policy?: ProviderPolicyAdvice | null) {
  const base = GUIDE[event]?.[locale] ?? GUIDE.SUBMITTED[locale];
  if (event !== 'SUBMITTED' || !policy) return { body: base, templateId: `partner.onboarding.guide.${event.toLowerCase()}` };
  const docs = policy.documents.filter((d) => d.required).map((d) => d.key).join(', ') || '—';
  const creds = policy.credentials.filter((c) => c.required).map((c) => (c.registry ? `${c.key}/${c.registry}` : c.key)).join(', ') || '—';
  const hint = GUIDE.DOC_HINT[locale].replace('{{docs}}', docs).replace('{{creds}}', creds);
  return { body: `${base}\n\n${hint}`, templateId: 'partner.onboarding.guide.submitted' };
}

/** Mode D: enterprise / multi-vertical application seed via E09 engine (always FIXTURE). */
export function enterpriseApplicationDraft(input: {
  applicationId: string;
  verticals: providerOnboarding.VerticalKind[];
  organizationType: 'MULTI_VERTICAL' | 'ENTERPRISE_GROUP' | 'HOSPITAL' | 'FRANCHISE' | 'MULTI_BRANCH';
  operatingMode?: providerOnboarding.OperatingMode;
}) {
  const draft = providerOnboarding.enterpriseApplicationDraft(input);
  return { ...draft, mode: 'D' as const };
}
