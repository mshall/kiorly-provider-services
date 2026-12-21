import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { cfg } from '@kiorly/platform/common/config';
import { createHash, randomUUID } from 'node:crypto';
import { providerOnboarding, providerOnboardingWorkflow } from '@kiorly/engines';
import { badRequest, conflict, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { liftListings, restrictListings } from '../catalog/catalog-public';
import { emitInternalEvent, emitInternalEventSafe } from '@kiorly/platform/outbox/outbox-public';
import { Prisma } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PrismaOnboardingStore, verticalsKey } from './provider-applications.store';
import { isProductionLikeEnv } from './deployment-env';
import { APPLICANT_REJECTION_REASONS, applicantRejectionNote, isApplicantRejectionReason } from './provider-rejection';

type Rec = providerOnboardingWorkflow.OnboardingRecord;
type Vertical = providerOnboarding.VerticalKind;
const VERTICALS: Vertical[] = ['CLINIC', 'NURSE', 'PHYSIO', 'PHARMACY', 'LAB', 'RADIOLOGY', 'DENTAL'];
const GATE_NAMES: Record<keyof providerOnboarding.ActivationGates, string> = {
  softwareSubscription: 'SOFTWARE_SUBSCRIPTION', marketplaceParticipation: 'MARKETPLACE_PARTICIPATION', paymentAcceptance: 'PAYMENT_ACCEPTANCE', payoutEligibility: 'PAYOUT_ELIGIBILITY', regulatedClinical: 'REGULATED_CLINICAL',
};

class OpenApplicationExists extends Error {}

/** Who acts: OPS (console), PARTNER (the applicant through the portal, OB-14), SYSTEM (sweeps). Carried into the lifecycle events. */
export type ActorType = 'OPS' | 'PARTNER' | 'SYSTEM';

export interface CreateApplicationInput { orgRef?: unknown; market?: unknown; verticals?: unknown; organizationType?: unknown; operatingMode?: unknown; partnerConnectionId?: unknown }

/**
 * Verification mode of this deployment. pilot and prod verify by a PERSON on real documents (PRODUCTION); every other environment is FIXTURE, so a test or
 * demo application can never open a regulated or marketplace gate (mock verification never approves a real provider).
 */
export const deploymentVerificationMode = (): providerOnboarding.VerificationMode => (isProductionLikeEnv() ? 'PRODUCTION' : 'FIXTURE');

/**
 * OB-09: durable provider applications on the @kiorly/engines onboarding workflow (contracts 1.72.0 ProviderApplication, the provider-onboarding OpenAPI document).
 * Creation is idempotent per Idempotency-Key (same body replays, another body is 409) and one OPEN application per organisation, market and vertical set
 * exists (partial unique index). Every change goes through the engine (apply / dispatch with compare-and-set), is audited, and a status change emits
 * ProviderApplicationStatusChanged with correlationId = the application and causationId = the command key (no PHI).
 */
