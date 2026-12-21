import { providerOnboarding } from '@kiorly/engines';

/**
 * OB-14 applicant portal: the questions an applicant answers, derived from the resolved policy pack (pure, no I/O).
 *
 * - Ask only what the pack requires: a question exists only when a required document of this applicant's pack (market, verticals, organisation type,
 *   operating mode) needs it.
 * - Never the same thing twice: questions are keyed, a key appears once whatever how many documents or verticals need it, and nothing Passport already
 *   knows (name, e-mail, phone) is asked.
 * - Data minimisation: no national ID number and no bank account number is ever asked; those documents are evidence only (ADR-011 for tax: evidence only).
 */

export type Vertical = providerOnboarding.VerticalKind;
export type OrgType = providerOnboarding.OrganizationType;
export type OperatingMode = providerOnboarding.OperatingMode;
/** The mandate's operating modes: A Kiorly software only, B Kiorly marketplace only, C both, D enterprise or multi-vertical group (both, group structure). */
export type ModeLetter = 'A' | 'B' | 'C' | 'D';
export const MODE_LETTERS: readonly ModeLetter[] = ['A', 'B', 'C', 'D'];
export const ENTERPRISE_ORG_TYPES: readonly OrgType[] = ['MULTI_VERTICAL', 'ENTERPRISE_GROUP', 'HOSPITAL', 'FRANCHISE', 'MULTI_BRANCH'];
export const operatingModeOf = (m: ModeLetter): OperatingMode => (m === 'A' ? 'KIORLY_STANDALONE' : m === 'B' ? ('KIORLY_MARKETPLACE' as OperatingMode) : 'COMBINED');

export interface Setup { market?: string; providerType?: 'PROFESSIONAL' | 'ORGANISATION'; organizationType?: OrgType; verticals?: Vertical[]; mode?: ModeLetter }
export type FieldType = 'text' | 'number' | 'date' | 'select';
export interface Question {
  key: string;
  section: 'ORGANISATION' | 'CREDENTIALS';
  type: FieldType;
  required: boolean;
  /** i18n key of the label on the web (fb-style namespace "ob.q.<key>"); never shown raw */
  label: string;
  pattern?: string;
  maxLength?: number;
  min?: number;
  max?: number;
  options?: string[];
  /** date must be today or later (a licence that has already expired is refused with a clear error) */
  future?: boolean;
  /** the document task(s) this question describes (for the review screen) */
  forDocuments: string[];
}
export interface Answers { [key: string]: string | number | undefined }
export interface ValidationError { key: string; code: 'REQUIRED' | 'PATTERN' | 'TOO_LONG' | 'NOT_A_NUMBER' | 'OUT_OF_RANGE' | 'NOT_A_DATE' | 'IN_THE_PAST' | 'NOT_AN_OPTION' | 'NOT_ASKED' }

export const EG_GOVERNORATES = ['CAIRO', 'GIZA', 'ALEXANDRIA', 'QALYUBIA', 'SHARQIA', 'DAQAHLIA', 'GHARBIA', 'MONUFIA', 'BEHEIRA', 'KAFR_EL_SHEIKH', 'DAMIETTA', 'PORT_SAID', 'ISMAILIA', 'SUEZ', 'FAYOUM', 'BENI_SUEF', 'MINYA', 'ASYUT', 'SOHAG', 'QENA', 'LUXOR', 'ASWAN', 'RED_SEA', 'NEW_VALLEY', 'MATROUH', 'NORTH_SINAI', 'SOUTH_SINAI'] as const;

const NAME = { pattern: '^[\\p{L}\\p{M}0-9 .,&()\'\\-]{2,120}$', maxLength: 120 };
const REF = { pattern: '^[A-Za-z0-9\\u0660-\\u0669/\\- ]{2,40}$', maxLength: 40 };

/** Questions per document kind: identifiers and expiry dates only. */
const BY_KIND: Record<string, Omit<Question, 'forDocuments' | 'required' | 'section'>[]> = {
  COMMERCIAL_REGISTRATION: [{ key: 'cr_number', type: 'text', label: 'cr_number', ...REF }, { key: 'cr_office', type: 'text', label: 'cr_office', ...NAME }],
  TAX_REGISTRATION: [{ key: 'tax_card_number', type: 'text', label: 'tax_card_number', pattern: '^[0-9\\u0660-\\u0669\\- ]{9,15}$', maxLength: 15 }],
  FACILITY_LICENCE: [{ key: 'facility_licence_number', type: 'text', label: 'facility_licence_number', ...REF }, { key: 'facility_licence_expiry', type: 'date', label: 'facility_licence_expiry', future: true }],
  PROFESSIONAL_LICENCE: [{ key: 'professional_licence_number', type: 'text', label: 'professional_licence_number', ...REF }, { key: 'professional_licence_expiry', type: 'date', label: 'professional_licence_expiry', future: true }],
  SYNDICATE_REGISTRATION: [{ key: 'syndicate_number', type: 'text', label: 'syndicate_number', ...REF }],
  PHARMACY_LICENCE: [{ key: 'pharmacy_licence_number', type: 'text', label: 'pharmacy_licence_number', ...REF }, { key: 'pharmacy_licence_expiry', type: 'date', label: 'pharmacy_licence_expiry', future: true }],
  LAB_LICENCE: [{ key: 'lab_licence_number', type: 'text', label: 'lab_licence_number', ...REF }, { key: 'lab_licence_expiry', type: 'date', label: 'lab_licence_expiry', future: true }],
  RADIATION_SAFETY: [{ key: 'radiation_licence_number', type: 'text', label: 'radiation_licence_number', ...REF }, { key: 'radiation_licence_expiry', type: 'date', label: 'radiation_licence_expiry', future: true }],
  // NATIONAL_ID and BANK_OWNERSHIP: the document only (no ID or account number is ever typed in)
};

