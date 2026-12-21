import type { Attribution } from './attribution-core';
import type { HandoffRecord } from './handoff-core';
import type { BookingSiteStore, SlotClaimResult } from './store.port';

/** Test and fixture store. Each method is synchronous inside, so it is atomic under concurrent callers like a unique index. */
export class MemoryBookingSiteStore implements BookingSiteStore {
  private slots = new Map<string, { bookingId: string; channel: string }>();
  private byBooking = new Map<string, string>();
  private attrs = new Map<string, Attribution>();
  private handoffs = new Map<string, HandoffRecord>();
  async claimSlot(slotKey: string, bookingId: string, channel: string): Promise<SlotClaimResult> {
    const cur = this.slots.get(slotKey);
    if (cur) return { ok: cur.bookingId === bookingId, replay: cur.bookingId === bookingId, winnerBookingId: cur.bookingId };
    this.slots.set(slotKey, { bookingId, channel }); this.byBooking.set(bookingId, slotKey);
    return { ok: true, replay: false, winnerBookingId: bookingId };
  }
  async releaseSlot(bookingId: string): Promise<void> { const k = this.byBooking.get(bookingId); if (k) { this.slots.delete(k); this.byBooking.delete(bookingId); } }
  async saveAttribution(bookingId: string, a: Attribution) { const cur = this.attrs.get(bookingId); if (cur) return { stored: cur, created: false }; this.attrs.set(bookingId, a); return { stored: a, created: true }; }
  async getAttribution(bookingId: string) { return this.attrs.get(bookingId) ?? null; }
  async saveHandoff(r: HandoffRecord, boundSubHash: string | null) { this.handoffs.set(r.refHash, { ...r, boundSub: boundSubHash }); }
  async getHandoff(h: string) { const r = this.handoffs.get(h); return r ? { ...r } : null; }
  async consumeHandoff(h: string, at: Date) { const r = this.handoffs.get(h); if (!r || r.redeemedAt) return false; r.redeemedAt = at; return true; }
}
