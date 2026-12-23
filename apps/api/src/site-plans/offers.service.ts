import { Injectable } from '@nestjs/common';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { allowed, liveOffers, overlaps, parseOfferInput, previewOffer, TRANSITIONS, type Offer, type OfferAction, type OfferEvent, type OfferStatus, type PublicOffer } from '@kiorly/platform/site-plans-lib/site-plans-lib-public';
import type { PublicPlansResponse } from '@kiorly/platform/site-plans-lib/site-plans-lib-public';

const KEY = 'offers';
const MAX_OFFERS = 500;
const ID = /^ofr_[a-z0-9]{6,64}$/;

interface Doc { offers: Offer[] }

/**
 * Configured offers with approval, preview, audit and rollback (Depth Master 09). The document lives in the site settings table under one key with an optimistic version, so two
 * people never overwrite each other. Every action is audited (`kiorly.offers.*`). Publishing an offer never touches a price or an existing subscription (see offers.ts).
 */
@Injectable()
export class OffersService {
  private cache?: { at: number; offers: Offer[] };
  constructor(private readonly prisma: PrismaService) {}

  private async load(): Promise<{ version: number; doc: Doc }> {
    const row = await this.prisma.sitePlanSetting.findUnique({ where: { key: KEY } });
    const v = row?.value as Partial<Doc> | undefined;
    return { version: row?.version ?? 0, doc: { offers: Array.isArray(v?.offers) ? (v!.offers as Offer[]) : [] } };
  }
  private async save(version: number, doc: Doc, actor: string): Promise<void> {
    if (doc.offers.length > MAX_OFFERS) throw badRequest('TOO_MANY_OFFERS', 'Too many offers: archive old ones first');
    if (version === 0) {
      try { await this.prisma.sitePlanSetting.create({ data: { key: KEY, value: doc as never, version: 1, updatedBy: actor } }); } catch (e) { if ((e as { code?: string }).code === 'P2002') throw conflict('OFFERS_STALE', 'Someone changed the offers first: reload and try again'); throw e; }
      this.cache = undefined; return;
    }
    const r = await this.prisma.sitePlanSetting.updateMany({ where: { key: KEY, version }, data: { value: doc as never, version: version + 1, updatedBy: actor } });
    if (!r.count) throw conflict('OFFERS_STALE', 'Someone changed the offers first: reload and try again');
    this.cache = undefined;
  }
  private need(u: AuthUser, action: OfferAction, o?: Offer) { if (!allowed(u.roles, action, o, u.sub)) throw forbidden('OFFER_FORBIDDEN', o && (action === 'approve' || action === 'reject') && (o.proposedBy === u.sub || o.createdBy === u.sub) ? 'A different publisher decides your proposal' : 'Your role may not do this'); }
  private find(doc: Doc, id: string): Offer { if (!ID.test(id)) throw badRequest('INVALID_ID', 'Invalid identifier'); const o = doc.offers.find((x) => x.id === id); if (!o) throw notFound('OFFER_NOT_FOUND', 'No such offer'); return o; }
  private move(o: Offer, to: OfferStatus) { if (!TRANSITIONS[o.status].includes(to)) throw conflict('OFFER_STATE', `An offer that is ${o.status} cannot become ${to}`); o.status = to; }
  private ev(o: Offer, u: AuthUser, action: OfferEvent['action'], note?: string, now = new Date()) { o.history.push({ at: now.toISOString(), actor: u.sub, action, ...(note ? { note: note.slice(0, 300) } : {}) }); }
  private async audit(u: AuthUser, action: string, id: string | undefined, meta: Record<string, unknown>) { await this.prisma.auditLog.create({ data: { actor: u.sub, action: `kiorly.offers.${action}`, resource: 'KiorlyOffers', resourceId: id, metadata: { outcome: 'OK', ...meta } as never } }).catch(() => undefined); }
  private async refuse(u: AuthUser, action: string, id: string | undefined, e: unknown): Promise<never> { await this.prisma.auditLog.create({ data: { actor: u.sub, action: `kiorly.offers.${action}`, resource: 'KiorlyOffers', resourceId: id, metadata: { outcome: 'REFUSED', code: (e as { code?: string }).code ?? 'ERROR' } as never } }).catch(() => undefined); throw e; }

  async list(u: AuthUser) { this.need(u, 'read'); const { version, doc } = await this.load(); return { version, offers: doc.offers }; }

  async create(u: AuthUser, body: unknown, now = new Date()) {
    try {
      this.need(u, 'draft'); const p = parseOfferInput(body); if (!p.ok) throw badRequest('INVALID_OFFER', 'The offer is not valid', { errors: p.errors });
      const { version, doc } = await this.load();
      const o: Offer = { id: `ofr_${newId('x').slice(2)}`, status: 'DRAFT', ...p.value, appliesTo: 'NEW_SUBSCRIPTIONS', proposedBy: null, decidedBy: null, createdBy: u.sub, createdAt: now.toISOString(), history: [] };
      this.ev(o, u, 'CREATED', undefined, now); doc.offers.push(o); await this.save(version, doc, u.sub); await this.audit(u, 'create', o.id, { kind: o.kind, value: o.value, scope: o.scope }); return o;
    } catch (e) { return this.refuse(u, 'create', undefined, e); }
  }