@Injectable()
export class ProviderApplicationsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('provider-applications');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService) {}
  onModuleInit() { if (cfg().jobsEnabled) { this.timer = setInterval(() => void this.sweepExpiredCredentials().catch((e) => this.log.warn(`credential sweep: ${(e as Error).message}`)), 60 * 60_000); this.timer.unref(); } }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private packOf(r: Pick<Rec, 'countryCode' | 'verticals' | 'organizationType' | 'operatingMode' | 'orgRef'>) {
    return providerOnboarding.resolvePolicy({ country: r.countryCode, verticals: r.verticals, organizationType: r.organizationType, operatingMode: r.operatingMode, orgRef: r.orgRef });
  }
  private workflow(meta?: { createdBy?: string }) { return new providerOnboardingWorkflow.OnboardingWorkflow(new PrismaOnboardingStore(this.prisma, meta), (r) => this.packOf(r)); }
  private audit(actor: string, action: string, id: string, metadata: Record<string, unknown> = {}) {
    return this.prisma.auditLog.create({ data: { actor, action: `provider_application.${action}`, resource: 'ProviderApplication', resourceId: id, metadata: metadata as Prisma.InputJsonValue } }).catch(() => undefined);
  }

  async create(actor: string, idempotencyKey: string | undefined, b: CreateApplicationInput, actorType: ActorType = 'OPS') {
    const key = String(idempotencyKey ?? '').trim();
    if (key.length < 8 || key.length > 128) throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (8 to 128 characters)');
    const orgRef = typeof b.orgRef === 'string' ? b.orgRef.trim() : '';
    if (!/^[A-Za-z0-9_.:-]{2,128}$/.test(orgRef)) throw badRequest('INVALID_ORG_REF', 'orgRef is required');
    const market = typeof b.market === 'string' ? b.market.trim().toUpperCase() : '';
    const verticals = Array.isArray(b.verticals) ? [...new Set(b.verticals.map(String))] : [];
    if (!verticals.length || verticals.some((v) => !VERTICALS.includes(v as Vertical))) throw badRequest('INVALID_VERTICALS', `verticals: one or more of ${VERTICALS.join(', ')}`);
    const organizationType = String(b.organizationType ?? '');
    const operatingMode = String(b.operatingMode ?? ''); // the engine validates the value (KIORLY_* spellings only)
    const partnerConnectionId = typeof b.partnerConnectionId === 'string' && b.partnerConnectionId.trim() ? b.partnerConnectionId.trim() : null;
    const bodyHash = createHash('sha256').update(JSON.stringify([orgRef, market, [...verticals].sort(), organizationType, operatingMode, partnerConnectionId])).digest('hex');

    const prior = await this.prisma.providerApplicationRequest.findUnique({ where: { idempotencyKey: key } });
    if (prior) return this.replay(prior, bodyHash);

    if (partnerConnectionId) await this.assertLinkable(partnerConnectionId, orgRef, verticals);
    let pack: ReturnType<typeof providerOnboarding.resolvePolicy>;
    try { pack = providerOnboarding.resolvePolicy({ country: market, verticals: verticals as Vertical[], organizationType: organizationType as never, operatingMode: operatingMode as never, orgRef }); }
    catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'UNKNOWN_MARKET') throw unprocessable('MARKET_NOT_SUPPORTED', 'There is no onboarding policy for this market yet', { market });
      if (code?.startsWith('UNSUPPORTED_')) throw badRequest(code, (e as Error).message);
      throw e;
    }
    const id = newId('pap'); const at = new Date().toISOString();
    const record = providerOnboardingWorkflow.createRecord({ applicationId: id, orgRef, countryCode: market, verticals: verticals as Vertical[], organizationType: organizationType as never, operatingMode: operatingMode as never, verificationMode: deploymentVerificationMode(), at, by: actor }, pack);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.providerApplicationRequest.create({ data: { idempotencyKey: key, bodyHash, applicationId: id, createdBy: actor } });
        // false = the insert hit a unique index: the open-application index (one OPEN application per organisation, market and vertical set); the request row rolls back with it
        if (!(await new PrismaOnboardingStore(tx, { createdBy: actor, partnerConnectionId }).save(record, -1))) throw new OpenApplicationExists();
        // created in the same transaction as its event: an event that fails its contract rolls the creation back (never a silent change)
        if (!(await emitStatus(tx, record, null, key, actorType, actor, true))) throw new Error('ProviderApplicationStatusChanged failed its contract; the application was not created');
      });
    } catch (e) {
      if (e instanceof OpenApplicationExists || (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) {
        const again = await this.prisma.providerApplicationRequest.findUnique({ where: { idempotencyKey: key } });
        if (again) return this.replay(again, bodyHash); // the same key raced us: answer what the winner stored
        const open = await this.prisma.providerApplication.findFirst({ where: { orgRef, countryCode: market, verticalsKey: verticalsKey(verticals), status: { notIn: ['ACTIVATED', 'REJECTED', 'WITHDRAWN', 'EXPIRED', 'SUSPENDED'] } }, select: { id: true } });
        throw conflict('APPLICATION_ALREADY_OPEN', 'This organisation already has an open application for these services in this market', { applicationId: open?.id ?? null });
      }
      throw e;
    }
    await this.audit(actor, 'created', id, { market, verticals, organizationType, operatingMode, verificationMode: record.verificationMode });
    return { application: this.view(record), replay: false };
  }

  private async replay(prior: { bodyHash: string; applicationId: string }, bodyHash: string) {
    if (prior.bodyHash !== bodyHash) throw conflict('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used for a different request');
    return { application: this.view(await this.record(prior.applicationId)), replay: true };
  }

  private async record(id: string): Promise<Rec> {
    const r = await this.prisma.providerApplication.findUnique({ where: { id } });
    if (!r) throw notFound('APPLICATION_NOT_FOUND', 'Provider application not found');
    return r.record as unknown as Rec;
  }

  async get(id: string) { return this.view(await this.record(id)); }

  async list(q: { status?: string; orgRef?: string }) {
    const rows = await this.prisma.providerApplication.findMany({ where: { ...(q.status ? { status: q.status } : {}), ...(q.orgRef ? { orgRef: q.orgRef } : {}) }, orderBy: { updatedAt: 'desc' }, take: 200 });
    return rows.map((r) => this.view(r.record as unknown as Rec));
  }

  /** Runs one engine command with compare-and-set; maps engine refusals to 409 with the engine's code; emits the lifecycle events. */
  async command(actor: string, id: string, command: providerOnboardingWorkflow.Command, idempotencyKey?: string, actorType: ActorType = actor === 'system' ? 'SYSTEM' : 'OPS') {
    const before = await this.record(id);
    const key = idempotencyKey?.trim() || `${actor}:${randomUUID()}`;
    let after: Rec;
    try { after = await this.workflow().dispatch(id, { idempotencyKey: key, at: new Date().toISOString(), by: actor, command }, 25); } // compare-and-set: a busy application (parallel uploads) retries more than the default
    catch (e) {
      if (e instanceof providerOnboardingWorkflow.WorkflowError) throw conflict(e.code, e.message, e.details);
      throw e;
    }
    if (after.status !== before.status) await emitStatus(this.prisma, after, before.status, key, actorType, actor);
    // OB-18: a lapsed credential restricts ONLY the capabilities it backs (per service), never the whole provider, and nothing re-activates by itself
    const actorRef = { type: actorType, ref: actor };
    const lapsed = Object.values(after.tasks).filter((t) => ['EXPIRED', 'REVOKED'].includes(t.status) && before.tasks[t.key]?.status === 'VERIFIED');
    for (const t of lapsed) await emitInternalEventSafe(this.prisma, { type: 'ProviderCredentialStatusChanged', aggregateType: 'ProviderCredential', aggregateId: `${id}:${t.key}`, dedupeKey: `${id}:${t.key}:${t.status}:${after.revision}`,
      data: { evidenceId: `${id}:${t.key}`, subjectType: 'LEGAL_ENTITY', subjectRef: after.orgRef, orgRef: after.orgRef, product: 'KIORLY', credentialKind: credentialKindOf(t.key), status: t.status, ...(t.expiresOn ? { validUntil: t.expiresOn } : {}), verificationSource: 'HUMAN', at: new Date().toISOString(), eventVersion: 1, correlationId: id, causationId: key, actor: actorRef } });
    for (const cap of after.restrictedCapabilities.filter((c) => !before.restrictedCapabilities.includes(c))) await emitInternalEventSafe(this.prisma, { type: 'ProviderActivationChanged', aggregateType: 'ProviderActivation', aggregateId: id, dedupeKey: `${id}:restrict:${cap}:${after.revision}`,
      data: { applicationId: id, scope: { level: 'SERVICE', ref: cap }, gate: cap.startsWith('marketplace.') ? 'MARKETPLACE_PARTICIPATION' : 'REGULATED_CLINICAL', state: 'RESTRICTED', reasonCodes: [lapsed.some((t) => t.status === 'REVOKED') ? 'CREDENTIAL_REVOKED' : 'CREDENTIAL_EXPIRED'], at: new Date().toISOString(), eventVersion: 1, correlationId: id, causationId: key, actor: actorRef } });
    // OB-18 listing: the catalogue hides the organisation's listings while `marketplace.listing` is restricted, and shows them again only when the engine
    // lifts the restriction because a PERSON verified the credential again (never by itself)
    const listing = 'marketplace.listing';
    if (after.restrictedCapabilities.includes(listing) && !before.restrictedCapabilities.includes(listing)) await restrictListings(this.prisma, { orgRef: after.orgRef, reasonCode: lapsed.some((t) => t.status === 'REVOKED') ? 'CREDENTIAL_REVOKED' : 'CREDENTIAL_EXPIRED', applicationId: id });
    if (before.restrictedCapabilities.includes(listing) && !after.restrictedCapabilities.includes(listing)) {
      await liftListings(this.prisma, { orgRef: after.orgRef, by: actor });
      await emitInternalEventSafe(this.prisma, { type: 'ProviderActivationChanged', aggregateType: 'ProviderActivation', aggregateId: id, dedupeKey: `${id}:lift:${listing}:${after.revision}`,
        data: { applicationId: id, scope: { level: 'SERVICE', ref: listing }, gate: 'MARKETPLACE_PARTICIPATION', state: 'ACTIVE', reasonCodes: ['CREDENTIAL_REVERIFIED'], at: new Date().toISOString(), eventVersion: 1, correlationId: id, causationId: key, actor: actorRef } });
    }
    if (after.revision !== before.revision) await this.audit(actor, `command.${command.type.toLowerCase()}`, id, { from: before.status, to: after.status, ...(command.type === 'TASK' ? { taskKey: command.taskKey, taskTo: command.to } : {}) });
    return this.view(after);
  }

  submit(actor: string, id: string, key?: string, actorType?: ActorType) { return this.command(actor, id, { type: 'TRANSITION', to: 'SUBMITTED' }, key, actorType); }
  /**
   * D-67: reject an application with an applicant-facing, public-safe reason code. Internal notes, ops queue names and
   * risk signals cannot be passed: anything outside the public vocabulary is refused (400 INVALID_REJECTION_REASON) and
   * the engine still decides whether the transition is legal. The code is persisted as a strict v1 token in the engine
   * history note; the applicant portal decodes only that token and never echoes the raw note or the risk record.
   */
  async rejectApplication(actor: string, id: string, reasonCode: string, key?: string) {
    if (!isApplicantRejectionReason(reasonCode)) throw badRequest('INVALID_REJECTION_REASON', `reasonCode: one of ${APPLICANT_REJECTION_REASONS.join(', ')}`);
    return this.command(actor, id, { type: 'TRANSITION', to: 'REJECTED', reason: applicantRejectionNote(reasonCode) }, key);
  }
  attachEvidence(actor: string, id: string, taskKey: string, evidenceRef: string, key?: string, actorType?: ActorType) {
    if (!evidenceRef?.trim()) throw badRequest('EVIDENCE_REQUIRED', 'evidenceRef is required');
    return this.command(actor, id, { type: 'TASK', taskKey, to: 'SUBMITTED', evidenceRef: evidenceRef.trim().slice(0, 200) }, key, actorType);
  }
  /** A PERSON verifies (or rejects) a task; FIXTURE, OCR or AI can never mark a task VERIFIED for activation. */
  async decideTask(actor: string, id: string, taskKey: string, to: 'VERIFIED' | 'REJECTED' | 'UNVERIFIED', expiresOn?: string, key?: string) {
    // DEF-OB-02: a credential whose expiry date has already passed can never be recorded as current; it stays unmet
    if (expiresOn && (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn) || Number.isNaN(Date.parse(expiresOn)))) throw badRequest('INVALID_EXPIRY', 'expiresOn must be a date (YYYY-MM-DD)');
    if (to === 'VERIFIED' && expiresOn && expiresOn < new Date().toISOString().slice(0, 10)) throw unprocessable('EXPIRY_IN_PAST', 'This credential has already expired; it cannot be verified as current', { expiresOn });
    const k = key?.trim() || `${actor}:${randomUUID()}`;
    // the person's review starts the task's PROCESSING step when it has not started yet (SUBMITTED -> PROCESSING -> decision)
    if ((await this.record(id)).tasks[taskKey]?.status === 'SUBMITTED') await this.command(actor, id, { type: 'TASK', taskKey, to: 'PROCESSING', verifier: { kind: 'PERSON', ref: actor } }, `${k}:review`);
    return this.command(actor, id, { type: 'TASK', taskKey, to, verifier: { kind: 'PERSON', ref: actor }, ...(expiresOn ? { expiresOn } : {}) }, k);
  }

  /** OB-18: ops records that a verified credential was revoked or has expired (for example on a regulator notice). */
  lapseCredential(actor: string, id: string, taskKey: string, to: 'EXPIRED' | 'REVOKED', key?: string) { return this.command(actor, id, { type: 'CREDENTIAL_LAPSED', taskKey, to }, key); }

  /** OB-18 sweep: every VERIFIED credential task whose expiry date has passed lapses to EXPIRED (system actor). Returns how many lapsed. */
  async sweepExpiredCredentials(now = new Date()) {
    const today = now.toISOString().slice(0, 10); let n = 0;
    const rows = await this.prisma.providerApplication.findMany({ where: { status: { notIn: ['REJECTED', 'WITHDRAWN', 'EXPIRED'] } }, select: { id: true, record: true }, take: 2000 });
    for (const row of rows) {
      for (const t of Object.values((row.record as unknown as Rec).tasks)) {
        if (t.status === 'VERIFIED' && t.expiresOn && t.expiresOn < today) { await this.lapseCredential('system', row.id, t.key, 'EXPIRED', `sweep:${row.id}:${t.key}:${t.expiresOn}`).catch(() => undefined); n++; }
      }
    }
    return { lapsed: n };
  }

  /**
   * DEF-OB-04: a partner connection may back an application only when it exists, belongs to the same organisation, its kind is among the application's
   * verticals and no other application already holds it (a foreign or stray application could otherwise close that partner's go-live).
   */
  private async assertLinkable(partnerConnectionId: string, orgRef: string, verticals: readonly string[]) {
    const conn = await this.prisma.partnerConnection.findUnique({ where: { id: partnerConnectionId }, select: { orgRef: true, kind: true } });
    if (!conn) throw notFound('PARTNER_CONNECTION_NOT_FOUND', 'Connection request not found');
    if (conn.orgRef !== orgRef) throw conflict('ORGANISATION_MISMATCH', 'The connection belongs to another organisation');
    if (!verticals.includes(conn.kind)) throw conflict('CONNECTION_KIND_MISMATCH', 'The connection is for a service this application does not cover', { kind: conn.kind, verticals });
    const other = await this.prisma.providerApplication.findFirst({ where: { partnerConnectionId }, select: { id: true } });
    if (other) throw conflict('CONNECTION_ALREADY_ATTACHED', 'This connection is already attached to another application', { applicationId: other.id });
  }

  /**
   * OB-11 migration path (one way): attach an existing partner connection to an application so a legacy connection moves to gated go-live. Allowed once:
   * the application has no connection yet, the connection has no application, both belong to the same organisation, and nothing can detach it later.
   */
  async attachConnection(actor: string, id: string, partnerConnectionId: string) {
    const app = await this.prisma.providerApplication.findUnique({ where: { id } });
    if (!app) throw notFound('APPLICATION_NOT_FOUND', 'Provider application not found');
    if (app.partnerConnectionId) throw conflict(app.partnerConnectionId === partnerConnectionId ? 'ALREADY_ATTACHED' : 'APPLICATION_ALREADY_ATTACHED', 'This application is already attached to a connection', { partnerConnectionId: app.partnerConnectionId });
    await this.assertLinkable(partnerConnectionId, app.orgRef, (app.record as unknown as Rec).verticals);
    const r = await this.prisma.providerApplication.updateMany({ where: { id, partnerConnectionId: null }, data: { partnerConnectionId } });
    if (!r.count) throw conflict('APPLICATION_ALREADY_ATTACHED', 'This application was attached meanwhile');
    await this.audit(actor, 'connection_attached', id, { partnerConnectionId });
    return { applicationId: id, partnerConnectionId, attached: true };
  }

  /** OB-11: the activation decision of the newest application linked to a partner connection, or null when the connection has none (legacy path). */
  async activationForConnection(partnerConnectionId: string) {
    const a = await this.prisma.providerApplication.findFirst({ where: { partnerConnectionId }, orderBy: { createdAt: 'desc' }, select: { id: true } });
    return a ? this.activation(a.id) : null;
  }

  /** OB-11: the five gates for this application with the engine's reason codes (server side; products never decide activation themselves). */
  async activation(id: string) {
    const r = await this.record(id);
    const pack = this.packOf(r); const draft = providerOnboardingWorkflow.toDraft(r);
    const risk = providerOnboarding.assessRisk(draft, pack);
    const d = providerOnboarding.activationDecision(draft, risk, pack);
    const at = new Date().toISOString();
    return {
      applicationId: id, risk, unmetMandatory: d.unmetMandatory, restrictedCapabilities: r.restrictedCapabilities,
      gates: (Object.keys(GATE_NAMES) as Array<keyof providerOnboarding.ActivationGates>).map((g) => ({ gate: GATE_NAMES[g], scope: { level: 'ORGANISATION', ref: r.orgRef }, open: d.gates[g], blockedBy: d.reasons[g].map((x) => x.code), policyPackVersion: r.policyVersion, evaluatedAt: at })),
    };
  }

  /** Contract view (contracts 1.72.0 ProviderApplication): ids and codes only. */
  view(r: Rec) {
    return {
      applicationId: r.applicationId, orgRef: r.orgRef, market: r.countryCode, policyPackVersion: r.policyVersion, verticals: r.verticals, organizationType: r.organizationType, operatingMode: r.operatingMode,
      status: r.status, verificationMode: r.verificationMode, revision: r.revision,
      tasks: Object.values(r.tasks).map((t) => ({ taskKey: t.key, kind: t.kind, status: t.status, required: t.mandatory, evidenceRefs: t.evidenceRefs, verificationSource: t.verifiedBy?.kind === 'PERSON' ? 'HUMAN' : r.verificationMode, dependsOn: t.dependsOn, ...(t.expiresOn ? { expiresOn: t.expiresOn } : {}) })),
      riskSignals: r.riskSignals, restrictedCapabilities: r.restrictedCapabilities, createdAt: r.createdAt, updatedAt: r.lastActivityAt, expiresAt: r.expiresAt,
    };
  }
}

