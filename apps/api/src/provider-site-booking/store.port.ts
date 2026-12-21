import type { Attribution } from './attribution-core';
import type { HandoffRecord } from './handoff-core';

export interface SlotClaimResult { ok: boolean; replay: boolean; winnerBookingId: string }
/** All three operations must be atomic in the store: the unique key, not application code, decides the winner. */
export interface BookingSiteStore {
  /** One live claim per slot across ALL entry points (direct site, custom domain, legacy link, Marketplace). Idempotent per bookingId. */
  claimSlot(slotKey: string, bookingId: string, channel: string): Promise<SlotClaimResult>;
  releaseSlot(bookingId: string): Promise<void>;
  /** Written once per booking. A second write returns the stored row unchanged. */
  saveAttribution(bookingId: string, a: Attribution): Promise<{ stored: Attribution; created: boolean }>;
  getAttribution(bookingId: string): Promise<Attribution | null>;
  saveHandoff(r: HandoffRecord, boundSubHash: string | null): Promise<void>;
  getHandoff(refHash: string): Promise<HandoffRecord | null>;
  /** Compare-and-set on redeemedAt: true only for the single caller that consumed it. */
  consumeHandoff(refHash: string, at: Date): Promise<boolean>;
}
