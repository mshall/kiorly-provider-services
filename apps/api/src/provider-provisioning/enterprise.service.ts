import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { makerChecker, providerOnboarding, type providerOnboardingWorkflow } from '@kiorly/engines';
import { ApiError, badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { MALWARE_SCANNER, readTabularUpload, type MalwareScanner } from '../onboarding-import/onboarding-import-public';
import { Prisma, type EnterpriseOnboarding, type EnterpriseUnit } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderApplicationsService, deploymentVerificationMode } from '../provider-applications/provider-applications-public';
import { kindsOf, REUSE_POLICY_REVIEW, REUSE_POLICY_VERSION, reusePlan, type ReusePlanItem, type UnitKind } from './evidence-reuse';
import { ProvisioningService } from './provisioning.service';

type Rec = providerOnboardingWorkflow.OnboardingRecord;
export const ENTERPRISE_FLAG = 'kiorly.enterprise_onboarding';
const PARENT_TYPES = ['MULTI_BRANCH', 'MULTI_VERTICAL', 'ENTERPRISE_GROUP', 'HOSPITAL', 'FRANCHISE'];
const UNIT_KINDS: UnitKind[] = ['BRANCH', 'PROFESSIONAL', 'ORGANISATION'];
const VERTICALS = ['CLINIC', 'NURSE', 'PHYSIO', 'PHARMACY', 'LAB', 'RADIOLOGY', 'DENTAL'];
const MODES = ['KIORLY_STANDALONE', 'KIORLY_MARKETPLACE', 'COMBINED']; // the engine still spells the marketplace mode with the legacy name:  at every engine call
const ORG_TYPES = ['INDEPENDENT_PROFESSIONAL', 'SINGLE_BRANCH', 'MULTI_BRANCH', 'MULTI_VERTICAL', 'ENTERPRISE_GROUP', 'HOSPITAL', 'DEPARTMENT', 'FRANCHISE'];
const MAX_UNITS = 2000;
const yes = (v: unknown) => ['yes', 'y', 'true', '1', 'نعم'].includes(String(v ?? '').trim().toLowerCase());

interface UnitOverrides { organizationType: string; operatingMode: string; ownBankAccount: boolean; optOut: string[] }
interface RowError { row: number; unitRef: string | null; code: string; column?: string }

/**
 * OB-21 Mode D enterprise onboarding. The roster (branches, professionals and member organisations) goes through the onboarding-import pipeline's
 * quarantine, scanner and parsers (readTabularUpload), never a second upload path. Each unit becomes its own provider application (an idempotent create
 * per enterprise and unit), with the parent's entity-level evidence reused where the reuse policy allows it, branch-level overrides from the roster, and
 * the two-person rule on the plan (the approver signs the dry-run report hash; neither the creator nor the requester may approve). Execution is per unit:
 * a partial failure leaves the other units done, and running again retries only the failed ones.
 */
@Injectable()
export class EnterpriseOnboardingService {
  private readonly log = new Logger('enterprise-onboarding');
  constructor(private readonly prisma: PrismaService, private readonly apps: ProviderApplicationsService, private readonly provisioning: ProvisioningService, private readonly flags: FlagsService, @Inject(MALWARE_SCANNER) private readonly scanner: MalwareScanner) {}

  assertOn() { return this.flags.assertEnabled(ENTERPRISE_FLAG); }
  private audit(actor: string, action: string, id: string, metadata: Record<string, unknown> = {}) {
    return this.prisma.auditLog.create({ data: { actor, action: `enterprise_onboarding.${action}`, resource: 'EnterpriseOnboarding', resourceId: id, metadata: metadata as Prisma.InputJsonValue } }).catch(() => undefined);
  }
  private async ent(id: string) {
    const e = await this.prisma.enterpriseOnboarding.findUnique({ where: { id } });
    if (!e) throw notFound('ENTERPRISE_NOT_FOUND', 'Enterprise onboarding not found');
    return e;
  }
  private async parentRecord(e: Pick<EnterpriseOnboarding, 'parentApplicationId'>): Promise<Rec> {
    const r = await this.prisma.providerApplication.findUnique({ where: { id: e.parentApplicationId }, select: { record: true } });
    if (!r) throw notFound('APPLICATION_NOT_FOUND', 'Parent application not found');
    return r.record as unknown as Rec;
  }

