import type { JourneyState } from '../provider-sites/provider-sites-public';
import type { BranchFacts, ItemFacts, OrderSnapshot, PaymentMethod, PricedLine, Method, RxItemInput, SiteControlsFacts, Stage } from './pharmacy-site-core';

/** What the server knows about the site (verified by the resolver, never from the client). */
export interface SiteScope { siteId: string; organizationId: string; branchId: string | null }
/** The pharmacy partner organisation (and the branches of it) behind a site. No branches means the site has no pharmacy: every call is refused. */
export interface PharmacyTarget { registrationId: string | null; branchIds: string[] }

export interface PlaceCartInput {
  sub: string; branchId: string; lines: Array<{ sku: string; qty: number }>; method: Method; areaRef: string | null; address: { line1: string; area?: string; notes?: string; phone?: string } | null;
  paymentMethod: PaymentMethod; scheduledFor: string | null; contact: { name: string; phone: string }; correlationId: string;
  /** Stable across retries of the same request: the pharmacy system derives the order id from it, so a lost response never creates a second order. */
  requestRef: string;
}
export interface SubmitRxInput {
  sub: string; branchId: string; items: RxItemInput[]; note: string; vaultRecordRef: string | null; method: Method; areaRef: string | null; address: PlaceCartInput['address'];
  scheduledFor: string | null; contact: { name: string; phone: string }; correlationId: string; requestRef: string;
}
export interface Capabilities {
  /** The pharmacy system can take cash on delivery. */ cod: boolean;
  /** The pharmacy system shows a requested preparation time to its staff. */ scheduledPreparation: boolean;
  /** The pharmacy system has a prescription intake with pharmacist review for requests that carry no vault prescription. */ rxIntake: boolean;
  /** Clarification, approved alternative and revised quote are exchanged with the pharmacist. */ reviewDialogue: boolean;
}

/**
 * The only way the adapter reaches the pharmacy system. The production implementation wraps PharmacyService and PharmacyClient (partner API: catalogue with availability-to-promise,
 * authoritative quote, order intent, Rx validation, cancel), so there is exactly one inventory and one payment system. Tests replace it with a fake that shares ONE stock position between
 * the website and the cashier, exactly like the pharmacy's lot-level locking.
 */
export interface PharmacyBackend {
  capabilities(): Capabilities;
  scope(site: SiteScope): Promise<PharmacyTarget>;
  /** null when the branch is not inside the target (cross-tenant and cross-branch isolation lives here and is asserted by tests). */
  branch(t: PharmacyTarget, branchId: string): Promise<BranchFacts | null>;
  branches(t: PharmacyTarget): Promise<BranchFacts[]>;
  /** Current prices and availability at the branch. `skus` limits the answer. Items of other branches are never returned. */
  items(t: PharmacyTarget, branchId: string, q: { search?: string; skus?: string[] }): Promise<ItemFacts[]>;
  /** Idempotent per `requestRef`: a second call with the same ref returns the same order. Throws PharmacyBackendError for refusals (PRICE_CHANGED, ITEM_UNAVAILABLE, ...). */
  placeCart(t: PharmacyTarget, i: PlaceCartInput): Promise<OrderSnapshot>;
  submitRx(t: PharmacyTarget, i: SubmitRxInput): Promise<OrderSnapshot>;
  snapshot(t: PharmacyTarget, sub: string, orderId: string): Promise<OrderSnapshot | null>;
  cancel(t: PharmacyTarget, sub: string, orderId: string, reason: string): Promise<OrderSnapshot>;
  /** Idempotent: refunds a captured payment of an order that will not be fulfilled. */
  refund(t: PharmacyTarget, orderId: string, reason: string): Promise<'REFUNDED' | 'NOTHING_TO_REFUND'>;
  /** Idempotent: gives back stock held for an order that will not be fulfilled. */
  releaseReservation(t: PharmacyTarget, orderId: string): Promise<void>;
  checkout(t: PharmacyTarget, sub: string, orderId: string): Promise<{ reference: string; amountMinor: number; currency: string; expiresAt: string }>;
  answerClarification(t: PharmacyTarget, sub: string, orderId: string, answer: string): Promise<OrderSnapshot>;
  decideAlternative(t: PharmacyTarget, sub: string, orderId: string, proposalId: string, accept: boolean): Promise<OrderSnapshot>;
  decideRevision(t: PharmacyTarget, sub: string, orderId: string, revisionId: string, accept: boolean): Promise<OrderSnapshot>;
  retryDelivery(t: PharmacyTarget, sub: string, orderId: string): Promise<OrderSnapshot>;
  /** Moves every order of a guest to the verified Passport subject. Returns how many moved. */
  claimGuest(t: PharmacyTarget, guestSub: string, sub: string, orderIds: string[]): Promise<number>;
}
export class PharmacyBackendError extends Error {
  constructor(readonly code: string, message: string, readonly detail?: Record<string, unknown>) { super(message); }
}

