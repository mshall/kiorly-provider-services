import { Injectable } from '@nestjs/common';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { checkException, checkSendable, evidenceHash, hashTerms, isEarlyApplication, isExpired, OFFER_FLAG, parseOfferInput, requestHash, sha256, termsInForce, type OfferStatus } from './commercial-offer-core';

type Tx = Parameters<Parameters<PrismaService['$transaction']>[0]>[0];
export interface Reply<T> { body: T; replay: boolean }
const ID = /^cof_[a-z0-9]{6,64}$/;
const EXC_ID = /^coe_[a-z0-9]{6,64}$/;
const KEY = /^[A-Za-z0-9._:-]{8,128}$/;

/**
 * ADR-212 rule 2: Kiorly proposes a versioned offer to ONE provider contract; the provider accepts or rejects it with evidence; only an ACCEPTED offer ever changes the terms.
 * Every write: flag gate (fail closed: an unregistered flag is OFF), advisory lock per contract BEFORE any read, optional Idempotency-Key replay, DB triggers as the second line.
 * No message is sent here (notification is the next PR, through the single communication layer); no price is written to any product.
 */
@Injectable()
export class CommercialOffersService {
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService) {}

  /** OFF unless the flag is DEFINED and ON: the evaluator answers ON for an unknown key, which must never switch a commercial feature on. */
  private async gate() {
    const r = await this.flags.evaluate(OFFER_FLAG, {});
    if (!(r.effective && r.reason === 'ON')) throw forbidden('FEATURE_DISABLED', 'Feature temporarily unavailable', { key: OFFER_FLAG, reason: r.reason });
  }
  private audit(tx: Tx, actor: string, action: string, id: string, meta: Record<string, unknown>) {
    return tx.auditLog.create({ data: { actor, action: `kiorly.commercial_offer.${action}`, resource: 'CommercialOffer', resourceId: id, metadata: meta as never } });
  }
  private lock(tx: Tx, name: string) { return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${name}))`; }
  private view(o: any, d?: any | null) {
    return {
      id: o.id, contractRef: o.contractRef, version: o.version, kind: o.kind, status: o.status as OfferStatus, terms: o.terms, termsHash: o.termsHash,
      effectiveFrom: o.effectiveFrom.toISOString(), renewalDate: o.renewalDate?.toISOString() ?? null, expiresAt: o.expiresAt?.toISOString() ?? null, earlyApplication: isEarlyApplication(o),
      supersedesId: o.supersedesId, createdBy: o.createdBy, createdAt: o.createdAt.toISOString(), sentAt: o.sentAt?.toISOString() ?? null, closedAt: o.closedAt?.toISOString() ?? null, closeReason: o.closeReason,
      decision: d ? { decision: d.decision, decidedBy: d.decidedBy, channel: d.channel, decidedAt: d.decidedAt.toISOString(), evidenceHash: d.evidenceHash } : null,
    };
  }
  /** Same key + same payload returns the first answer; same key + other payload is 409; a failed first attempt stores nothing (retry safe). */
  private async idem<T extends object>(tx: Tx, scope: string, key: string | undefined, payload: unknown, run: () => Promise<T>): Promise<Reply<T>> {
    if (key === undefined) return { body: await run(), replay: false };
    if (!KEY.test(key)) throw badRequest('INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must be 8-128 characters of letters, digits and ._:-');
    await this.lock(tx, `coidem:${scope}:${key}`);
    const hash = requestHash(payload);
    const hit = await tx.commercialOfferIdempotency.findUnique({ where: { scope_key: { scope, key } } });
    if (hit) {
      if (hit.requestHash !== hash) throw conflict('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used with a different request');
      return { body: hit.response as T, replay: true };
    }
    const body = await run();
    await tx.commercialOfferIdempotency.create({ data: { scope, key, requestHash: hash, response: JSON.parse(JSON.stringify(body)) } });
    return { body, replay: false };
  }
  private async load(tx: Tx, id: string) {
    if (!ID.test(id)) throw badRequest('INVALID_ID', 'Invalid identifier');
    const o = await tx.commercialOffer.findUnique({ where: { id } });
    if (!o) throw notFound('OFFER_NOT_FOUND', 'No such offer');
    return o;
  }
  private async lockOffer(tx: Tx, id: string) {
    if (!ID.test(id)) throw badRequest('INVALID_ID', 'Invalid identifier');
    const pre = await tx.commercialOffer.findUnique({ where: { id }, select: { contractRef: true } });
    if (!pre) throw notFound('OFFER_NOT_FOUND', 'No such offer');
    await this.lock(tx, `cocontract:${pre.contractRef}`); // lock first, then read the row again
    return this.load(tx, id);
  }

  // ───────────── Kiorly side ─────────────

  /** Creates the next version of a contract's offers as a DRAFT. Versions are assigned under the contract lock, so two parallel creates never share a number. */
  async create(u: AuthUser, body: unknown, key?: string): Promise<Reply<ReturnType<CommercialOffersService['view']>>> {
    await this.gate();
    const input = parseOfferInput(body);
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `cocontract:${input.contractRef}`);
      return this.idem(tx, `create:${input.contractRef}`, key, body, async () => {
        const last = await tx.commercialOffer.findFirst({ where: { contractRef: input.contractRef }, orderBy: { version: 'desc' } });
        if (!last) throw conflict('NO_BASELINE', 'The contract has no accepted baseline terms yet: record the baseline first', { contractRef: input.contractRef });
        if (last.counterpartySub !== input.counterpartySub) throw conflict('COUNTERPARTY_MISMATCH', 'The offer must go to the contract counterparty');
        const o = await tx.commercialOffer.create({ data: { id: newId('cof'), contractRef: input.contractRef, version: last.version + 1, kind: input.kind, counterpartySub: input.counterpartySub, terms: input.terms as never, termsHash: hashTerms(input.kind, input.effectiveFrom, input.renewalDate, input.terms), effectiveFrom: input.effectiveFrom, renewalDate: input.renewalDate, expiresAt: input.expiresAt, createdBy: u.sub } });
        await this.audit(tx, u.sub, 'created', o.id, { contractRef: o.contractRef, version: o.version, termsHash: o.termsHash });
        return this.view(o);
      });
    });
  }

  /** Implicit "accepted baseline offer v1" for a contract's CURRENT terms (ADR-212): no behaviour change, idempotent per contract. */
  async ensureBaseline(u: AuthUser, body: { contractRef?: unknown; counterpartySub?: unknown; terms?: unknown; effectiveFrom?: unknown }) {
    await this.gate();
    const contractRef = typeof body.contractRef === 'string' ? body.contractRef.trim() : ''; const sub = typeof body.counterpartySub === 'string' ? body.counterpartySub.trim() : '';
    if (contractRef.length < 3 || !sub || !body.terms || typeof body.terms !== 'object') throw badRequest('INVALID_OFFER', 'contractRef, counterpartySub and terms are required');
    const effectiveFrom = new Date(String(body.effectiveFrom)); if (Number.isNaN(effectiveFrom.getTime())) throw badRequest('INVALID_OFFER', 'effectiveFrom is required');
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `cocontract:${contractRef}`);
      const hit = await tx.commercialOffer.findUnique({ where: { contractRef_version: { contractRef, version: 1 } } });
      if (hit) return { body: this.view(hit), replay: true };
      const now = new Date();
      const o = await tx.commercialOffer.create({ data: { id: newId('cof'), contractRef, version: 1, kind: 'BASELINE', status: 'ACCEPTED', counterpartySub: sub, terms: body.terms as never, termsHash: hashTerms('BASELINE', effectiveFrom, null, body.terms as never), effectiveFrom, createdBy: u.sub, sentBy: u.sub, sentAt: now, closedAt: now, closeReason: 'baseline' } });
      const d = await tx.commercialOfferDecision.create({ data: { id: newId('cod'), offerId: o.id, decision: 'ACCEPT', decidedBy: u.sub, channel: 'BASELINE_BACKFILL', termsHash: o.termsHash, evidenceHash: evidenceHash({ offerId: o.id, version: 1, termsHash: o.termsHash, decision: 'ACCEPT', decidedBy: u.sub, channel: 'BASELINE_BACKFILL', sessionHash: null, decidedAt: now }), decidedAt: now } });
      await this.audit(tx, u.sub, 'baseline', o.id, { contractRef });
      return { body: this.view(o, d), replay: false };
    });
  }

  /** DRAFT to SENT. A newer offer for the same contract supersedes an older SENT one (that one is WITHDRAWN with a reason, never edited). */
  async send(u: AuthUser, id: string, key?: string) {
    await this.gate();
    return this.prisma.$transaction(async (tx) => {
      const cur = await this.lockOffer(tx, id);
      return this.idem(tx, `send:${id}`, key, { id }, async () => {
        if (cur.status === 'SENT') return this.view(cur); // retry of a send that already happened
        if (cur.status !== 'DRAFT') throw conflict('OFFER_NOT_DRAFT', `A ${cur.status} offer cannot be sent`);
        const now = new Date();
        checkSendable(cur, now);
        const open = await tx.commercialOffer.findFirst({ where: { contractRef: cur.contractRef, status: 'SENT' } });
        if (open) {
          if (open.version > cur.version) throw conflict('NEWER_OFFER_OPEN', 'A newer offer is already open for this contract');
          await tx.commercialOffer.update({ where: { id: open.id }, data: { status: 'WITHDRAWN', closedAt: now, closeReason: `superseded by v${cur.version}` } });
          await this.audit(tx, u.sub, 'superseded', open.id, { by: cur.id });
        }
        const newer = await tx.commercialOffer.findFirst({ where: { contractRef: cur.contractRef, version: { gt: cur.version }, status: { not: 'DRAFT' } }, orderBy: { version: 'desc' }, select: { version: true, status: true } });
        if (newer) throw conflict('STALE_DRAFT_VERSION', `A newer version (v${newer.version}, ${newer.status}) already exists for this contract; this older draft cannot be sent. Withdraw it and create a new version`, { draftVersion: cur.version, newerVersion: newer.version });
        const o = await tx.commercialOffer.update({ where: { id }, data: { status: 'SENT', sentBy: u.sub, sentAt: now, supersedesId: undefined } });
        await this.audit(tx, u.sub, 'sent', id, { effectiveFrom: o.effectiveFrom.toISOString(), expiresAt: o.expiresAt?.toISOString() });
        return this.view(o);
      });
    });
  }

  async withdraw(u: AuthUser, id: string, reason: unknown, key?: string) {
    await this.gate();
    const why = typeof reason === 'string' && reason.trim().length >= 5 ? reason.trim().slice(0, 500) : null;
    if (!why) throw badRequest('REASON_REQUIRED', 'A reason of at least 5 characters is required');
    return this.prisma.$transaction(async (tx) => {
      const cur = await this.lockOffer(tx, id);
      return this.idem(tx, `withdraw:${id}`, key, { id, reason: why }, async () => {
        if (cur.status === 'WITHDRAWN') return this.view(cur);
        if (cur.status !== 'DRAFT' && cur.status !== 'SENT') throw conflict('OFFER_CLOSED', `A ${cur.status} offer cannot be withdrawn`);
        const o = await tx.commercialOffer.update({ where: { id }, data: { status: 'WITHDRAWN', closedAt: new Date(), closeReason: why } });
        await this.audit(tx, u.sub, 'withdrawn', id, { reason: why });
        return this.view(o);
      });
    });
  }

  /** Marks every SENT offer past its expiry as EXPIRED (a job or any read may call it). The accepted terms are untouched. */
  async expireDue(now = new Date()): Promise<{ expired: number }> {
    await this.gate();
    const due = await this.prisma.commercialOffer.findMany({ where: { status: 'SENT', expiresAt: { lte: now } }, select: { id: true } });
    let n = 0;
    for (const { id } of due) n += await this.prisma.$transaction(async (tx) => {
      const cur = await this.lockOffer(tx, id);
      if (!isExpired(cur, now)) return 0;
      await tx.commercialOffer.update({ where: { id }, data: { status: 'EXPIRED', closedAt: now, closeReason: 'expired undecided' } });
      await this.audit(tx, 'system', 'expired', id, {});
      return 1;
    });
    return { expired: n };
  }

  // ───────────── provider side ─────────────

  /** Accept or reject as the named counterparty. One decision per offer; the same decision again is a replay, the opposite decision is 409. */
  async decide(u: AuthUser, id: string, decision: 'ACCEPT' | 'REJECT', ctx: { channel?: 'PORTAL' | 'SIGNED_API'; sessionId?: string; note?: unknown }, key?: string) {
    await this.gate();
    return this.prisma.$transaction(async (tx) => {
      const cur = await this.lockOffer(tx, id);
      if (cur.counterpartySub !== u.sub) throw forbidden('OFFER_FORBIDDEN', 'Only the provider the offer was sent to may decide it'); // 403 before any state is revealed
      if (isExpired(cur, new Date())) { // an undecided offer past its expiry becomes EXPIRED; this write must commit although the call answers 409
        await tx.commercialOffer.update({ where: { id }, data: { status: 'EXPIRED', closedAt: new Date(), closeReason: 'expired undecided' } });
        await this.audit(tx, 'system', 'expired', id, {});
        return { expired: true } as const;
      }
      return this.idem(tx, `decide:${id}`, key, { id, decision }, async () => {
        const prior = await tx.commercialOfferDecision.findUnique({ where: { offerId: id } });
        if (prior) {
          if (prior.decision === decision && prior.decidedBy === u.sub) return this.view(cur, prior); // natural replay (a retry without a key)
          throw conflict('OFFER_ALREADY_DECIDED', `The offer was already ${cur.status}`);
        }
        const now = new Date();
        if (cur.status !== 'SENT') throw conflict('OFFER_NOT_OPEN', `A ${cur.status} offer cannot be decided`);
        const channel = ctx.channel ?? 'PORTAL';
        const sessionHash = ctx.sessionId ? sha256(`${u.sub}:${ctx.sessionId}`) : null;
        const d = await tx.commercialOfferDecision.create({ data: { id: newId('cod'), offerId: id, decision, decidedBy: u.sub, channel, sessionHash, termsHash: cur.termsHash, evidenceHash: evidenceHash({ offerId: id, version: cur.version, termsHash: cur.termsHash, decision, decidedBy: u.sub, channel, sessionHash, decidedAt: now }), note: typeof ctx.note === 'string' ? ctx.note.slice(0, 500) : null, decidedAt: now } });
        const o = await tx.commercialOffer.update({ where: { id }, data: { status: decision === 'ACCEPT' ? 'ACCEPTED' : 'REJECTED', closedAt: now, closeReason: decision === 'ACCEPT' ? 'accepted' : 'rejected' } });
        await this.audit(tx, u.sub, decision === 'ACCEPT' ? 'accepted' : 'rejected', id, { version: cur.version, termsHash: cur.termsHash, evidenceHash: d.evidenceHash, channel, earlyApplication: isEarlyApplication(cur) });
        return this.view(o, d);
      });
    }).then((r) => {
      if ('expired' in r) throw conflict('OFFER_EXPIRED', 'The offer expired before it was decided; the current terms stay');
      return r;
    });
  }

  // ───────────── audited admin exceptions ─────────────

  /** Step 1: an admin asks to record the provider's acceptance on its behalf (written consent reference required). Nothing changes yet. */
  async requestException(u: AuthUser, id: string, body: { reason?: unknown; evidenceRef?: unknown; expiresAt?: unknown }, key?: string) {
    await this.gate();
    const x = checkException(body, new Date());
    return this.prisma.$transaction(async (tx) => {
      const cur = await this.lockOffer(tx, id);
      return this.idem(tx, `exc-request:${id}`, key, { id, ...body }, async () => {
        if (cur.status !== 'SENT') throw conflict('OFFER_NOT_OPEN', `A ${cur.status} offer cannot take an exception`);
        const e = await tx.commercialOfferException.create({ data: { id: newId('coe'), offerId: id, requestedBy: u.sub, reason: x.reason, evidenceRef: x.evidenceRef, expiresAt: x.expiresAt } });
        await this.audit(tx, u.sub, 'exception_requested', id, { exceptionId: e.id, evidenceRef: e.evidenceRef });
        return { id: e.id, offerId: id, status: 'PENDING_SECOND_APPROVER', expiresAt: e.expiresAt.toISOString() };
      });
    });
  }
  /** Step 2: a DIFFERENT person approves. Step 3 (`adminAccept`) is the requester using it, once, before it expires. */
  async approveException(u: AuthUser, exceptionId: string) {
    await this.gate();
    if (!EXC_ID.test(exceptionId)) throw badRequest('INVALID_ID', 'Invalid identifier');
    return this.prisma.$transaction(async (tx) => {
      const e0 = await tx.commercialOfferException.findUnique({ where: { id: exceptionId } });
      if (!e0) throw notFound('EXCEPTION_NOT_FOUND', 'No such exception');
      await this.lockOffer(tx, e0.offerId);
      const e = await tx.commercialOfferException.findUniqueOrThrow({ where: { id: exceptionId } });
      if (e.requestedBy === u.sub) throw forbidden('TWO_PERSON_RULE', 'A different person approves an exception');
      if (e.secondApprover) { if (e.secondApprover === u.sub) return { id: e.id, status: 'APPROVED', replay: true }; throw conflict('EXCEPTION_ALREADY_APPROVED', 'Already approved by someone else'); }
      if (e.expiresAt.getTime() <= Date.now()) throw conflict('EXCEPTION_EXPIRED', 'The exception has expired');
      await tx.commercialOfferException.update({ where: { id: e.id }, data: { secondApprover: u.sub, approvedAt: new Date() } });
      await this.audit(tx, u.sub, 'exception_approved', e.offerId, { exceptionId: e.id });
      return { id: e.id, status: 'APPROVED', replay: false };
    });
  }
  async adminAccept(u: AuthUser, id: string, exceptionId: string) {
    await this.gate();
    if (!EXC_ID.test(exceptionId)) throw badRequest('INVALID_ID', 'Invalid identifier');
    return this.prisma.$transaction(async (tx) => {
      const cur = await this.lockOffer(tx, id);
      const e = await tx.commercialOfferException.findUnique({ where: { id: exceptionId } });
      if (!e || e.offerId !== id) throw notFound('EXCEPTION_NOT_FOUND', 'No such exception for this offer');
      if (e.requestedBy !== u.sub) throw forbidden('OFFER_FORBIDDEN', 'Only the requester uses the exception');
      if (!e.secondApprover) throw conflict('EXCEPTION_NOT_APPROVED', 'A second person has not approved yet');
      if (e.usedAt) throw conflict('EXCEPTION_USED', 'An exception is used once');
      const now = new Date();
      if (e.expiresAt.getTime() <= now.getTime()) throw conflict('EXCEPTION_EXPIRED', 'The exception has expired');
      if (cur.status !== 'SENT') throw conflict('OFFER_NOT_OPEN', `A ${cur.status} offer cannot be decided`);
      if (isExpired(cur, now)) throw conflict('OFFER_EXPIRED', 'The offer expired; an exception does not revive it');
      await tx.commercialOfferException.update({ where: { id: e.id }, data: { usedAt: now } });
      const d = await tx.commercialOfferDecision.create({ data: { id: newId('cod'), offerId: id, decision: 'ACCEPT', decidedBy: u.sub, channel: 'ADMIN_EXCEPTION', exceptionId: e.id, termsHash: cur.termsHash, evidenceHash: evidenceHash({ offerId: id, version: cur.version, termsHash: cur.termsHash, decision: 'ACCEPT', decidedBy: u.sub, channel: 'ADMIN_EXCEPTION', sessionHash: null, decidedAt: now }), note: e.evidenceRef, decidedAt: now } });
      const o = await tx.commercialOffer.update({ where: { id }, data: { status: 'ACCEPTED', closedAt: now, closeReason: 'accepted by admin exception' } });
      await this.audit(tx, u.sub, 'accepted_by_exception', id, { exceptionId: e.id, secondApprover: e.secondApprover, evidenceRef: e.evidenceRef });
      return this.view(o, d);
    });
  }

  // ───────────── reads ─────────────

  async list(contractRef?: string, sub?: string) {
    await this.gate();
    const rows = await this.prisma.commercialOffer.findMany({ where: { ...(contractRef ? { contractRef } : {}), ...(sub ? { counterpartySub: sub } : {}) }, orderBy: [{ contractRef: 'asc' }, { version: 'asc' }], take: 500 });
    const ds = await this.prisma.commercialOfferDecision.findMany({ where: { offerId: { in: rows.map((r) => r.id) } } });
    return rows.map((r) => this.view(r, ds.find((d) => d.offerId === r.id)));
  }
  /** What binds the contract right now: the latest ACCEPTED offer in force, never a pending or rejected one. */
  async inForce(contractRef: string, at = new Date()) {
    await this.gate();
    if (typeof contractRef !== 'string' || contractRef.trim().length < 3) throw badRequest('INVALID_OFFER', 'contractRef is required');
    const rows = await this.prisma.commercialOffer.findMany({ where: { contractRef: contractRef.trim(), status: 'ACCEPTED' } });
    const o = termsInForce(rows.map((r) => ({ ...r, status: r.status as OfferStatus })), at);
    return { contractRef, at: at.toISOString(), offer: o ? this.view(o) : null };
  }
}