  async edit(u: AuthUser, id: string, body: unknown, now = new Date()) {
    try {
      this.need(u, 'draft'); const { version, doc } = await this.load(); const o = this.find(doc, id);
      if (o.status !== 'DRAFT') throw conflict('OFFER_STATE', 'Only a draft can be edited: withdraw it and start a new one');
      const p = parseOfferInput(body); if (!p.ok) throw badRequest('INVALID_OFFER', 'The offer is not valid', { errors: p.errors });
      Object.assign(o, p.value); this.ev(o, u, 'EDITED', undefined, now); await this.save(version, doc, u.sub); await this.audit(u, 'edit', id, {}); return o;
    } catch (e) { return this.refuse(u, 'edit', id, e); }
  }

  async submit(u: AuthUser, id: string, now = new Date()) {
    try {
      this.need(u, 'submit'); const { version, doc } = await this.load(); const o = this.find(doc, id);
      this.move(o, 'PENDING'); o.proposedBy = u.sub; this.ev(o, u, 'SUBMITTED', undefined, now); await this.save(version, doc, u.sub); await this.audit(u, 'submit', id, {}); return o;
    } catch (e) { return this.refuse(u, 'submit', id, e); }
  }

  async withdraw(u: AuthUser, id: string, now = new Date()) {
    try {
      this.need(u, 'withdraw'); const { version, doc } = await this.load(); const o = this.find(doc, id);
      this.move(o, 'WITHDRAWN'); this.ev(o, u, 'WITHDRAWN', undefined, now); await this.save(version, doc, u.sub); await this.audit(u, 'withdraw', id, {}); return o;
    } catch (e) { return this.refuse(u, 'withdraw', id, e); }
  }

  /** Approve and publish. Refused when the start is in the past (no retroactive offer), when another live offer overlaps (offers do not stack), or by the proposer. */
  async approve(u: AuthUser, id: string, note?: unknown, now = new Date()) {
    try {
      const { version, doc } = await this.load(); const o = this.find(doc, id); this.need(u, 'approve', o);
      if (Date.parse(o.effectiveFrom) < now.getTime() - 60_000) throw conflict('EFFECTIVE_IN_PAST', 'The start of the offer has passed: set a start in the future so no existing subscription is affected');
      const clash = doc.offers.find((x) => x.status === 'PUBLISHED' && overlaps(x, o)); if (clash) throw conflict('OFFER_OVERLAP', 'Another published offer covers the same plans in the same period: roll it back first', { with: clash.id });
      this.move(o, 'PUBLISHED'); o.decidedBy = u.sub; this.ev(o, u, 'APPROVED', typeof note === 'string' ? note : undefined, now); await this.save(version, doc, u.sub); await this.audit(u, 'approve', id, { scope: o.scope }); return o;
    } catch (e) { return this.refuse(u, 'approve', id, e); }
  }
  async reject(u: AuthUser, id: string, note?: unknown, now = new Date()) {
    try {
      const { version, doc } = await this.load(); const o = this.find(doc, id); this.need(u, 'reject', o);
      this.move(o, 'REJECTED'); o.decidedBy = u.sub; this.ev(o, u, 'REJECTED', typeof note === 'string' ? note : undefined, now); await this.save(version, doc, u.sub); await this.audit(u, 'reject', id, {}); return o;
    } catch (e) { return this.refuse(u, 'reject', id, e); }
  }
  /** Rollback takes a published offer out at once. Prices and existing subscriptions are untouched; new selections made against it are refused as stale. */
  async rollback(u: AuthUser, id: string, note?: unknown, now = new Date()) {
    try {
      this.need(u, 'rollback'); if (typeof note !== 'string' || !note.trim()) throw badRequest('NOTE_REQUIRED', 'Say why the offer is rolled back');
      const { version, doc } = await this.load(); const o = this.find(doc, id);
      this.move(o, 'ROLLED_BACK'); this.ev(o, u, 'ROLLED_BACK', note, now); await this.save(version, doc, u.sub); await this.audit(u, 'rollback', id, {}); return o;
    } catch (e) { return this.refuse(u, 'rollback', id, e); }
  }

  /** What publishing would change on the live catalogue: per plan and period, before and after, in minor units. Writes nothing. */
  async preview(u: AuthUser, idOrBody: string | unknown, catalog: PublicPlansResponse) {
    this.need(u, 'read');
    let o: Pick<Offer, 'id' | 'kind' | 'value' | 'currency' | 'scope'>;
    if (typeof idOrBody === 'string') { const { doc } = await this.load(); o = this.find(doc, idOrBody); }
    else { const p = parseOfferInput(idOrBody); if (!p.ok) throw badRequest('INVALID_OFFER', 'The offer is not valid', { errors: p.errors }); o = { id: 'preview', ...p.value }; }
    const r = previewOffer(o, catalog);
    return { ...r, existingSubscriptions: 'untouched', note: 'An offer applies to new subscriptions only; no price changes.' };
  }

  /** Live offers for the public catalogue (the stored list is cached briefly; a publish or rollback clears the cache on this instance). Never throws: no offers is a valid answer. */
  async live(now = new Date()): Promise<PublicOffer[]> {
    try {
      if (!this.cache || Date.now() - this.cache.at >= 15_000) this.cache = { at: Date.now(), offers: (await this.load()).doc.offers };
      return liveOffers(this.cache.offers, now);
    } catch { return []; }
  }
}