/** Contract credential kind of an engine task key (contracts 1.72.0 enum). */
function credentialKindOf(key: string): string {
  if (/syndicate/.test(key)) return 'SYNDICATE_REGISTRATION';
  if (/radiation/.test(key)) return 'RADIATION_SAFETY';
  if (/commercial/.test(key)) return 'COMMERCIAL_REGISTRATION';
  if (/facility|moh_facility|eda_pharmacy|pharmacy_licence|lab/.test(key)) return 'FACILITY_LICENCE';
  if (/licence|ems/.test(key)) return 'PROFESSIONAL_LICENCE';
  return 'OTHER';
}

/** DEF-OB-01: the composed version of a multi-layer policy can exceed the contract limit (255 since contracts 1.78.0); events carry it as is when it fits, else a stable hash. */
export const eventPolicyVersion = (v: string) => (v.length <= 255 ? v : `sha256:${createHash('sha256').update(v).digest('hex').slice(0, 32)}`);

function emitStatus(client: Parameters<typeof emitInternalEventSafe>[0], r: Rec, from: string | null, causationId: string, actorType: ActorType, actorRef: string, strict = false) {
  return (strict ? emitInternalEvent : emitInternalEventSafe)(client, { type: 'ProviderApplicationStatusChanged', aggregateType: 'ProviderApplication', aggregateId: r.applicationId, dedupeKey: `${r.applicationId}:${r.revision}:${r.status}`,
    data: { applicationId: r.applicationId, market: r.countryCode, verticals: r.verticals, ...(from ? { from } : {}), to: r.status, verificationMode: r.verificationMode, policyPackVersion: eventPolicyVersion(r.policyVersion), at: new Date().toISOString(),
      eventVersion: 1, correlationId: r.applicationId, causationId, actor: { type: actorType, ref: actorRef.slice(0, 128) } } });
}
