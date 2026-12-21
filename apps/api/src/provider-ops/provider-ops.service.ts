import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { makerChecker, providerOnboarding, providerOnboardingWorkflow } from '@kiorly/engines';
import { cfg } from '@kiorly/platform/common/config';
import { ApiError, badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { Prisma, type ProviderOpsCase } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderApplicationsService, applicantRejectionReasonFor } from '../provider-applications/provider-applications-public';
import { dedupeKeyOf, detect, nextStatus, type Detection } from './detector';
import { ProviderOpsHooks } from './provider-ops.hooks';
import {
  ACTIONS, CASE_STATUSES, MESSAGE_TEMPLATES, OPEN_STATUSES, QUEUE_DEFS, QUEUES, SIGNAL_QUEUES, SKILLS, escalationLevel, needsChecker, pickAgent, priorityFor, renderMessage, slaDueAt,
  type Action, type MessageTemplate, type Queue, type Skill,
} from './queues';

type Rec = providerOnboardingWorkflow.OnboardingRecord;
export const OPS_CENTER_FLAG = 'kiorly.provider_ops_center';
const WAIT_LIMIT_MS = 7 * 86_400_000; // a provider who does not answer within 7 days brings the case back to ops
const TERMINAL_APP = ['REJECTED', 'WITHDRAWN', 'EXPIRED'];
const MAX_RESUME_STEPS = 6;

export interface RaiseInput { queue?: unknown; orgRef?: unknown; applicationId?: unknown; subjectKey?: unknown; reasonCodes?: unknown; evidenceRefs?: unknown; market?: unknown }
export interface ListQuery { queue?: string; status?: string; assignee?: string; breached?: string; priority?: string; applicationId?: string; q?: string }

/**
 * OB-15 Provider Operations Center (mandate §26). One inbox of exception cases over the provider applications (OB-09): the detector opens a case per
 * exception and clears it when the exception is gone; routing assigns by skill and load; each case carries its required action, reason codes,
 * evidence references, history, risk, SLA, assignee and escalation; actions run through the engine workflow (a second person approves the ones that
 * change a regulated or risk decision); messages to the provider go through the MessagingHub only. When the last blocking case of an application
 * closes, the application continues its workflow from where it waited (no restart).
 */
