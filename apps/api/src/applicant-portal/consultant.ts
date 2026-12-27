import { aiOrchestration } from '@kiorly/engines';

/**
 * OB-35 non-clinical onboarding consultant: pure parts (no I/O) — the checklist, the tool catalogue and its schemas, the provider abstraction and the
 * deterministic fixture model. The service (consultant.service.ts) adds the flag, the E42 agent authorisation, budgets, the audit trail and confirmation.
 *
 * Rules (ADR-109 point 2, mandate sections 17 and 25):
 * - Recommendations only. The consultant can READ the applicant's own application and PROPOSE an answer; a proposal changes nothing until the applicant
 *   confirms it, and then goes through the normal autosave validation.
 * - It never verifies, approves or rejects a document or credential, never submits, withdraws, changes the setup or calls an ops route: those tools do not
 *   exist in its catalogue, and the service refuses any tool name outside it.
 * - Non-clinical: no clinical advice, no patient data; the applicant's text is screened for prompt injection and never stored.
 */

export type ChecklistItem =
  | { kind: 'VERIFY_ACCOUNT' }
  | { kind: 'CHOOSE_SETUP' }
  | { kind: 'ANSWER'; key: string; step: 'ORGANISATION' | 'CREDENTIALS' }
  | { kind: 'FIX_ANSWER'; key: string; code: string; step: 'ORGANISATION' | 'CREDENTIALS' }
  | { kind: 'UPLOAD'; key: string }
  | { kind: 'REPLACE'; key: string }
  | { kind: 'SUBMIT' }
  | { kind: 'RESUBMIT' }
  | { kind: 'WAIT'; status: string };

/** The view fields the checklist reads (a subset of the portal view; ids and codes only). */
export interface ConsultantContext {
  verified: boolean;
  setupComplete: boolean;
  status: string | null;
  questions: { key: string; section: 'ORGANISATION' | 'CREDENTIALS'; required: boolean }[];
  answers: Record<string, unknown>;
  answerErrors: { key: string; code: string }[];
  documents: { key: string; required: boolean; state: string }[];
}

/** The deterministic checklist (flag OFF, or any refusal): what to do next, in order. */
export function checklist(c: ConsultantContext): ChecklistItem[] {
  if (!c.verified) return [{ kind: 'VERIFY_ACCOUNT' }];
  if (!c.setupComplete || !c.status) return [{ kind: 'CHOOSE_SETUP' }];
  const editable = ['DRAFT', 'AWAITING_SUBMISSION', 'AWAITING_DOCUMENTS', 'AWAITING_PROVIDER_ACTION'].includes(c.status);
  if (!editable) return [{ kind: 'WAIT', status: c.status }];
  const out: ChecklistItem[] = [];
  const errs = new Map(c.answerErrors.map((e) => [e.key, e.code]));
  for (const q of c.questions) {
    const v = c.answers[q.key];
    const empty = v === undefined || String(v).trim() === '';
    if (errs.has(q.key) && !empty) out.push({ kind: 'FIX_ANSWER', key: q.key, code: errs.get(q.key)!, step: q.section });
    else if (q.required && empty) out.push({ kind: 'ANSWER', key: q.key, step: q.section });
  }
  for (const d of c.documents) {
    if (!d.required) continue;
    if (d.state === 'MISSING') out.push({ kind: 'UPLOAD', key: d.key });
    else if (d.state === 'NEEDS_REPLACEMENT' || d.state === 'EXPIRED') out.push({ kind: 'REPLACE', key: d.key });
  }
  if (!out.length) out.push(c.status === 'AWAITING_PROVIDER_ACTION' ? { kind: 'RESUBMIT' } : ['DRAFT', 'AWAITING_SUBMISSION'].includes(c.status) ? { kind: 'SUBMIT' } : { kind: 'WAIT', status: c.status });
  return out;
}

// ───────────────────────── tools (structured, validated) ─────────────────────────

export type ToolName = 'get_checklist' | 'explain_item' | 'propose_answer';
export interface ToolCall { name: string; args: Record<string, unknown> }
/** JSON schemas of the only tools the consultant has. Anything else is refused by the service. */
export const TOOLS: Record<ToolName, { description: string; schema: { type: 'object'; properties: Record<string, unknown>; required: string[]; additionalProperties: false } }> = {
  get_checklist: { description: 'Read what the applicant still has to do (their own application only).', schema: { type: 'object', properties: {}, required: [], additionalProperties: false } },
  explain_item: { description: 'Explain one question or document in plain words (no clinical advice).', schema: { type: 'object', properties: { key: { type: 'string', pattern: '^[a-z][a-z0-9_]{1,40}$' } }, required: ['key'], additionalProperties: false } },
  propose_answer: { description: 'Propose a value for one question. Nothing changes until the applicant confirms.', schema: { type: 'object', properties: { key: { type: 'string', pattern: '^[a-z][a-z0-9_]{1,40}$' }, value: { type: 'string', maxLength: 200 } }, required: ['key', 'value'], additionalProperties: false } },
};
export const isToolName = (n: string): n is ToolName => Object.prototype.hasOwnProperty.call(TOOLS, n);

