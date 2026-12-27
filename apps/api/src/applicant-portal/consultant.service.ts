import { Inject, Injectable, Optional } from '@nestjs/common';
import { aiOrchestration } from '@kiorly/engines';
import { AuthUser } from '@kiorly/platform/common/auth';
import { conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { Prisma } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { redactPhi } from '@kiorly/platform/safety/safety-public';
import { ApplicantPortalService, isVerifiedAccount } from './applicant-portal.service';
import { validateAnswers, type Plan } from './applicant-questions';
import { checklist, confidenceBand, consultantLocale, consultantRegistry, CONSULTANT_AGENT, looksLikeInjection, validateToolCall, type ChecklistItem, type ConsultantContext, type ConsultantModel, type ToolCall } from './consultant';

export const CONSULTANT_MODEL = Symbol('ONBOARDING_CONSULTANT_MODEL');
const AI_FLAG = 'kiorly.onboarding_ai_consultant';
/** Budgets: turns per applicant per day, tool calls per turn, model steps per turn, message length. */
export const CONSULTANT_BUDGET = { turnsPerDay: 20, toolCallsPerTurn: 4, stepsPerTurn: 3, messageChars: 500 } as const;

type Refusal = 'INJECTION' | 'BUDGET' | 'NOT_AUTHORIZED' | 'PROVIDER_ERROR' | 'PROVIDER_UNAVAILABLE';
/** Not a refusal: the AI path is available but the applicant has not (yet) agreed to use it in this request. */
const CONSENT_NOTE = { aiAvailable: true as const, consentRequired: true as const };

/**
 * OB-35 non-clinical onboarding consultant (launch-locked flag kiorly.onboarding_ai_consultant, OFF by default; OFF answers the deterministic checklist).
 * Order of checks for an AI turn: flag (and its gate; the parent portal flag never implies it) -> a bound model -> the applicant's explicit AI consent for this request -> daily budget -> injection screen -> PHI redaction and E42 agent authorisation
 * (PHI never reaches a model) -> bounded tool loop over the validated catalogue -> confidence gate (an uncertain proposal is never offered; a person is pointed to instead) -> turn row and a text-free audit row. Any refusal falls back to the checklist, recorded with why.
 * The consultant only ever sees the applicant's own draft (access() scopes it) and answers with i18n keys in ar/en/fr/es.
 * Proposals change nothing until the applicant confirms them; applying goes through the portal's autosave (same validation, compare-and-set).
 */
@Injectable()
export class ConsultantService {
  constructor(
    private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly portal: ApplicantPortalService,
    @Optional() @Inject(CONSULTANT_MODEL) private readonly model?: ConsultantModel,
  ) {}

  private planOf(v: Awaited<ReturnType<ApplicantPortalService['view']>>): Plan { return { questions: v.plan.questions, documents: [], credentials: [], policyVersion: v.plan.policyVersion }; }
  private contextOf(v: Awaited<ReturnType<ApplicantPortalService['view']>>, u: AuthUser): ConsultantContext {
    const plan = this.planOf(v);
    return {
      verified: isVerifiedAccount(u), setupComplete: v.progress.steps.find((s) => s.key === 'SETUP')?.done ?? false, status: v.application?.status ?? null,
      questions: plan.questions.map((q) => ({ key: q.key, section: q.section, required: q.required })), answers: v.answers,
      answerErrors: validateAnswers(plan, v.answers, { partial: true }), documents: v.documents.map((d) => ({ key: d.key, required: d.required, state: d.state })),
    };
  }
  private openProposals(draftId: string) {
    return this.prisma.onboardingConsultantProposal.findMany({ where: { draftId, status: 'PROPOSED' }, orderBy: { createdAt: 'asc' } }).then((r) => r.map((p) => ({ proposalId: p.id, kind: p.kind, ...(p.payload as object) })));
  }
  private turn(draftId: string, sub: string, d: { source: 'CHECKLIST' | 'AI'; model: string; inputChars?: number; outputChars?: number; toolCalls?: unknown[]; refused?: Refusal }) {
    return this.prisma.onboardingConsultantTurn.create({ data: { id: newId('pct'), draftId, sub, source: d.source, model: d.model, inputChars: d.inputChars ?? 0, outputChars: d.outputChars ?? 0, toolCalls: (d.toolCalls ?? []) as Prisma.InputJsonValue, ...(d.refused ? { refused: d.refused } : {}) } });
  }

  /** One consultant turn for the applicant (or a Kiorly assistant reading along: checklist only). */
  async ask(u: AuthUser, draftId: string, message?: string, assistId?: string, aiConsent = false) {
    const a = await this.portal.access(u, draftId, assistId);
    const view = await this.portal.view(a, u);
    const items = checklist(this.contextOf(view, u));
    const market = (view.setup.market ?? 'EG') as string;
    const locale = consultantLocale(u.locale);
    const fallback = async (refused?: Refusal, extra: Record<string, unknown> = {}) => {
      await this.turn(draftId, a.actor, { source: 'CHECKLIST', model: 'checklist', inputChars: message?.length ?? 0, refused });
      return { source: 'CHECKLIST' as const, locale, checklist: items, proposals: await this.openProposals(draftId), ...(refused ? { refused } : {}), ...extra };
    };
    if (a.role !== 'OWNER' || !(await this.flags.isEnabled(AI_FLAG, { market }).catch(() => false))) return fallback();
    if (!this.model) return fallback('PROVIDER_UNAVAILABLE');
    if (aiConsent !== true) return fallback(undefined, CONSENT_NOTE); // explicit, per-request consent to AI assistance; none = the deterministic checklist, never a silent AI turn
    const since = new Date(Date.now() - 86_400_000);
    if ((await this.prisma.onboardingConsultantTurn.count({ where: { sub: a.actor, source: 'AI', createdAt: { gte: since } } })) >= CONSULTANT_BUDGET.turnsPerDay) return fallback('BUDGET');
    const text = (message ?? '').trim().slice(0, CONSULTANT_BUDGET.messageChars);
    if (text && looksLikeInjection(text)) return fallback('INJECTION');
    const red = redactPhi(text);
    const verdict = aiOrchestration.authorize(consultantRegistry([this.model.name]), { agentId: CONSULTANT_AGENT, tenantId: 'kiorly', model: this.model.name, input: red.text, containsPhi: red.count > 0 });
    if (!verdict.ok) return fallback('NOT_AUTHORIZED');

    const plan = this.planOf(view);
    const log: { tool: string; ok: boolean; code?: string }[] = [];
    const results: { name: string; ok: boolean; result?: unknown; code?: string }[] = [];
    let reply: { key: string; params?: Record<string, string | number> } | undefined;
    let uncertain = false;
    const turnId = newId('pct');
    try {
      for (let step = 0; step < CONSULTANT_BUDGET.stepsPerTurn && !reply; step++) {
        const s = await this.model.step({ message: red.text || null, checklist: items, toolResults: results, locale });
        // confidence gate: a step that proposes an answer must report confidence >= MIN_CONFIDENCE, otherwise the proposal is dropped (never stored) and a person is suggested
        const wantsProposal = (s.toolCalls ?? []).some((c) => c.name === 'propose_answer');
        const calls = wantsProposal && confidenceBand(s.confidence) === 'LOW' ? (uncertain = true, (s.toolCalls ?? []).filter((c) => c.name !== 'propose_answer')) : (s.toolCalls ?? []);
        for (const call of calls.slice(0, CONSULTANT_BUDGET.toolCallsPerTurn)) {
          const r = await this.runTool(call, { draftId, turnId, plan, items, view });
          results.push({ name: call.name, ...r }); log.push({ tool: call.name, ok: r.ok, ...(r.code ? { code: r.code } : {}) });
        }
        if (s.reply) reply = s.reply;
        if (uncertain) { reply = { key: 'consultant.reply.unsure' }; break; }
        if (!s.toolCalls?.length && !s.reply) break;
      }
    } catch {
      return fallback('PROVIDER_ERROR');
    }
    await this.prisma.onboardingConsultantTurn.create({ data: { id: turnId, draftId, sub: a.actor, source: 'AI', model: this.model.name, inputChars: text.length, outputChars: JSON.stringify(reply ?? {}).length, toolCalls: log as Prisma.InputJsonValue } });
    // text-free audit row: who, which draft, which language, that consent was given and the confidence band; never the message, the reply or any value
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'applicant.consultant_ai_turn', resource: 'ProviderApplicantDraft', resourceId: draftId, metadata: { turnId, locale, consent: true, confidence: uncertain ? 'LOW' : 'HIGH', tools: log.length } } });
    return { source: 'AI' as const, model: this.model.name, locale, reply: reply ?? { key: 'consultant.reply.allDone' }, checklist: items, proposals: await this.openProposals(draftId), decisionsStayWithPeople: true, ...(uncertain ? { humanReviewSuggested: true } : {}) };
  }

  /** Executes one tool call from the catalogue. Anything outside it, or with invalid arguments, is refused (and logged). */
  private async runTool(call: ToolCall, c: { draftId: string; turnId: string; plan: Plan; items: ChecklistItem[]; view: Awaited<ReturnType<ApplicantPortalService['view']>> }): Promise<{ ok: boolean; result?: unknown; code?: string }> {
    const v = validateToolCall(call);
    if (!v.ok) return { ok: false, code: v.code };
    if (v.name === 'get_checklist') return { ok: true, result: c.items };
    const key = String(call.args.key);
    if (v.name === 'explain_item') {
      const q = c.plan.questions.find((x) => x.key === key); const d = c.view.documents.find((x) => x.key === key);
      if (!q && !d) return { ok: false, code: 'UNKNOWN_KEY' };
      return { ok: true, result: q ? { kind: 'QUESTION', key, required: q.required, forDocuments: q.forDocuments } : { kind: 'DOCUMENT', key, required: d!.required, state: d!.state } };
    }
    // propose_answer: only a question of this plan, only a value the portal would accept; stored as a proposal, never applied here
    if (!c.view.editable) return { ok: false, code: 'NOT_EDITABLE' };
    const q = c.plan.questions.find((x) => x.key === key);
    if (!q) return { ok: false, code: 'UNKNOWN_KEY' };
    const value = String(call.args.value);
    const errs = validateAnswers({ ...c.plan, questions: [q] }, { [key]: value });
    if (errs.length) return { ok: false, code: errs[0].code };
    const p = await this.prisma.onboardingConsultantProposal.create({ data: { id: newId('pcp'), draftId: c.draftId, turnId: c.turnId, kind: 'ANSWER', payload: { key, value } } });
    return { ok: true, result: { proposalId: p.id } };
  }

  /** The applicant confirms a proposal: applied through autosave (validation, compare-and-set), audited. */
  async apply(u: AuthUser, draftId: string, proposalId: string) {
    const a = await this.portal.access(u, draftId);
    if (a.role !== 'OWNER') throw forbidden('ASSISTANT_NOT_ALLOWED', 'Only the applicant can confirm a suggestion');
    const p = await this.prisma.onboardingConsultantProposal.findUnique({ where: { id: proposalId } });
    if (!p || p.draftId !== draftId) throw notFound('PROPOSAL_NOT_FOUND', 'Suggestion not found');
    if (p.status !== 'PROPOSED') throw conflict('PROPOSAL_DECIDED', 'This suggestion was already handled');
    const { key, value } = p.payload as { key: string; value: string };
    const view = await this.portal.save(u, draftId, { version: a.draft.version, answers: { [key]: value } });
    await this.prisma.onboardingConsultantProposal.update({ where: { id: proposalId }, data: { status: 'APPLIED', decidedAt: new Date() } });
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'applicant.consultant_proposal_applied', resource: 'ProviderApplicantDraft', resourceId: draftId, metadata: { proposalId, key } } });
    return view;
  }
  async discard(u: AuthUser, draftId: string, proposalId: string) {
    const a = await this.portal.access(u, draftId);
    if (a.role !== 'OWNER') throw forbidden('ASSISTANT_NOT_ALLOWED', 'Only the applicant can decide on a suggestion');
    const r = await this.prisma.onboardingConsultantProposal.updateMany({ where: { id: proposalId, draftId, status: 'PROPOSED' }, data: { status: 'DISCARDED', decidedAt: new Date() } });
    if (!r.count) throw notFound('PROPOSAL_NOT_FOUND', 'Suggestion not found');
    return { discarded: true };
  }
}
