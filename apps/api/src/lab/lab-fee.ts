import { orderFeeMinor } from '@kiorly/platform/commissions/commissions-public';

/** Where a lab order came from. Only a booking found and made on the Kiorly marketplace carries the marketplace commission (ADR-078). */
export type LabOrigin = 'MARKETPLACE' | 'STOREFRONT' | 'STANDALONE';
export const LAB_ORIGINS: readonly LabOrigin[] = ['MARKETPLACE', 'STOREFRONT', 'STANDALONE'];
export const isLabOrigin = (v: unknown): v is LabOrigin => (LAB_ORIGINS as readonly unknown[]).includes(v);

/** Fee on the test subtotal (never on the home-collection fee). An unknown origin is treated as exempt: fail safe, never charge a commission by guess. */
export function labFeeMinor(b: { origin: string; subtotalMinor: number; rateSnapshot: unknown; takeRateBps: number }): number {
  if (b.origin !== 'MARKETPLACE') return 0;
  return orderFeeMinor(b.subtotalMinor, b.rateSnapshot as never, b.takeRateBps);
}