/** The setup is complete and supported by the market's pack. Returns the missing or unsupported parts. */
export function setupProblems(s: Setup): string[] {
  const out: string[] = [];
  if (!s.market) out.push('market');
  if (!s.providerType) out.push('providerType');
  if (!s.organizationType) out.push('organizationType');
  if (!s.verticals?.length) out.push('verticals');
  if (!s.mode) out.push('mode');
  if (out.length) return out;
  if (s.providerType === 'PROFESSIONAL' && s.organizationType !== 'INDEPENDENT_PROFESSIONAL') out.push('organizationType');
  if (s.providerType === 'ORGANISATION' && s.organizationType === 'INDEPENDENT_PROFESSIONAL') out.push('organizationType');
  if (s.mode === 'D' && !ENTERPRISE_ORG_TYPES.includes(s.organizationType!)) out.push('mode');
  if ((s.verticals?.length ?? 0) > 1 && s.organizationType === 'INDEPENDENT_PROFESSIONAL') out.push('verticals');
  return out;
}

/** Resolve the policy for a complete setup (throws PolicyPackError for an unknown market or an unsupported combination: fail closed). */
export const policyFor = (s: Required<Pick<Setup, 'market' | 'organizationType' | 'verticals' | 'mode'>>) =>
  providerOnboarding.resolvePolicy({ country: s.market, verticals: s.verticals, organizationType: s.organizationType, operatingMode: operatingModeOf(s.mode) });

/** Organisation questions (always asked, never more than once). */
function organisationQuestions(s: Setup): Question[] {
  const prof = s.organizationType === 'INDEPENDENT_PROFESSIONAL';
  const q: Question[] = [
    { key: prof ? 'practice_name_ar' : 'legal_name_ar', section: 'ORGANISATION', type: 'text', required: true, label: prof ? 'practice_name_ar' : 'legal_name_ar', ...NAME, forDocuments: [] },
    { key: prof ? 'practice_name_en' : 'legal_name_en', section: 'ORGANISATION', type: 'text', required: !prof, label: prof ? 'practice_name_en' : 'legal_name_en', ...NAME, forDocuments: [] },
    { key: 'governorate', section: 'ORGANISATION', type: 'select', required: true, label: 'governorate', options: [...EG_GOVERNORATES], forDocuments: [] },
    { key: 'city', section: 'ORGANISATION', type: 'text', required: true, label: 'city', ...NAME, forDocuments: [] },
  ];
  if (!prof) q.push({ key: 'applicant_role', section: 'ORGANISATION', type: 'select', required: true, label: 'applicant_role', options: ['OWNER', 'MANAGER', 'ADMINISTRATOR'], forDocuments: [] });
  if (s.organizationType && ['MULTI_BRANCH', 'ENTERPRISE_GROUP', 'HOSPITAL', 'FRANCHISE', 'MULTI_VERTICAL'].includes(s.organizationType)) q.push({ key: 'branch_count', section: 'ORGANISATION', type: 'number', required: true, label: 'branch_count', min: 1, max: 500, forDocuments: [] });
  return q;
}

export interface Plan { questions: Question[]; documents: { key: string; kind: string; required: boolean; evidenceOnly: boolean }[]; credentials: { key: string; registry?: string; evidence: string[] }[]; policyVersion: string }

