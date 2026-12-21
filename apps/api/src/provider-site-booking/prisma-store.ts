import { createHash } from 'node:crypto';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { Attribution } from './attribution-core';
import type { HandoffRecord, HandoffIntent } from './handoff-core';
import type { BookingSiteStore, SlotClaimResult } from './store.port';

const isUnique = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'P2002';
const toAttr = (r: any): Attribution => ({ channel: r.channel, commercialSource: r.commercialSource, siteId: r.siteId, branchId: r.branchId, hostAtBooking: r.hostAtBooking, campaign: (r.campaign ?? {}) as Record<string, string>, agreementVersion: r.agreementVersion, directCommissionBps: r.directCommissionBps });

/** Unique indexes decide every race: ProviderSlotClaim.slotKey, ProviderBookingAttribution.bookingId, ProviderSiteHandoff.refHash. */
export class PrismaBookingSiteStore implements BookingSiteStore {
  constructor(private readonly db: PrismaService) {}
  async claimSlot(slotKey: string, bookingId: string, channel: string): Promise<SlotClaimResult> {
    try {
      await this.db.providerSlotClaim.create({ data: { id: bookingId, slotKey, channel } });
      return { ok: true, replay: false, winnerBookingId: bookingId };
    } catch (e) {
      if (!isUnique(e)) throw e;
      const cur = await this.db.providerSlotClaim.findUnique({ where: { slotKey } });
      if (cur && cur.id === bookingId) return { ok: true, replay: true, winnerBookingId: bookingId };
      if (cur) return { ok: false, replay: false, winnerBookingId: cur.id };
      const mine = await this.db.providerSlotClaim.findUnique({ where: { id: bookingId } });
      return { ok: !!mine, replay: !!mine, winnerBookingId: mine?.id ?? bookingId };
    }
  }
  async releaseSlot(bookingId: string): Promise<void> { await this.db.providerSlotClaim.updateMany({ where: { id: bookingId, slotKey: { not: null } }, data: { slotKey: null, releasedAt: new Date() } }); }
  async saveAttribution(bookingId: string, a: Attribution) {
    try {
      const r = await this.db.providerBookingAttribution.create({ data: { bookingId, channel: a.channel, commercialSource: a.commercialSource, siteId: a.siteId, branchId: a.branchId, hostAtBooking: a.hostAtBooking, campaign: a.campaign, agreementVersion: a.agreementVersion, directCommissionBps: a.directCommissionBps } });
      return { stored: toAttr(r), created: true };
    } catch (e) {
      if (!isUnique(e)) throw e;
      return { stored: toAttr(await this.db.providerBookingAttribution.findUniqueOrThrow({ where: { bookingId } })), created: false };
    }
  }
  async getAttribution(bookingId: string) { const r = await this.db.providerBookingAttribution.findUnique({ where: { bookingId } }); return r ? toAttr(r) : null; }
  async saveHandoff(r: HandoffRecord, boundSubHash: string | null) {
    await this.db.providerSiteHandoff.create({ data: { refHash: r.refHash, siteId: r.siteId, intent: r.intent, returnPath: r.returnPath, boundSubHash, expiresAt: r.expiresAt } });
  }
  async getHandoff(refHash: string): Promise<HandoffRecord | null> {
    const r = await this.db.providerSiteHandoff.findUnique({ where: { refHash } });
    // boundSub is stored hashed; the service compares hashes, so the record carries the hash in boundSub.
    return r ? { refHash: r.refHash, siteId: r.siteId, intent: r.intent as HandoffIntent, returnPath: r.returnPath, boundSub: r.boundSubHash, expiresAt: r.expiresAt, redeemedAt: r.redeemedAt, revokedAt: r.revokedAt } : null;
  }
  async consumeHandoff(refHash: string, at: Date) { const n = await this.db.providerSiteHandoff.updateMany({ where: { refHash, redeemedAt: null, revokedAt: null }, data: { redeemedAt: at } }); return n.count === 1; }
}
export const subHash = (sub: string): string => createHash('sha256').update(`handoff-sub:${sub}`).digest('hex');