  async create(actor: string, b: { parentApplicationId?: unknown; label?: unknown }) {
    const parentApplicationId = String(b.parentApplicationId ?? '').trim();
    const parent = await this.parentRecord({ parentApplicationId });
    if (!PARENT_TYPES.includes(parent.organizationType)) throw badRequest('PARENT_NOT_ENTERPRISE', `The parent organisation type must be one of ${PARENT_TYPES.join(', ')}`, { organizationType: parent.organizationType });
    if (['REJECTED', 'WITHDRAWN', 'EXPIRED', 'SUSPENDED'].includes(parent.status)) throw conflict('PARENT_NOT_IN_GOOD_STANDING', 'The parent application is closed or suspended', { status: parent.status });
    const row = await this.prisma.enterpriseOnboarding.create({ data: { id: newId('ent'), parentOrgRef: parent.orgRef, parentApplicationId, market: parent.countryCode, label: typeof b.label === 'string' ? b.label.trim().slice(0, 160) || null : null, createdBy: actor } });
    await this.audit(actor, 'created', row.id, { parentApplicationId });
    return this.get(row.id);
  }

  async list() { return (await this.prisma.enterpriseOnboarding.findMany({ orderBy: { createdAt: 'desc' }, take: 100 })).map((e) => this.viewEnt(e)); }
  async get(id: string) {
    const e = await this.ent(id);
    const units = await this.prisma.enterpriseUnit.findMany({ where: { enterpriseId: id }, orderBy: { unitRef: 'asc' } });
    const counts: Record<string, number> = {};
    for (const u of units) counts[u.status] = (counts[u.status] ?? 0) + 1;
    return { ...this.viewEnt(e), counts, units: units.map((u) => this.viewUnit(u)) };
  }
  private viewEnt(e: EnterpriseOnboarding) {
    return { id: e.id, parentOrgRef: e.parentOrgRef, parentApplicationId: e.parentApplicationId, market: e.market, label: e.label, status: e.status, rosterSha256: e.rosterSha256, reportHash: e.reportHash, createdBy: e.createdBy, requestedBy: e.requestedBy, approvedBy: e.approvedBy, approvedAt: e.approvedAt?.toISOString() ?? null, createdAt: e.createdAt.toISOString() };
  }
  private viewUnit(u: EnterpriseUnit) {
    return { unitRef: u.unitRef, kind: u.kind, verticals: u.verticals, overrides: u.overrides, inherited: u.inherited, applicationId: u.applicationId, status: u.status, errorCode: u.errorCode, attempts: u.attempts };
  }

