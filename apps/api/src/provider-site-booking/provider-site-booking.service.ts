import { calculateMarketplaceCommission, mxAmountMinor, type MxCalcInput, type MxCalcResult, type MxRuleRow } from '@kiorly/platform/commissions/commissions-public';
import { decideAttribution, type AttributionInput, type Attribution } from './attribution-core';
import { decideRedeem, handoffHash, issueHandoff, type HandoffRecord, type IssueFacts, type RedeemFacts, type RedeemOutcome, type IssueOutcome } from './handoff-core';
import { subHash } from './prisma-store';
import type { BookingSiteStore } from './store.port';

export class SiteBookingError extends Error { constructor(readonly code: string, message: string, readonly detail?: Record<string, unknown>) { super(message); } }
export const slotKeyOf = (clinicianId: string, startsAtIso: string): string => `${clinicianId}|${new Date(startsAtIso).toISOString()}`;

/**
 * V5-F service. No HTTP surface in this lane: the Website & Domains and site-renderer lanes call it after the V5-A resolver has established the host.
 * Order inside `recordBooking`: slot first (atomic, cross-channel), attribution second. A lost race writes no attribution, so nothing can be commissioned for a booking that does not exist.
 */
export class ProviderSiteBookingService {
  constructor(private readonly store: BookingSiteStore, private readonly platformOrigin: string | null, private readonly now: () => Date = () => new Date()) {}

  async recordBooking(i: { bookingId: string; clinicianId: string; startsAtIso: string; attribution: AttributionInput }): Promise<{ attribution: Attribution; replay: boolean }> {
    const d = decideAttribution(i.attribution);
    if (!d.ok) throw new SiteBookingError(d.code, `Attribution refused: ${d.code}`);
    const claim = await this.store.claimSlot(slotKeyOf(i.clinicianId, i.startsAtIso), i.bookingId, d.attribution.channel);
    if (!claim.ok) throw new SiteBookingError('SLOT_TAKEN', 'Slot taken', { alternativesRequired: true });
    const saved = await this.store.saveAttribution(i.bookingId, d.attribution);
    return { attribution: saved.stored, replay: claim.replay || !saved.created };
  }

  /** Cancellation, expiry or reschedule frees the slot. Attribution stays (refunds and history need it). */
  releaseBooking(bookingId: string): Promise<void> { return this.store.releaseSlot(bookingId); }

  /** Commission follows the STORED attribution, never the current host, the plan or the request. */
  async ledgerFee(bookingId: string, rows: readonly MxRuleRow[], calc: Omit<MxCalcInput, 'bookingSource'>): Promise<MxCalcResult & { source: Attribution['commercialSource'] }> {
    const a = await this.store.getAttribution(bookingId);
    if (!a) throw new SiteBookingError('ATTRIBUTION_MISSING', 'No attribution recorded for this booking');
    if (a.commercialSource === 'KIORLY_DIRECT') {
      const bps = a.directCommissionBps ?? 0;
      if (bps > 0 && calc.event === 'COMPLETED_PAID') return { commissionMinor: mxAmountMinor(Math.max(0, calc.collectedServiceMinor), bps, null), basisMinor: Math.max(0, calc.collectedServiceMinor), ruleId: null, ruleVersion: null, ruleKey: null, reason: 'DIRECT_CONTRACTED', source: a.commercialSource } as MxCalcResult & { source: Attribution['commercialSource'] };
    }
    return { ...calculateMarketplaceCommission(rows, { ...calc, bookingSource: a.commercialSource }), source: a.commercialSource };
  }

  async issueHandoff(i: { siteId: string; intent: string; returnPath: unknown; facts: IssueFacts }): Promise<IssueOutcome> {
    const r = issueHandoff({ ...i, platformOrigin: this.platformOrigin, now: this.now() });
    if (r.ok) await this.store.saveHandoff(r.record, r.record.boundSub ? subHash(r.record.boundSub) : null);
    return r.ok ? { ...r, record: { ...r.record, boundSub: null } } : r;
  }

  async redeemHandoff(ref: string, f: Omit<RedeemFacts, 'now'>): Promise<RedeemOutcome> {
    const rec = await this.store.getHandoff(handoffHash(ref));
    // The store holds only a hash of the bound patient; compare on hashes.
    const view: HandoffRecord | null = rec ? { ...rec, boundSub: rec.boundSub } : null;
    const callerSub = f.callerSub ? subHash(f.callerSub) : null;
    const out = decideRedeem(ref, view, { ...f, callerSub, now: this.now() });
    if (!out.ok) return out;
    const won = await this.store.consumeHandoff(handoffHash(ref), this.now());
    return won ? out : { ok: false, code: 'ALREADY_REDEEMED' };
  }
}