@Injectable()
export class ProviderOpsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('provider-ops'); // ids and codes only
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly apps: ProviderApplicationsService, private readonly hub: MessagingHub, private readonly flags: FlagsService, private readonly hooks: ProviderOpsHooks) {}

  onModuleInit() {
    if (!cfg().jobsEnabled) return;
    this.timer = setInterval(() => void this.tick().catch((e) => this.log.warn(`tick: ${(e as Error).message}`)), 5 * 60_000); this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  /** The timer job: SLA escalations always run; detection only while the ops centre is ON. */
  async tick(now = new Date()) {
    const sla = await this.sweep(now);
    if (await this.flags.isEnabled(OPS_CENTER_FLAG)) await this.sync('system', undefined, now);
    return sla;
  }

  assertOn() { return this.flags.assertEnabled(OPS_CENTER_FLAG); }

  // ───────── catalogue and reads ─────────
  catalogue() {
    return { queues: QUEUES.map((q) => ({ ...QUEUE_DEFS[q], checkerActions: QUEUE_DEFS[q].actions.filter((a) => needsChecker(q, a)) })), skills: SKILLS, statuses: CASE_STATUSES, actions: ACTIONS, messageTemplates: MESSAGE_TEMPLATES, signalQueues: SIGNAL_QUEUES };
  }

  async summary(sub: string, now = new Date()) {
    const open = await this.prisma.providerOpsCase.findMany({ where: { status: { in: OPEN_STATUSES } }, select: { queue: true, status: true, assignee: true, escalationLevel: true, slaDueAt: true, slaPausedAt: true, priority: true } });
    const queues = QUEUES.map((q) => {
      const rows = open.filter((c) => c.queue === q);
      return { queue: q, skill: QUEUE_DEFS[q].skill, open: rows.length, breached: rows.filter((c) => !c.slaPausedAt && c.slaDueAt <= now).length, escalated: rows.filter((c) => c.escalationLevel >= 2).length, unassigned: rows.filter((c) => !c.assignee).length, awaitingApproval: rows.filter((c) => c.status === 'AWAITING_APPROVAL').length, waitingProvider: rows.filter((c) => c.status === 'WAITING_PROVIDER').length };
    });
    const flag = await this.flags.isEnabled(OPS_CENTER_FLAG);
    return { enabled: flag, totals: { open: open.length, breached: queues.reduce((n, q) => n + q.breached, 0), escalated: queues.reduce((n, q) => n + q.escalated, 0), unassigned: queues.reduce((n, q) => n + q.unassigned, 0), mine: open.filter((c) => c.assignee === sub).length, awaitingApproval: open.filter((c) => c.status === 'AWAITING_APPROVAL').length }, queues };
  }

  async list(q: ListQuery, now = new Date()) {
    const where: Prisma.ProviderOpsCaseWhereInput = {
      ...(q.queue ? { queue: q.queue } : {}),
      ...(q.status === 'OPEN_ALL' || !q.status ? { status: { in: OPEN_STATUSES } } : q.status === 'ALL' ? {} : { status: q.status }),
      ...(q.assignee === 'none' ? { assignee: null } : q.assignee ? { assignee: q.assignee } : {}),
      ...(q.priority ? { priority: q.priority } : {}),
      ...(q.applicationId ? { applicationId: q.applicationId } : {}),
      ...(q.breached === 'true' ? { slaDueAt: { lte: now }, slaPausedAt: null } : {}),
      ...(q.q ? { OR: [{ orgRef: { contains: q.q.trim() } }, { applicationId: { contains: q.q.trim() } }, { id: { contains: q.q.trim() } }] } : {}),
    };
    const rows = await this.prisma.providerOpsCase.findMany({ where, orderBy: [{ priority: 'asc' }, { slaDueAt: 'asc' }], take: 300 });
    return rows.map((c) => this.view(c, now));
  }

  async get(id: string, now = new Date()) {
    const c = await this.case(id);
    const events = await this.prisma.providerOpsCaseEvent.findMany({ where: { caseId: id }, orderBy: { createdAt: 'asc' }, take: 500 });
    let application: unknown = null; let activation: unknown = null; let contact = false;
    if (c.applicationId) {
      application = await this.apps.get(c.applicationId).catch(() => null);
      activation = await this.apps.activation(c.applicationId).catch(() => null);
      contact = !!(await this.contactOf(c.applicationId, c.orgRef));
    }
    const related = c.applicationId ? (await this.prisma.providerOpsCase.findMany({ where: { applicationId: c.applicationId, id: { not: id } }, orderBy: { createdAt: 'desc' }, take: 50 })).map((x) => this.view(x, now)) : [];
    return { ...this.view(c, now), events: events.map((e) => ({ id: e.id, kind: e.kind, actor: e.actor, data: e.data, at: e.createdAt.toISOString() })), application, activation, providerContact: contact, related, allowedActions: QUEUE_DEFS[c.queue as Queue].actions.map((a) => ({ action: a, needsChecker: needsChecker(c.queue as Queue, a) })) };
  }

  view(c: ProviderOpsCase, now = new Date()) {
    const breached = !c.slaPausedAt && c.slaDueAt <= now;
    return {
      id: c.id, applicationId: c.applicationId, orgRef: c.orgRef, market: c.market, queue: c.queue, subjectKey: c.subjectKey, reasonCodes: c.reasonCodes, requiredAction: c.requiredAction, evidenceRefs: c.evidenceRefs,
      riskTier: c.riskTier, priority: c.priority, skill: c.skill, status: c.status, assignee: c.assignee, source: c.source, blocking: QUEUE_DEFS[c.queue as Queue]?.blocking ?? true,
      sla: { dueAt: c.slaDueAt.toISOString(), paused: !!c.slaPausedAt, breached, breachedAt: c.slaBreachedAt?.toISOString() ?? null, minutesLeft: c.slaPausedAt ? null : Math.round((c.slaDueAt.getTime() - now.getTime()) / 60_000) },
      escalationLevel: c.escalationLevel, proposal: c.proposal, resolution: c.resolution, revision: c.revision,
      createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString(), resolvedAt: c.resolvedAt?.toISOString() ?? null,
    };
  }

  private async case(id: string) {
    const c = await this.prisma.providerOpsCase.findUnique({ where: { id } });
    if (!c) throw notFound('CASE_NOT_FOUND', 'Case not found');
    return c;
  }
  private event(caseId: string, kind: string, actor: string, data: Record<string, unknown> = {}, db: Pick<PrismaService, 'providerOpsCaseEvent'> = this.prisma) {
    return db.providerOpsCaseEvent.create({ data: { caseId, kind, actor, data: data as Prisma.InputJsonValue } });
  }
  private audit(actor: string, action: string, id: string, metadata: Record<string, unknown> = {}) {
    return this.prisma.auditLog.create({ data: { actor, action: `provider_ops.${action}`, resource: 'ProviderOpsCase', resourceId: id, metadata: metadata as Prisma.InputJsonValue } }).catch(() => undefined);
  }
  /** Compare-and-set update of a case: a stale writer gets 409 CASE_CHANGED and reloads. */
  private async update(c: ProviderOpsCase, data: Prisma.ProviderOpsCaseUpdateManyMutationInput) {
    const r = await this.prisma.providerOpsCase.updateMany({ where: { id: c.id, revision: c.revision }, data: { ...data, revision: { increment: 1 } } });
    if (r.count !== 1) throw conflict('CASE_CHANGED', 'The case changed meanwhile; reload it');
    return (await this.prisma.providerOpsCase.findUnique({ where: { id: c.id } }))!;
  }
  private assertOpen(c: ProviderOpsCase) { if (!OPEN_STATUSES.includes(c.status as never)) throw conflict('CASE_CLOSED', 'The case is closed', { status: c.status }); }

  private async loadRecord(applicationId: string): Promise<Rec | null> {
    const r = await this.prisma.providerApplication.findUnique({ where: { id: applicationId }, select: { record: true } });
    return r ? (r.record as unknown as Rec) : null;
  }
  private assess(r: Rec) {
    const pack = providerOnboarding.resolvePolicy({ country: r.countryCode, verticals: r.verticals, organizationType: r.organizationType, operatingMode: r.operatingMode, orgRef: r.orgRef });
    return { pack, risk: providerOnboarding.assessRisk(providerOnboardingWorkflow.toDraft(r), pack) };
  }

  // ───────── detection ─────────
  /** Runs the detector over one application (or every application that is not closed): opens new cases, clears gone ones and resumes cleared applications. */
  async sync(actor: string, applicationId?: string, now = new Date()) {
    const ids = applicationId ? [applicationId] : (await this.prisma.providerApplication.findMany({ where: { status: { notIn: ['WITHDRAWN', 'EXPIRED'] } }, select: { id: true }, orderBy: { updatedAt: 'desc' }, take: 2000 })).map((x) => x.id);
    let opened = 0; let cleared = 0; let resumed = 0;
    for (const id of ids) {
      const r = await this.syncApplication(actor, id, now).catch((e) => { this.log.warn(`sync ${id}: ${(e as Error).message}`); return null; });
      if (r) { opened += r.opened; cleared += r.cleared; resumed += r.resumed ? 1 : 0; }
    }
    return { applications: ids.length, opened, cleared, resumed };
  }

  async syncApplication(actor: string, applicationId: string, now = new Date()) {
    const rec = await this.loadRecord(applicationId);
    if (!rec) throw notFound('APPLICATION_NOT_FOUND', 'Provider application not found');
    const { pack, risk } = this.assess(rec);
    const found = TERMINAL_APP.includes(rec.status) ? [] : detect({ record: rec, risk, renewalOpenDays: pack.renewalOpenDays, now });
    const keys = new Set(found.map((d) => dedupeKeyOf(applicationId, d)));
    let opened = 0; let cleared = 0;
    for (const d of found) if (await this.open(actor, { applicationId, orgRef: rec.orgRef, market: rec.countryCode, riskTier: risk.tier, source: 'DETECTOR' }, d, now)) opened++;
    const open = await this.prisma.providerOpsCase.findMany({ where: { applicationId, status: { in: OPEN_STATUSES } } });
    for (const c of open) {
      const gone = (c.source === 'DETECTOR' && !keys.has(c.dedupeKey)) || TERMINAL_APP.includes(rec.status);
      if (gone) {
        // an ops action already recorded keeps its resolution (the detector only confirms the exception is gone); otherwise it cleared by itself
        const applied = (c.resolution as { action?: string } | null)?.action;
        await this.close(c, TERMINAL_APP.includes(rec.status) ? 'CANCELLED' : 'RESOLVED', applied ? { confirmedBy: 'DETECTOR', confirmedAt: now.toISOString(), applicationStatus: rec.status } : { action: 'AUTO_CLEARED', by: actor, at: now.toISOString(), applicationStatus: rec.status }, actor);
        cleared++;
      } else if (c.status === 'WAITING_PROVIDER' && c.slaPausedAt && Date.parse(rec.lastActivityAt) > c.slaPausedAt.getTime()) {
        await this.unpause(c, now, 'PROVIDER_RESPONDED', actor); // the provider did something: the case comes back to ops with the paused time added
      }
    }
    const resumed = cleared ? await this.resume(actor, applicationId) : null;
    return { opened, cleared, resumed: !!resumed?.moved.length };
  }

  /** Opens a case for a detection (or merges new reason codes into the open one). Returns true when a case was created. */
  private async open(actor: string, a: { applicationId: string | null; orgRef: string; market: string; riskTier: string; source: string }, d: Detection, now: Date) {
    const def = QUEUE_DEFS[d.queue];
    const dedupeKey = a.applicationId ? dedupeKeyOf(a.applicationId, d) : `${a.orgRef}:${d.queue}:${d.subjectKey}`;
    const existing = await this.prisma.providerOpsCase.findFirst({ where: { dedupeKey, status: { in: OPEN_STATUSES } } });
    if (existing) {
      const reasons = d.reasonCodes.length ? d.reasonCodes : existing.reasonCodes;
      const tier = a.riskTier;
      if (reasons.join('|') !== existing.reasonCodes.join('|') || existing.riskTier !== tier) {
        const priority = priorityFor(d.queue, tier);
        const up = priority < existing.priority; // a higher risk tier tightens the SLA, never loosens it
        await this.prisma.providerOpsCase.update({ where: { id: existing.id }, data: { reasonCodes: reasons, riskTier: tier, ...(up ? { priority, slaDueAt: new Date(Math.min(existing.slaDueAt.getTime(), slaDueAt(d.queue, priority, existing.createdAt).getTime())) } : {}), revision: { increment: 1 } } });
        await this.event(existing.id, 'UPDATED', actor, { reasonCodes: reasons, riskTier: tier, ...(up ? { priority } : {}) });
      }
      return false;
    }
    const priority = priorityFor(d.queue, a.riskTier);
    const id = newId('poc');
    const assignee = await this.route(def.skill);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.providerOpsCase.create({ data: { id, dedupeKey, applicationId: a.applicationId, orgRef: a.orgRef, market: a.market, queue: d.queue, subjectKey: d.subjectKey, reasonCodes: d.reasonCodes, requiredAction: def.requiredAction, evidenceRefs: d.evidenceRefs, riskTier: a.riskTier, priority, skill: def.skill, slaDueAt: slaDueAt(d.queue, priority, now), source: a.source, assignee, createdAt: now } });
        await this.event(id, 'CREATED', actor, { queue: d.queue, reasonCodes: d.reasonCodes, priority, source: a.source }, tx);
        if (assignee) await this.event(id, 'ASSIGNED', 'system', { assignee, by: 'AUTO_ROUTING', skill: def.skill }, tx);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return false; // a concurrent run opened it first
      throw e;
    }
    await this.audit(actor, 'case_opened', id, { queue: d.queue, applicationId: a.applicationId, priority });
    return true;
  }

  /** A product, a verification registry, a migration or the applicant portal raises a signal case (outage, migration failure, appeal...). */
  async raise(actor: string, b: RaiseInput, now = new Date()) {
    const queue = String(b.queue ?? '') as Queue;
    if (!QUEUES.includes(queue)) throw badRequest('INVALID_QUEUE', `queue: one of ${QUEUES.join(', ')}`);
    if (!SIGNAL_QUEUES.includes(queue)) throw badRequest('QUEUE_NOT_RAISABLE', `${queue} is opened by the detector; raise one of ${SIGNAL_QUEUES.join(', ')}`);
    const reasonCodes = Array.isArray(b.reasonCodes) ? b.reasonCodes.map(String).filter((x) => /^[A-Z0-9_:.-]{2,80}$/.test(x)).slice(0, 10) : [];
    if (!reasonCodes.length) throw badRequest('REASON_CODES_REQUIRED', 'reasonCodes: one or more codes (A-Z, 0-9, _ : . -)');
    const evidenceRefs = Array.isArray(b.evidenceRefs) ? b.evidenceRefs.map(String).filter((x) => x.length <= 200).slice(0, 10) : [];
    const subjectKey = typeof b.subjectKey === 'string' ? b.subjectKey.trim().slice(0, 120) : '';
    let orgRef = typeof b.orgRef === 'string' ? b.orgRef.trim() : ''; let market = typeof b.market === 'string' ? b.market.trim().toUpperCase() : 'EG'; let riskTier = 'LOW';
    const applicationId = typeof b.applicationId === 'string' && b.applicationId.trim() ? b.applicationId.trim() : null;
    if (applicationId) {
      const rec = await this.loadRecord(applicationId);
      if (!rec) throw notFound('APPLICATION_NOT_FOUND', 'Provider application not found');
      orgRef = rec.orgRef; market = rec.countryCode; riskTier = this.assess(rec).risk.tier;
    }
    if (!/^[A-Za-z0-9_.:-]{2,128}$/.test(orgRef)) throw badRequest('INVALID_ORG_REF', 'orgRef (or applicationId) is required');
    await this.open(actor, { applicationId, orgRef, market, riskTier, source: 'SIGNAL' }, { queue, subjectKey, reasonCodes, evidenceRefs }, now);
    const dedupeKey = applicationId ? dedupeKeyOf(applicationId, { queue, subjectKey }) : `${orgRef}:${queue}:${subjectKey}`;
    const c = await this.prisma.providerOpsCase.findFirst({ where: { dedupeKey, status: { in: OPEN_STATUSES } } });
    return this.view(c!, now);
  }

  /** OB-21: provisioning and enterprise onboarding open their own cases (the detector queues are not raisable over the API). Returns the open case. */
  async openSystemCase(actor: string, applicationId: string, queue: Queue, subjectKey: string, reasonCodes: string[], source: 'PROVISIONING' | 'ENTERPRISE') {
    const rec = await this.loadRecord(applicationId);
    if (!rec) throw notFound('APPLICATION_NOT_FOUND', 'Provider application not found');
    await this.open(actor, { applicationId, orgRef: rec.orgRef, market: rec.countryCode, riskTier: this.assess(rec).risk.tier, source }, { queue, subjectKey, reasonCodes, evidenceRefs: [] }, new Date());
    return this.prisma.providerOpsCase.findFirst({ where: { dedupeKey: dedupeKeyOf(applicationId, { queue, subjectKey }), status: { in: OPEN_STATUSES } } });
  }

  // ───────── routing ─────────
  private async loads() {
    const agents = await this.prisma.providerOpsAgent.findMany();
    const counts = await this.prisma.providerOpsCase.groupBy({ by: ['assignee'], where: { status: { in: OPEN_STATUSES }, assignee: { not: null } }, _count: true });
    const open = new Map(counts.map((c) => [c.assignee!, c._count]));
    return agents.map((a) => ({ sub: a.sub, skills: a.skills, active: a.active, maxOpen: a.maxOpen, open: open.get(a.sub) ?? 0 }));
  }
  private async route(skill: Skill, exclude: string[] = []) { return pickAgent(await this.loads(), skill, exclude); }

  async assign(actor: string, id: string, assignee: string | null | undefined) {
    const c = await this.case(id); this.assertOpen(c);
    let to = typeof assignee === 'string' && assignee.trim() ? assignee.trim() : null;
    if (to) {
      const agent = await this.prisma.providerOpsAgent.findUnique({ where: { sub: to } });
      if (!agent?.active) throw badRequest('AGENT_NOT_ACTIVE', 'Assign to an active ops agent');
      if (!agent.skills.includes(c.skill)) throw badRequest('AGENT_LACKS_SKILL', `The agent does not have the ${c.skill} skill`, { skill: c.skill });
    } else to = await this.route(c.skill as Skill, c.assignee ? [c.assignee] : []);
    const u = await this.update(c, { assignee: to });
    await this.event(id, 'ASSIGNED', actor, { assignee: to, by: assignee ? 'MANUAL' : 'AUTO_ROUTING', from: c.assignee });
    await this.audit(actor, 'assigned', id, { assignee: to });
    return this.view(u);
  }
  async claim(actor: string, id: string) {
    const c = await this.case(id); this.assertOpen(c);
    const u = await this.update(c, { assignee: actor, ...(c.status === 'OPEN' ? { status: 'IN_PROGRESS' } : {}) });
    await this.event(id, 'ASSIGNED', actor, { assignee: actor, by: 'CLAIM', from: c.assignee });
    return this.view(u);
  }

  async note(actor: string, id: string, text: string) {
    const c = await this.case(id);
    const t = String(text ?? '').trim();
    if (!t || t.length > 1000) throw badRequest('NOTE_INVALID', 'A note is 1 to 1000 characters');
    if (c.status === 'OPEN') await this.update(c, { status: 'IN_PROGRESS' });
    await this.event(id, 'NOTE', actor, { text: t });
    return this.get(id);
  }

  // ───────── provider messages (MessagingHub only) ─────────
  private async contactOf(applicationId: string | null, orgRef: string) {
    const app = applicationId ? await this.prisma.providerApplication.findUnique({ where: { id: applicationId }, select: { partnerConnectionId: true } }) : null;
    const pc = app?.partnerConnectionId ? await this.prisma.partnerConnection.findUnique({ where: { id: app.partnerConnectionId }, select: { contactEmail: true } }) : await this.prisma.partnerConnection.findFirst({ where: { orgRef }, select: { contactEmail: true }, orderBy: { createdAt: 'desc' } });
    return pc?.contactEmail ?? null;
  }

  async message(actor: string, id: string, template: string, locale: string) {
    const c = await this.case(id); this.assertOpen(c);
    if (!MESSAGE_TEMPLATES.includes(template as MessageTemplate)) throw badRequest('INVALID_TEMPLATE', `template: one of ${MESSAGE_TEMPLATES.join(', ')}`);
    const lang = locale === 'ar' ? 'ar' : 'en';
    const to = await this.contactOf(c.applicationId, c.orgRef);
    if (!to) throw conflict('NO_PROVIDER_CONTACT', 'There is no provider contact on file for this application');
    const { subject, body } = renderMessage(template as MessageTemplate, lang, (c.applicationId ?? c.orgRef).slice(-10));
    const sent = await this.hub.send({ channel: 'EMAIL', to, templateId: `provider.ops.${template.toLowerCase()}`, locale: lang, subject, body, market: c.market, data: { caseId: c.id, ...(c.applicationId ? { applicationId: c.applicationId } : {}) } });
    await this.event(id, 'MESSAGE', actor, { template, locale: lang, channel: 'EMAIL', messageLogId: sent.id, status: sent.status, ok: sent.ok });
    await this.audit(actor, 'provider_message', id, { template, messageLogId: sent.id, ok: sent.ok });
    if (!sent.ok) throw conflict('MESSAGE_NOT_SENT', 'The message could not be sent; see the messaging log', { messageLogId: sent.id });
    return { messageLogId: sent.id, status: sent.status };
  }

  // ───────── resolution, maker-checker, resume ─────────
  async resolve(u: { sub: string; roles: string[] }, id: string, actionIn: string, params: Record<string, unknown> = {}) {
    const c = await this.case(id); this.assertOpen(c);
    const action = actionIn as Action;
    if (!ACTIONS.includes(action) || !QUEUE_DEFS[c.queue as Queue].actions.includes(action)) throw badRequest('ACTION_NOT_ALLOWED', `${actionIn} does not resolve a ${c.queue} case`, { allowed: QUEUE_DEFS[c.queue as Queue].actions });
    if (c.status === 'AWAITING_APPROVAL') throw conflict('PROPOSAL_PENDING', 'A resolution is waiting for approval');
    const clean = sanitizeParams(params);
    if (needsChecker(c.queue as Queue, action)) {
      const proposal = { action, params: clean, by: u.sub, at: new Date().toISOString() };
      const up = await this.update(c, { status: 'AWAITING_APPROVAL', proposal: proposal as Prisma.InputJsonValue });
      await this.event(id, 'PROPOSED', u.sub, proposal);
      await this.audit(u.sub, 'proposed', id, { action });
      return { ...this.view(up), outcome: 'AWAITING_APPROVAL' };
    }
    return this.execute(c, action, clean, u.sub, null);
  }

  async approve(u: { sub: string; roles: string[] }, id: string) {
    const c = await this.case(id);
    const p = c.proposal as { action: Action; params: Record<string, unknown>; by: string } | null;
    if (c.status !== 'AWAITING_APPROVAL' || !p) throw conflict('NOT_PENDING', 'There is no resolution waiting for approval');
    const agent = await this.prisma.providerOpsAgent.findUnique({ where: { sub: u.sub } });
    const qualified = u.roles.includes('super_admin') || !!(agent?.active && agent.skills.includes(c.skill));
    const verdict = makerChecker.decideMakerChecker({ state: c.status, makerId: p.by }, { id: u.sub, qualified }, 'AWAITING_APPROVAL');
    if (!verdict.ok) throw forbidden(verdict.code, verdict.code === 'MAKER_CANNOT_CHECK' ? 'The person who proposed a resolution cannot approve it' : `Approving needs the ${c.skill} skill or super admin`);
    await this.event(id, 'APPROVED', u.sub, { action: p.action, maker: p.by });
    return this.execute(c, p.action, p.params, u.sub, p.by);
  }

  async rejectProposal(actor: string, id: string, reason: string) {
    const c = await this.case(id);
    if (c.status !== 'AWAITING_APPROVAL') throw conflict('NOT_PENDING', 'There is no resolution waiting for approval');
    const p = c.proposal as { by: string } | null;
    if (p?.by === actor) throw forbidden('MAKER_CANNOT_CHECK', 'The person who proposed a resolution cannot decide it');
    const up = await this.update(c, { status: 'IN_PROGRESS', proposal: Prisma.DbNull });
    await this.event(id, 'PROPOSAL_REJECTED', actor, { reason: String(reason ?? '').slice(0, 500), proposal: c.proposal });
    return this.view(up);
  }

  /** Runs an action through the engine (as `executor`; a checker-approved action runs as the checker, who is then the verifying person). */
  private async execute(c0: ProviderOpsCase, action: Action, params: Record<string, unknown>, executor: string, maker: string | null) {
    const appId = c0.applicationId;
    const needApp = () => { if (!appId) throw conflict('NO_APPLICATION', 'This case is not linked to an application'); return appId; };
    const taskKey = String(params.taskKey ?? c0.subjectKey ?? '');
    const at = new Date().toISOString();
    const key = (s: string) => `ops:${c0.id}:${c0.revision}:${s}`;
    let extra: Record<string, unknown> = {};
    let waitForProvider = false; let forceResolve = c0.source !== 'DETECTOR';
    try {
      switch (action) {
        case 'VERIFY_TASK': {
          if (!taskKey) throw badRequest('TASK_KEY_REQUIRED', 'taskKey is required');
          const t = (await this.loadRecord(needApp()))?.tasks[taskKey];
          if (!t) throw badRequest('UNKNOWN_TASK', 'The application has no such task');
          // the engine's task states: an inconclusive check is reviewed again; an unverified or rejected one needs the provider to resubmit first
          if (['REQUIRED', 'UNVERIFIED', 'REJECTED', 'EXPIRED', 'REVOKED'].includes(t.status)) throw conflict('NEEDS_RESUBMISSION', 'This task needs new evidence from the provider first; ask the provider', { taskStatus: t.status });
          if (t.status === 'INCONCLUSIVE') await this.apps.command(executor, needApp(), { type: 'TASK', taskKey, to: 'PROCESSING', verifier: { kind: 'PERSON', ref: executor } }, key('review'));
          await this.apps.decideTask(executor, needApp(), taskKey, 'VERIFIED', typeof params.expiresOn === 'string' ? params.expiresOn : undefined, key('verify'));
          break;
        }
        case 'REJECT_TASK': if (!taskKey) throw badRequest('TASK_KEY_REQUIRED', 'taskKey is required'); await this.apps.decideTask(executor, needApp(), taskKey, 'REJECTED', undefined, key('reject')); break;
        case 'ACCEPT_EXTRACTION': await this.apps.command(executor, needApp(), { type: 'RISK', ocrConfidenceMin: 1, source: 'KIORLY' }, key('ocr')); break;
        case 'CLEAR_RISK_SIGNAL': {
          const rec = await this.loadRecord(needApp());
          const drop = Array.isArray(params.signals) && params.signals.length ? params.signals.map(String) : c0.reasonCodes;
          await this.apps.command(executor, needApp(), { type: 'RISK', riskSignals: (rec?.riskSignals ?? []).filter((s) => !drop.includes(s)), source: 'KIORLY' }, key('risk'));
          break;
        }
        case 'MARK_NOT_DUPLICATE': await this.apps.command(executor, needApp(), { type: 'RISK', duplicateScore: 0, source: 'KIORLY' }, key('dup')); break;
        case 'REJECT_APPLICATION': // D-67: the applicant-facing reason comes from the public vocabulary only; risk/duplicate queues fall back to NOT_APPROVED
          await this.apps.rejectApplication(executor, needApp(), applicantRejectionReasonFor(c0.queue, params.reasonCode), key('rejectapp')); forceResolve = true; break;
        case 'LIFT_SUSPENSION': await this.apps.command(executor, needApp(), { type: 'TRANSITION', to: 'AWAITING_MANUAL_REVIEW', reason: 'suspension lifted' }, key('lift')); break;
        case 'RETRY_PROVISIONING': {
          const retry = this.hooks.retryProvisioning();
          if (!retry) throw conflict('PROVISIONING_NOT_AVAILABLE', 'Provisioning is not available in this deployment');
          const prov = await retry(executor, needApp()); extra = { provisioning: prov }; forceResolve = prov.status === 'SUCCEEDED'; break; // a failed retry keeps the case open (its new failure is merged into it)
        }
        case 'REQUEST_PROVIDER_ACTION': {
          const template = (MESSAGE_TEMPLATES.includes(params.template as MessageTemplate) ? params.template : defaultTemplate(c0.queue as Queue)) as MessageTemplate;
          if (appId) {
            const rec = await this.loadRecord(appId);
            if (rec && rec.status !== 'AWAITING_PROVIDER_ACTION') await this.apps.command(executor, appId, { type: 'TRANSITION', to: 'AWAITING_PROVIDER_ACTION', reason: c0.queue }, key('ask')).catch((e) => { if (!(e instanceof ApiError)) throw e; });
          }
          extra = { message: await this.message(executor, c0.id, template, params.locale === 'ar' ? 'ar' : 'en') };
          waitForProvider = true; break;
        }
        case 'UPHOLD_APPEAL': {
          const rec = appId ? await this.loadRecord(appId) : null;
          if (rec?.status === 'REJECTED') { // the rejected application stays as it was (history); a new one carries its evidence forward
            const created = await this.apps.create(executor, `appeal:${c0.id}`, { orgRef: rec.orgRef, market: rec.countryCode, verticals: rec.verticals, organizationType: rec.organizationType, operatingMode: rec.operatingMode });
            const newId_ = created.application.applicationId;
            for (const t of Object.values(rec.tasks)) for (const ref of t.evidenceRefs.slice(-1)) await this.apps.attachEvidence(executor, newId_, t.key, ref, `appeal:${c0.id}:${t.key}`).catch(() => undefined);
            extra = { newApplicationId: newId_ };
          }
          forceResolve = true; break;
        }
        case 'DENY_APPEAL': forceResolve = true; break;
        case 'ACKNOWLEDGE': break;
      }
    } catch (e) {
      if (e instanceof ApiError) { await this.event(c0.id, 'ACTION_FAILED', executor, { action, code: (e.getResponse() as { code?: string }).code }); }
      if (c0.status === 'AWAITING_APPROVAL') await this.prisma.providerOpsCase.update({ where: { id: c0.id }, data: { status: 'IN_PROGRESS', proposal: Prisma.DbNull, revision: { increment: 1 } } });
      throw e;
    }
    const c = (await this.prisma.providerOpsCase.findUnique({ where: { id: c0.id } }))!;
    await this.event(c.id, 'ACTION_APPLIED', executor, { action, params, ...(maker ? { maker } : {}), ...extra });
    await this.audit(executor, 'action', c.id, { action, maker, applicationId: appId });

    if (waitForProvider) {
      const up = await this.prisma.providerOpsCase.update({ where: { id: c.id }, data: { status: 'WAITING_PROVIDER', slaPausedAt: c.slaPausedAt ?? new Date(), proposal: Prisma.DbNull, revision: { increment: 1 } } });
      return { ...this.view(up), outcome: 'WAITING_PROVIDER', ...extra };
    }
    // a detector case closes only when its exception is gone; the sync below decides it (and resumes the workflow when it was the last blocking case)
    const resolution = { action, params, by: maker ?? executor, ...(maker ? { approvedBy: executor } : {}), at, ...extra };
    if (forceResolve || !appId) await this.close(c, 'RESOLVED', resolution, executor);
    else await this.prisma.providerOpsCase.update({ where: { id: c.id }, data: { resolution: resolution as Prisma.InputJsonValue, status: c.status === 'AWAITING_APPROVAL' || c.status === 'OPEN' ? 'IN_PROGRESS' : c.status, proposal: Prisma.DbNull, revision: { increment: 1 } } });
    if (appId) { await this.syncApplication(executor, appId); await this.resume(executor, appId, c.id); }
    const after = (await this.prisma.providerOpsCase.findUnique({ where: { id: c.id } }))!;
    return { ...this.view(after), outcome: OPEN_STATUSES.includes(after.status as never) ? 'STILL_OPEN' : after.status, ...extra };
  }

  private async close(c: ProviderOpsCase, status: 'RESOLVED' | 'CANCELLED', resolution: Record<string, unknown>, actor: string) {
    const prev = (c.resolution as Record<string, unknown> | null) ?? {};
    await this.prisma.providerOpsCase.update({ where: { id: c.id }, data: { status, resolution: { ...prev, ...resolution } as Prisma.InputJsonValue, proposal: Prisma.DbNull, resolvedAt: new Date(), slaPausedAt: null, revision: { increment: 1 } } });
    await this.event(c.id, status, actor, resolution);
    await this.audit(actor, status.toLowerCase(), c.id, { action: resolution.action });
  }

  /**
   * When no blocking case of the application is open, the application continues from the status it waited in (no restart): one engine transition at a
   * time while the next one needs nothing from outside the ops centre; a provisioning failure re-runs provisioning. Returns the statuses it moved through.
   */
  async resume(actor: string, applicationId: string, caseId?: string) {
    const blocking = await this.prisma.providerOpsCase.findMany({ where: { applicationId, status: { in: OPEN_STATUSES } }, select: { id: true, queue: true } });
    const blockers = blocking.filter((b) => QUEUE_DEFS[b.queue as Queue].blocking);
    const moved: string[] = [];
    if (blockers.length) { if (caseId) await this.event(caseId, 'RESUME_DEFERRED', actor, { openBlockingCases: blockers.map((b) => b.queue) }); return { moved, blockedBy: blockers.map((b) => b.queue) }; }
    for (let i = 0; i < MAX_RESUME_STEPS; i++) {
      const rec = await this.loadRecord(applicationId); if (!rec) break;
      const next = nextStatus(rec);
      if (!next) break;
      if (next === 'RETRY_PROVISIONING') {
        const retry = this.hooks.retryProvisioning(); if (!retry) break;
        const r = await retry(actor, applicationId).catch((e) => ({ status: `FAILED:${(e as Error).message.slice(0, 60)}`, runIds: [] }));
        moved.push(`PROVISIONING:${r.status}`); break;
      }
      try { await this.apps.command(actor, applicationId, { type: 'TRANSITION', to: next, reason: 'resumed by the ops centre' }, `resume:${applicationId}:${rec.revision}:${next}`); }
      catch (e) { if (e instanceof ApiError) break; throw e; }
      moved.push(next);
    }
    if (moved.length) {
      if (caseId) await this.event(caseId, 'RESUMED', actor, { applicationId, path: moved });
      await this.audit(actor, 'workflow_resumed', applicationId, { path: moved, caseId });
      await this.syncApplication(actor, applicationId).catch(() => undefined); // the new status may carry its own exception (for example a stale agreement later)
    }
    return { moved, blockedBy: [] as string[] };
  }

  private async unpause(c: ProviderOpsCase, now: Date, reason: string, actor: string) {
    if (!c.slaPausedAt) return;
    const paused = now.getTime() - c.slaPausedAt.getTime();
    await this.prisma.providerOpsCase.update({ where: { id: c.id }, data: { status: 'IN_PROGRESS', slaPausedAt: null, slaDueAt: new Date(c.slaDueAt.getTime() + paused), revision: { increment: 1 } } });
    await this.event(c.id, 'RETURNED_TO_OPS', actor, { reason, pausedMinutes: Math.round(paused / 60_000) });
  }

  // ───────── SLA timers ─────────
  /** SLA sweep: escalation level by elapsed time, breach stamp, a waiting case with no provider answer comes back to ops, level 3 goes to a super admin. */
  async sweep(now = new Date()) {
    const open = await this.prisma.providerOpsCase.findMany({ where: { status: { in: OPEN_STATUSES } } });
    let escalated = 0; let breached = 0; let returned = 0;
    for (const c of open) {
      if (c.status === 'WAITING_PROVIDER' && c.slaPausedAt && now.getTime() - c.slaPausedAt.getTime() >= WAIT_LIMIT_MS) { await this.unpause(c, now, 'PROVIDER_NO_RESPONSE', 'system'); returned++; continue; }
      const level = escalationLevel(c, now);
      const data: Prisma.ProviderOpsCaseUpdateInput = {};
      if (level > c.escalationLevel) {
        data.escalationLevel = level;
        if (level >= 2 && !c.slaBreachedAt && !c.slaPausedAt) { data.slaBreachedAt = now; breached++; }
        if (level >= 2 && c.assignee) { // a breached case moves to another agent with the skill when one has capacity; the first assignee stays in the history
          const other = await this.route(c.skill as Skill, [c.assignee]); if (other) data.assignee = other;
        }
        escalated++;
      }
      if (Object.keys(data).length) {
        await this.prisma.providerOpsCase.update({ where: { id: c.id }, data: { ...data, revision: { increment: 1 } } });
        await this.event(c.id, 'ESCALATED', 'system', { level, ...(data.assignee ? { reassignedTo: data.assignee, from: c.assignee } : {}), to: level >= 3 ? 'SUPER_ADMIN' : level === 2 ? 'SUPERVISOR' : 'ASSIGNEE' });
      }
    }
    return { checked: open.length, escalated, breached, returned };
  }

  // ───────── agents ─────────
  async agents() {
    const loads = await this.loads();
    return loads.sort((a, b) => a.sub.localeCompare(b.sub));
  }
  async upsertAgent(actor: string, sub: string, b: { skills?: unknown; maxOpen?: unknown; active?: unknown }) {
    if (!/^[A-Za-z0-9_.:@|-]{2,128}$/.test(sub)) throw badRequest('INVALID_AGENT', 'Agent id is invalid');
    const skills = Array.isArray(b.skills) ? [...new Set(b.skills.map(String))] : [];
    if (skills.some((s) => !SKILLS.includes(s as Skill))) throw badRequest('INVALID_SKILL', `skills: ${SKILLS.join(', ')}`);
    const maxOpen = Number.isInteger(b.maxOpen) ? Math.min(Math.max(Number(b.maxOpen), 1), 500) : 25;
    const active = b.active === undefined ? true : !!b.active;
    const row = await this.prisma.providerOpsAgent.upsert({ where: { sub }, create: { sub, skills, maxOpen, active, updatedBy: actor }, update: { skills, maxOpen, active, updatedBy: actor } });
    await this.prisma.auditLog.create({ data: { actor, action: 'provider_ops.agent_saved', resource: 'ProviderOpsAgent', resourceId: sub, metadata: { skills, maxOpen, active } } }).catch(() => undefined);
    return row;
  }
}