  // ───────── roster ─────────
  /**
   * Roster columns: unit_ref, kind (BRANCH | PROFESSIONAL | ORGANISATION), verticals (separated by ; or |), and optional branch-level overrides
   * organization_type, operating_mode, own_bank_account (yes/no), no_reuse (task keys separated by ;). No names, phones or e-mails: units are references.
   */
  async uploadRoster(actor: string, id: string, name: string, contentBase64: string) {
    const e = await this.ent(id);
    if (!['DRAFT', 'AWAITING_APPROVAL', 'REJECTED'].includes(e.status)) throw conflict('ENTERPRISE_LOCKED', 'The roster cannot change after approval', { status: e.status });
    const up = await readTabularUpload(name, contentBase64, this.scanner);
    if (!up.ok) { await this.audit(actor, 'roster_rejected', id, { reason: up.reason, sha256: up.sha256 }); throw badRequest(`ROSTER_${up.reason}`, 'The roster file was refused', { reason: up.reason }); }
    const table = up.tables[0];
    if (!table) throw badRequest('ROSTER_EMPTY', 'The roster has no table');
    const parent = await this.parentRecord(e);
    const errors: RowError[] = []; const units: Array<{ unitRef: string; kind: UnitKind; verticals: string[]; overrides: UnitOverrides }> = [];
    const col = (r: Record<string, string | null>, k: string) => { const hit = Object.keys(r).find((c) => c.trim().toLowerCase().replace(/[\s-]+/g, '_') === k); return hit ? (r[hit] ?? '').trim() : ''; };
    const seen = new Set<string>();
    table.rows.slice(0, MAX_UNITS + 1).forEach((r, i) => {
      const row = i + 2; // header is row 1
      const unitRef = col(r, 'unit_ref');
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(unitRef)) return errors.push({ row, unitRef: unitRef || null, code: 'INVALID_UNIT_REF', column: 'unit_ref' });
      if (seen.has(unitRef)) return errors.push({ row, unitRef, code: 'DUPLICATE_UNIT_REF', column: 'unit_ref' });
      seen.add(unitRef);
      const kind = col(r, 'kind').toUpperCase() as UnitKind;
      if (!UNIT_KINDS.includes(kind)) return errors.push({ row, unitRef, code: 'INVALID_KIND', column: 'kind' });
      const verticals = [...new Set(col(r, 'verticals').toUpperCase().split(/[;|,]/).map((v) => v.trim()).filter(Boolean))];
      if (!verticals.length || verticals.some((v) => !VERTICALS.includes(v))) return errors.push({ row, unitRef, code: 'INVALID_VERTICALS', column: 'verticals' });
      const organizationType = (col(r, 'organization_type').toUpperCase() || (kind === 'PROFESSIONAL' ? 'INDEPENDENT_PROFESSIONAL' : kind === 'BRANCH' ? 'SINGLE_BRANCH' : 'SINGLE_BRANCH'));
      if (!ORG_TYPES.includes(organizationType)) return errors.push({ row, unitRef, code: 'INVALID_ORGANIZATION_TYPE', column: 'organization_type' });
      const operatingMode = col(r, 'operating_mode').toUpperCase() || parent.operatingMode;
      if (!MODES.includes(operatingMode)) return errors.push({ row, unitRef, code: 'INVALID_OPERATING_MODE', column: 'operating_mode' });
      const optOut = col(r, 'no_reuse').split(/[;|,]/).map((x) => x.trim().toLowerCase()).filter((x) => /^[a-z0-9_]{2,80}$/.test(x));
      try { providerOnboarding.resolvePolicy({ country: e.market, verticals: verticals as never, organizationType: organizationType as never, operatingMode: operatingMode as never, orgRef: `${e.parentOrgRef}:${unitRef}` }); }
      catch (x) { return errors.push({ row, unitRef, code: (x as { code?: string }).code ?? 'POLICY_UNAVAILABLE' }); }
      units.push({ unitRef, kind, verticals, overrides: { organizationType, operatingMode, ownBankAccount: yes(col(r, 'own_bank_account')), optOut } });
    });
    if (table.rows.length > MAX_UNITS) errors.push({ row: MAX_UNITS + 2, unitRef: null, code: 'TOO_MANY_UNITS' });
    const prior = await this.prisma.enterpriseUnit.findMany({ where: { enterpriseId: id, applicationId: { not: null } }, select: { unitRef: true } });
    if (prior.length) throw conflict('UNITS_ALREADY_CREATED', 'Some units already have applications; start a new enterprise onboarding for a new roster');
    await this.prisma.$transaction(async (tx) => {
      await tx.enterpriseUnit.deleteMany({ where: { enterpriseId: id } });
      for (const u of units) await tx.enterpriseUnit.create({ data: { enterpriseId: id, unitRef: u.unitRef, kind: u.kind, verticals: u.verticals, overrides: u.overrides as unknown as Prisma.InputJsonValue } });
      await tx.enterpriseOnboarding.update({ where: { id }, data: { rosterSha256: up.sha256, status: 'DRAFT', reportHash: null, requestedBy: null, approvedBy: null, approvedAt: null } });
    });
    await this.audit(actor, 'roster_staged', id, { sha256: up.sha256, units: units.length, errors: errors.length });
    return { units: units.length, errors, encodingIssues: up.encodingIssues, sha256: up.sha256 };
  }

  // ───────── dry run and two-person rule ─────────
  private planFor(parent: Rec, market: string, u: Pick<EnterpriseUnit, 'unitRef' | 'kind' | 'verticals' | 'overrides'>): { taskKeys: string[]; plan: ReusePlanItem[] } {
    const o = u.overrides as unknown as UnitOverrides;
    const pack = providerOnboarding.resolvePolicy({ country: market, verticals: u.verticals as never, organizationType: o.organizationType as never, operatingMode: o.operatingMode as never, orgRef: `${parent.orgRef}:${u.unitRef}` });
    const taskKeys = [...pack.documents.map((d) => d.key), ...pack.credentials.map((c) => c.key)];
    const plan = reusePlan({ parent, unitKind: u.kind as UnitKind, childTaskKeys: taskKeys, kinds: kindsOf(pack), childVerificationMode: deploymentVerificationMode(), ownBankAccount: o.ownBankAccount, optOut: o.optOut, today: new Date().toISOString().slice(0, 10) });
    return { taskKeys, plan };
  }

  async report(id: string) {
    const e = await this.ent(id); const parent = await this.parentRecord(e);
    const units = await this.prisma.enterpriseUnit.findMany({ where: { enterpriseId: id }, orderBy: { unitRef: 'asc' } });
    const rows = units.map((u) => { const { plan } = this.planFor(parent, e.market, u); return { unitRef: u.unitRef, kind: u.kind, verticals: u.verticals, overrides: u.overrides, reuse: plan.filter((p) => p.reuse).map((p) => p.taskKey), notReused: plan.filter((p) => !p.reuse).map((p) => ({ taskKey: p.taskKey, basis: p.basis })), status: u.status }; });
    const body = { enterpriseId: id, parentApplicationId: e.parentApplicationId, rosterSha256: e.rosterSha256, policy: { version: REUSE_POLICY_VERSION, review: REUSE_POLICY_REVIEW }, units: rows.map(({ status: _s, ...r }) => r) };
    const reportHash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    return { ...body, reportHash, totals: { units: rows.length, branches: rows.filter((r) => r.kind === 'BRANCH').length, professionals: rows.filter((r) => r.kind === 'PROFESSIONAL').length, organisations: rows.filter((r) => r.kind === 'ORGANISATION').length, reusedTasks: rows.reduce((n, r) => n + r.reuse.length, 0) }, units: rows };
  }

  async request(actor: string, id: string) {
    const e = await this.ent(id);
    if (!['DRAFT', 'REJECTED'].includes(e.status)) throw conflict('NOT_DRAFT', 'Only a draft can be sent for approval', { status: e.status });
    const r = await this.report(id);
    if (!r.units.length) throw badRequest('ROSTER_EMPTY', 'Upload a roster with at least one valid unit first');
    await this.prisma.enterpriseOnboarding.update({ where: { id }, data: { status: 'AWAITING_APPROVAL', requestedBy: actor, reportHash: r.reportHash } });
    await this.audit(actor, 'requested', id, { reportHash: r.reportHash, units: r.units.length });
    return this.get(id);
  }

  async approve(actor: string, id: string, reportHash: string) {
    const e = await this.ent(id);
    for (const maker of [e.createdBy, e.requestedBy ?? '']) {
      const v = makerChecker.decideMakerChecker({ state: e.status, makerId: maker }, { id: actor, qualified: true }, 'AWAITING_APPROVAL');
      if (!v.ok) throw v.code === 'MAKER_CANNOT_CHECK' ? forbidden('MAKER_CANNOT_CHECK', 'The creator or requester cannot approve (two-person rule)') : conflict(v.code, 'Not waiting for approval');
    }
    const r = await this.report(id);
    if (r.reportHash !== reportHash || e.reportHash !== reportHash) throw conflict('REPORT_CHANGED', 'The plan changed since it was requested; review the new report', { reportHash: r.reportHash });
    await this.prisma.enterpriseOnboarding.update({ where: { id }, data: { status: 'APPROVED', approvedBy: actor, approvedAt: new Date() } });
    await this.audit(actor, 'approved', id, { reportHash });
    return this.get(id);
  }

  async reject(actor: string, id: string, reason: string) {
    const e = await this.ent(id);
    if (e.status !== 'AWAITING_APPROVAL') throw conflict('NOT_PENDING', 'Not waiting for approval');
    await this.prisma.enterpriseOnboarding.update({ where: { id }, data: { status: 'REJECTED', reportHash: null } });
    await this.audit(actor, 'rejected', id, { reason: String(reason ?? '').slice(0, 300) });
    return this.get(id);
  }

  // ───────── execution and recovery ─────────
  /**
   * Creates and submits each unit's application with the approved reuse plan. Per unit and idempotent: application create per `ent:<id>:<unit>`, each
   * reused document and its verification per its own command key, then submit. The reuse is verified by a PERSON: the super admin who runs the approved
   * plan (the plan, with every reused task, was signed by a second person). Running again retries only PENDING and FAILED units.
   */
  async execute(actor: string, id: string) {
    const e = await this.ent(id);
    if (!['APPROVED', 'PARTIAL', 'RUNNING'].includes(e.status)) throw conflict('NOT_APPROVED', 'The plan must be approved first', { status: e.status });
    const r = await this.report(id);
    if (r.reportHash !== e.reportHash) throw conflict('REPORT_CHANGED', 'The parent evidence or the roster changed since approval; request approval again', { reportHash: r.reportHash });
    await this.prisma.enterpriseOnboarding.update({ where: { id }, data: { status: 'RUNNING' } });
    const parent = await this.parentRecord(e);
    const units = await this.prisma.enterpriseUnit.findMany({ where: { enterpriseId: id, status: { in: ['PENDING', 'FAILED', 'APPLICATION_CREATED'] } }, orderBy: { unitRef: 'asc' } });
    let ok = 0; let failed = 0;
    for (const u of units) {
      try { await this.runUnit(actor, e, parent, u); ok++; }
      catch (x) {
        failed++;
        const code = x instanceof ApiError ? String((x.getResponse() as { code?: string }).code ?? 'ERROR') : 'ERROR';
        await this.prisma.enterpriseUnit.update({ where: { id: u.id }, data: { status: 'FAILED', errorCode: code, attempts: { increment: 1 } } });
        this.log.warn(`enterprise=${id} unit=${u.unitRef} failed ${code}`);
      }
    }
    const left = await this.prisma.enterpriseUnit.count({ where: { enterpriseId: id, status: { not: 'SUBMITTED' } } });
    const status = left ? 'PARTIAL' : 'COMPLETED';
    await this.prisma.enterpriseOnboarding.update({ where: { id }, data: { status } });
    await this.audit(actor, 'executed', id, { ok, failed, status });
    return { ...(await this.get(id)), run: { ok, failed } };
  }

  private async runUnit(actor: string, e: EnterpriseOnboarding, parent: Rec, u: EnterpriseUnit) {
    const o = u.overrides as unknown as UnitOverrides;
    const { plan } = this.planFor(parent, e.market, u);
    const created = await this.apps.create(actor, `ent:${e.id}:${u.unitRef}`, { orgRef: `${e.parentOrgRef}:${u.unitRef}`, market: e.market, verticals: u.verticals, organizationType: o.organizationType, operatingMode: o.operatingMode });
    const appId = created.application.applicationId as string;
    await this.prisma.enterpriseUnit.update({ where: { id: u.id }, data: { applicationId: appId, status: 'APPLICATION_CREATED', errorCode: null, attempts: { increment: 1 } } });
    const reused = plan.filter((p) => p.reuse);
    const child = await this.apps.get(appId);
    const kindOf = new Map(child.tasks.map((t) => [t.taskKey, t.kind]));
    // documents before credentials: a credential task waits for the documents that evidence it
    reused.sort((a, b) => (kindOf.get(a.taskKey) === 'DOCUMENT' ? 0 : 1) - (kindOf.get(b.taskKey) === 'DOCUMENT' ? 0 : 1));
    for (const p of reused) {
      const t = child.tasks.find((x) => x.taskKey === p.taskKey);
      if (!t || t.status === 'VERIFIED') continue;
      if (t.status === 'REQUIRED') await this.apps.attachEvidence(actor, appId, p.taskKey, `inherited:${e.parentApplicationId}:${p.taskKey}:${p.parentEvidenceRef}`.slice(0, 200), `ent:${e.id}:${u.unitRef}:${p.taskKey}:ev`);
      await this.apps.decideTask(actor, appId, p.taskKey, 'VERIFIED', p.expiresOn, `ent:${e.id}:${u.unitRef}:${p.taskKey}:verify`);
    }
    const now = await this.apps.get(appId);
    if (now.status === 'DRAFT' || now.status === 'AWAITING_SUBMISSION') await this.apps.submit(actor, appId, `ent:${e.id}:${u.unitRef}:submit`);
    await this.prisma.enterpriseUnit.update({ where: { id: u.id }, data: { status: 'SUBMITTED', inherited: reused.map((p) => ({ taskKey: p.taskKey, basis: p.basis, from: e.parentApplicationId })) as unknown as Prisma.InputJsonValue } });
  }

  /** Bulk provisioning: every unit whose application reached PROVISIONING is provisioned; each unit's result is reported, a failure does not stop the others. */
  async provisionReady(actor: string, id: string) {
    await this.ent(id);
    const units = await this.prisma.enterpriseUnit.findMany({ where: { enterpriseId: id, applicationId: { not: null } }, orderBy: { unitRef: 'asc' } });
    const results: Array<{ unitRef: string; applicationId: string; status: string; code?: string }> = [];
    for (const u of units) {
      const app = await this.prisma.providerApplication.findUnique({ where: { id: u.applicationId! }, select: { status: true } });
      if (app?.status !== 'PROVISIONING') { results.push({ unitRef: u.unitRef, applicationId: u.applicationId!, status: `SKIPPED:${app?.status ?? 'MISSING'}` }); continue; }
      try { const r = await this.provisioning.start(actor, u.applicationId!, { enterpriseId: id }); results.push({ unitRef: u.unitRef, applicationId: u.applicationId!, status: r.status }); }
      catch (x) { results.push({ unitRef: u.unitRef, applicationId: u.applicationId!, status: 'ERROR', code: x instanceof ApiError ? String((x.getResponse() as { code?: string }).code) : 'ERROR' }); }
    }
    await this.audit(actor, 'provisioned', id, { units: results.length, ok: results.filter((r) => r.status === 'SUCCEEDED').length });
    return { results };
  }
}