export interface StoredQuote {
  quoteId: string; siteId: string; organizationId: string; branchId: string | null; actorKey: string; path: 'CART' | 'RX'; pharmacyBranchId: string; method: Method; areaRef: string | null; scheduledFor: string | null;
  lines: PricedLine[]; rxItems: RxItemInput[] | null; subtotalMinor: number; feeMinor: number; totalMinor: number; currency: string; estimate: boolean; reorderOf: string | null; validUntil: string; createdAt: string;
}
export interface SiteOrderRecord {
  requestId: string; siteId: string; organizationId: string; branchId: string | null; correlationId: string; requestKey: string; quoteId: string | null; path: 'CART' | 'RX';
  pharmacyBranchId: string; backendOrderId: string | null; ownerSub: string; ownerKind: 'GUEST' | 'PASSPORT'; guestSessionHash: string | null; contactPhoneHash: string | null;
  journey: JourneyState; stage: Stage; method: Method; paymentMethod: PaymentMethod; scheduledFor: string | null; lines: PricedLine[]; rxItemCount: number;
  quotedTotalMinor: number; receiptNo: string | null; receiptClaimHash: string | null; claimedAt: string | null; reorderOf: string | null; source: string; commercialSource: string; lastBackendVersion: number;
  version: number; createdAt: string; updatedAt: string;
}
export class PharmacyStoreConflict extends Error { constructor(readonly id: string) { super(`version conflict: ${id}`); } }
export interface PharmacySiteStore {
  saveQuote(q: StoredQuote): Promise<void>;
  getQuote(quoteId: string): Promise<StoredQuote | null>;
  /** Atomic on (siteId, requestKey): a replay returns the stored record with created=false. */
  createOrder(r: SiteOrderRecord): Promise<{ record: SiteOrderRecord; created: boolean }>;
  getOrder(siteId: string, requestId: string): Promise<SiteOrderRecord | null>;
  findByRequestKey(siteId: string, requestKey: string): Promise<SiteOrderRecord | null>;
  /** Optimistic: applies the patch only when `expectedVersion` is current, bumps the version, else throws PharmacyStoreConflict. */
  updateOrder(requestId: string, expectedVersion: number, patch: Partial<Omit<SiteOrderRecord, 'requestId' | 'siteId' | 'version' | 'createdAt'>>): Promise<SiteOrderRecord>;
  listByOwner(siteId: string, ownerSub: string): Promise<SiteOrderRecord[]>;
  listOpen(limit: number): Promise<SiteOrderRecord[]>;
  /** Newest first. For the staff worklist. */
  listBySite(siteId: string, limit: number): Promise<SiteOrderRecord[]>;
}

/** Facts about the site that only the registry and the live site revision know. */
export interface SiteFacts { siteServes: boolean; canonicalHost: string | null; slug: string; locale: string; controls: SiteControlsFacts | null }
export interface PharmacySiteDeps {
  backend: PharmacyBackend; store: PharmacySiteStore;
  siteFacts(siteId: string): Promise<SiteFacts | null>;
  /** Direct commission is zero unless an explicit agreement says otherwise. */
  directAgreement(organizationId: string): Promise<{ version: string; contracted: boolean; percentBps: number }>;
  now(): Date; newId(prefix: string): string;
}