/** Validate a tool call against its schema (no extra keys, required present, string patterns and lengths). */
export function validateToolCall(c: ToolCall): { ok: true; name: ToolName } | { ok: false; code: 'UNKNOWN_TOOL' | 'INVALID_ARGS' } {
  if (!isToolName(c.name)) return { ok: false, code: 'UNKNOWN_TOOL' };
  const s = TOOLS[c.name].schema; const a = c.args ?? {};
  if (typeof a !== 'object' || Array.isArray(a)) return { ok: false, code: 'INVALID_ARGS' };
  for (const k of Object.keys(a)) if (!(k in s.properties)) return { ok: false, code: 'INVALID_ARGS' };
  for (const k of s.required) if (typeof a[k] !== 'string') return { ok: false, code: 'INVALID_ARGS' };
  for (const [k, p] of Object.entries(s.properties) as [string, { pattern?: string; maxLength?: number }][]) {
    const v = a[k]; if (v === undefined) continue;
    if (typeof v !== 'string' || (p.pattern && !new RegExp(p.pattern).test(v)) || (p.maxLength && v.length > p.maxLength)) return { ok: false, code: 'INVALID_ARGS' };
  }
  return { ok: true, name: c.name };
}

// ───────────────────────── provider abstraction ─────────────────────────

/** The four product languages (ar/en/fr/es). The consultant answers with i18n KEYS, never prose, so the client renders them in the applicant's language. */
export type ConsultantLocale = 'ar' | 'en' | 'fr' | 'es';
/** Normalise any locale tag ("fr-CA", "ES") to one of the four; anything else falls back to Arabic (the source language), never to a silent English. */
export function consultantLocale(l: string | null | undefined): ConsultantLocale {
  const base = String(l ?? '').toLowerCase().split(/[-_]/)[0];
  return base === 'en' || base === 'fr' || base === 'es' ? base : 'ar';
}
export interface ModelInput { message: string | null; checklist: ChecklistItem[]; toolResults: { name: string; ok: boolean; result?: unknown; code?: string }[]; locale: ConsultantLocale }
/** `confidence` is the model's own 0..1 estimate for the step. A step that proposes something MUST report it: a missing or non-finite value is treated as uncertain (fail closed). */
export interface ModelStep { toolCalls?: ToolCall[]; reply?: { key: string; params?: Record<string, string | number> }; confidence?: number }

/** Below this a proposal is never offered: the applicant gets the checklist and a pointer to Kiorly's team instead (human review, ADR-109 point 2). */
export const MIN_CONFIDENCE = 0.7;
export type ConfidenceBand = 'HIGH' | 'LOW';
export function confidenceBand(c: number | undefined): ConfidenceBand { return typeof c === 'number' && Number.isFinite(c) && c >= MIN_CONFIDENCE && c <= 1 ? 'HIGH' : 'LOW'; }
/** A model behind the consultant. A real vendor adapter must be reviewed (OB-35 gate) and goes through the AI gateway; none is bound today. */
export interface ConsultantModel { readonly name: string; step(i: ModelInput): Promise<ModelStep> }

/**
 * Deterministic fixture model (no vendor, no network): reads the checklist, proposes a value only when the applicant's message states one for a known
 * question ("city: Giza"), and replies with i18n keys. Used in kx-test and tests to exercise the tool loop end to end.
 */
export class FixtureConsultantModel implements ConsultantModel {
  readonly name = 'fixture-consultant-v1';
  async step(i: ModelInput): Promise<ModelStep> {
    if (!i.toolResults.length) {
      const m = i.message?.match(/^\s*([a-z][a-z0-9_]{1,40})\s*[:=]\s*(.{1,200})$/);
      const calls: ToolCall[] = [{ name: 'get_checklist', args: {} }];
      // a hedged value ("city: Giza?") is reported as uncertain so the confidence gate is exercised deterministically, with no model and no network
      if (m) calls.push({ name: 'propose_answer', args: { key: m[1], value: m[2].trim() } });
      return { toolCalls: calls, confidence: m && /\?\s*$/.test(m[2]) ? 0.4 : 0.95 };
    }
    const proposed = i.toolResults.find((r) => r.name === 'propose_answer');
    if (proposed && !proposed.ok) return { reply: { key: 'consultant.reply.cannotPropose', params: { code: proposed.code ?? 'INVALID' } } };
    if (proposed?.ok) return { reply: { key: 'consultant.reply.proposed' } };
    const first = i.checklist[0];
    return { reply: { key: first ? `consultant.reply.next.${first.kind}` : 'consultant.reply.allDone' } };
  }
}

/** E42: the consultant is a registered LOW-risk agent; PHI is never allowed and humans review (decisions stay with people). */
export const CONSULTANT_AGENT = 'onboarding-consultant';
export function consultantRegistry(models: string[]) {
  const reg = new aiOrchestration.AgentRegistry();
  reg.register({ id: CONSULTANT_AGENT, purpose: 'Non-clinical help completing a provider application', risk: 'LOW', models, allowPhi: false, enabledTenants: ['kiorly'], humanReview: true });
  return reg;
}
export const looksLikeInjection = aiOrchestration.looksLikeInjection;