/** Everything this applicant is asked, from the pack: each question once, each document once. */
export function planFor(s: Setup): Plan {
  if (setupProblems(s).length) return { questions: [], documents: [], credentials: [], policyVersion: '' };
  const pack = policyFor(s as Required<Pick<Setup, 'market' | 'organizationType' | 'verticals' | 'mode'>>);
  const req = providerOnboarding.requirementsFor(pack, { verticals: s.verticals!, organizationType: s.organizationType!, operatingMode: operatingModeOf(s.mode!) });
  const byKey = new Map<string, Question>();
  for (const q of organisationQuestions(s)) byKey.set(q.key, q);
  for (const d of req.documents) {
    for (const q of BY_KIND[d.kind] ?? []) {
      const prev = byKey.get(q.key);
      if (prev) { prev.forDocuments = [...new Set([...prev.forDocuments, d.key])]; prev.required ||= d.required; continue; }
      byKey.set(q.key, { ...q, section: 'CREDENTIALS', required: d.required, forDocuments: [d.key] });
    }
  }
  return {
    questions: [...byKey.values()],
    documents: req.documents.map((d) => ({ key: d.key, kind: d.kind, required: d.required, evidenceOnly: d.evidence === 'DOCUMENT_ONLY' })),
    credentials: req.credentials.map((c) => ({ key: c.key, registry: c.registry, evidence: c.evidence ?? [] })),
    policyVersion: pack.version,
  };
}

const toAsciiDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

/** Validate answers against the plan. Unknown keys are refused (NOT_ASKED); `partial` skips REQUIRED (autosave keeps half-filled forms). */
export function validateAnswers(plan: Plan, a: Answers, opts: { partial?: boolean; today?: string } = {}): ValidationError[] {
  const errs: ValidationError[] = [];
  const known = new Map(plan.questions.map((q) => [q.key, q]));
  for (const k of Object.keys(a)) if (!known.has(k)) errs.push({ key: k, code: 'NOT_ASKED' });
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  for (const q of plan.questions) {
    const raw = a[q.key];
    const v = typeof raw === 'string' ? raw.trim() : raw;
    if (v === undefined || v === '') { if (q.required && !opts.partial) errs.push({ key: q.key, code: 'REQUIRED' }); continue; }
    if (q.type === 'number') {
      const n = typeof v === 'number' ? v : Number(toAsciiDigits(String(v)));
      if (!Number.isInteger(n)) errs.push({ key: q.key, code: 'NOT_A_NUMBER' });
      else if ((q.min !== undefined && n < q.min) || (q.max !== undefined && n > q.max)) errs.push({ key: q.key, code: 'OUT_OF_RANGE' });
      continue;
    }
    const s = String(v);
    if (q.maxLength && s.length > q.maxLength) { errs.push({ key: q.key, code: 'TOO_LONG' }); continue; }
    if (q.type === 'select') { if (!q.options?.includes(s)) errs.push({ key: q.key, code: 'NOT_AN_OPTION' }); continue; }
    if (q.type === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) errs.push({ key: q.key, code: 'NOT_A_DATE' });
      else if (q.future && s < today) errs.push({ key: q.key, code: 'IN_THE_PAST' });
      continue;
    }
    if (q.pattern && !new RegExp(q.pattern, 'u').test(s)) errs.push({ key: q.key, code: 'PATTERN' });
  }
  return errs;
}

export type StepKey = 'ACCOUNT' | 'SETUP' | 'ORGANISATION' | 'CREDENTIALS' | 'DOCUMENTS' | 'REVIEW';
export const STEPS: readonly StepKey[] = ['ACCOUNT', 'SETUP', 'ORGANISATION', 'CREDENTIALS', 'DOCUMENTS', 'REVIEW'];

/** Progress for the bar: each step done or not, the remaining steps, and a percentage of required items done. */
export function progressOf(i: { verified: boolean; setup: Setup; answers: Answers; plan: Plan; documentsWithEvidence: string[]; submitted: boolean }) {
  const req = i.plan.questions.filter((q) => q.required);
  const answered = (q: Question) => i.answers[q.key] !== undefined && String(i.answers[q.key]).trim() !== '' && !validateAnswers({ ...i.plan, questions: [q] }, { [q.key]: i.answers[q.key] }).length;
  const docs = i.plan.documents.filter((d) => d.required);
  const done: Record<StepKey, boolean> = {
    ACCOUNT: i.verified,
    SETUP: !setupProblems(i.setup).length,
    ORGANISATION: !!i.plan.questions.length && req.filter((q) => q.section === 'ORGANISATION').every(answered),
    CREDENTIALS: !!i.plan.questions.length && req.filter((q) => q.section === 'CREDENTIALS').every(answered),
    DOCUMENTS: !!i.plan.documents.length && docs.every((d) => i.documentsWithEvidence.includes(d.key)),
    REVIEW: i.submitted,
  };
  const items = 2 + req.length + docs.length + 1;
  const have = (done.ACCOUNT ? 1 : 0) + (done.SETUP ? 1 : 0) + req.filter(answered).length + docs.filter((d) => i.documentsWithEvidence.includes(d.key)).length + (i.submitted ? 1 : 0);
  return { steps: STEPS.map((k) => ({ key: k, done: done[k] })), remaining: STEPS.filter((k) => !done[k]), percent: Math.round((have / items) * 100), next: STEPS.find((k) => !done[k]) ?? null };
}
