import { providerPayOwnerRoute, type PayOwnerLookupPrisma } from './provider-pay-owner-route';

const prisma = (): PayOwnerLookupPrisma => ({
  bookingIntent: { findUnique: async ({ where }) => (where.id === 'bk_1' ? { clinicId: 'clinic_a' } : null) },
  pharmacyOrder: { findFirst: async ({ where }) => (where.paymentId === 'pay_ph' ? { pharmacyId: 'p1' } : null) },
  labBooking: { findFirst: async ({ where }) => (where.paymentId === 'pay_lab' ? { labId: 'l1' } : null) },
});

describe('providerPayOwnerRoute (tenant of a booking and of a payment, W544)', () => {
  const r = providerPayOwnerRoute(prisma());
  it('names the product and resolves a booking to its clinic', async () => {
    expect(r.product).toBe('provider');
    expect(await r.tenantOfBooking('bk_1')).toBe('clinic_a');
  });
  it('resolves an order payment to the partner key PayService uses (ph:, lab:)', async () => {
    expect(await r.tenantOfPayment('pay_ph')).toBe('ph:p1');
    expect(await r.tenantOfPayment('pay_lab')).toBe('lab:l1');
  });
  it('an unknown booking or payment resolves to nothing (the route then answers 404, never a guess)', async () => {
    expect(await r.tenantOfBooking('bk_x')).toBeFalsy();
    expect(await r.tenantOfPayment('pay_x')).toBeFalsy();
  });
});
