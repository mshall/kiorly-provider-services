import { newId } from '@kiorly/platform/common/ids';
import { Prisma } from '@kiorly/prisma-client';
import type { PrismaService, Tx } from '@kiorly/platform/prisma/prisma.service';

/**
 * OB-18 (owned by the catalogue): credential-led listing restrictions. `restrictListings` marks the organisation's LIVE listings RESTRICTED and records the
 * restriction; `isListingRestricted` lets the Kiorly sync keep them RESTRICTED; `liftListings` is the explicit operator action that puts RESTRICTED back to
 * LIVE. Only the marketplace listing changes: the organisation's other capabilities and its Kiorly software are untouched.
 */
export const LISTING_CAPABILITY = 'marketplace.listing';

export async function restrictListings(db: PrismaService | Tx, i: { orgRef: string; reasonCode: string; applicationId?: string }) {
  try { await db.marketplaceRestriction.create({ data: { id: newId('mkr'), orgRef: i.orgRef, capability: LISTING_CAPABILITY, reasonCode: i.reasonCode, applicationId: i.applicationId ?? null } }); }
  catch (e) { if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e; } // already restricted
  const r = await db.provider.updateMany({ where: { tenantId: i.orgRef, status: 'LIVE' }, data: { status: 'RESTRICTED' } });
  return { listingsRestricted: r.count };
}

export async function isListingRestricted(db: PrismaService | Tx, orgRef: string | null | undefined): Promise<boolean> {
  if (!orgRef) return false;
  return (await db.marketplaceRestriction.count({ where: { orgRef, capability: LISTING_CAPABILITY, liftedAt: null } })) > 0;
}

export async function liftListings(db: PrismaService | Tx, i: { orgRef: string; by: string }) {
  const lifted = await db.marketplaceRestriction.updateMany({ where: { orgRef: i.orgRef, capability: LISTING_CAPABILITY, liftedAt: null }, data: { liftedAt: new Date(), liftedBy: i.by } });
  const r = await db.provider.updateMany({ where: { tenantId: i.orgRef, status: 'RESTRICTED' }, data: { status: 'LIVE' } });
  return { restrictionsLifted: lifted.count, listingsRestored: r.count };
}
