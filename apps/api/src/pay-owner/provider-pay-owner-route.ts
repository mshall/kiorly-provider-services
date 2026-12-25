import type { payOwnerPort } from '@kiorly/platform/pay-owner-port';

/** The slice of the Prisma client the tenant lookups read (read-only, own tables only). */
export interface PayOwnerLookupPrisma {
  bookingIntent: { findUnique(a: { where: { id: string }; select: { clinicId: true } }): Promise<{ clinicId: string } | null> };
  pharmacyOrder: { findFirst(a: { where: { paymentId: string }; select: { pharmacyId: true } }): Promise<{ pharmacyId: string } | null> };
  labBooking: { findFirst(a: { where: { paymentId: string }; select: { labId: true } }): Promise<{ labId: string } | null> };
}

/**
 * The owner-side tenant of a booking is its clinic; of an order payment the partner (`ph:<pharmacyId>` for a pharmacy order, `lab:<labId>` for a lab booking), as `PayService` itself keys them.
 * A booking or payment this service cannot place resolves to nothing and the route answers 404 PAY_OWNER_NOT_FOUND without calling the owner (never a guess).
 */
export function providerPayOwnerRoute(prisma: PayOwnerLookupPrisma): payOwnerPort.PayOwnerRouteOptions {
  return {
    product: 'provider',
    tenantOfBooking: async (bookingId) => (await prisma.bookingIntent.findUnique({ where: { id: bookingId }, select: { clinicId: true } }))?.clinicId,
    tenantOfPayment: async (paymentId) => {
      const ph = await prisma.pharmacyOrder.findFirst({ where: { paymentId }, select: { pharmacyId: true } });
      if (ph) return `ph:${ph.pharmacyId}`;
      const lab = await prisma.labBooking.findFirst({ where: { paymentId }, select: { labId: true } });
      return lab ? `lab:${lab.labId}` : undefined;
    },
  };
}