function defaultTemplate(q: Queue): MessageTemplate {
  switch (q) {
    case 'MISSING_DOCUMENTS': return 'DOCUMENTS_NEEDED';
    case 'EXPIRING_CREDENTIAL': return 'CREDENTIAL_RENEWAL';
    case 'CONTRACT': return 'AGREEMENT_REMINDER';
    case 'PAYMENT': return 'PAYMENT_SETUP_REMINDER';
    case 'APPEAL': return 'APPEAL_DECIDED';
    case 'VERIFICATION_FAILURE': case 'LOW_CONFIDENCE_EXTRACTION': return 'RESUBMIT_DOCUMENT';
    default: return 'UNDER_REVIEW';
  }
}

/** Action parameters are codes, keys and dates only. */
function sanitizeParams(p: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof p.taskKey === 'string' && /^[a-z0-9_]{2,80}$/.test(p.taskKey)) out.taskKey = p.taskKey;
  if (typeof p.expiresOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.expiresOn)) out.expiresOn = p.expiresOn;
  if (typeof p.template === 'string' && MESSAGE_TEMPLATES.includes(p.template as MessageTemplate)) out.template = p.template;
  if (p.locale === 'ar' || p.locale === 'en') out.locale = p.locale;
  if (typeof p.reasonCode === 'string' && /^[A-Z0-9_]{2,80}$/.test(p.reasonCode)) out.reasonCode = p.reasonCode;
  if (Array.isArray(p.signals)) out.signals = p.signals.map(String).filter((s) => /^[A-Z0-9_]{2,40}$/.test(s)).slice(0, 10);
  if (typeof p.note === 'string') out.note = p.note.trim().slice(0, 500);
  return out;
}
