import { BookingService } from './booking.service';

/** Founder decision 19 Dec 2026: CLINIC_LINK answers to PROVIDER_SITES_ENABLED, every other channel to kiorly.marketplace. */
const STOP = new Error('past-the-gate');
function make(marketplaceOn: boolean) {
  const asserted: string[] = [];
  const svc: any = Object.create(BookingService.prototype);
  svc.prisma = { provider: { findUnique: async () => ({ id: 'p1', market: 'EG', tenantId: 't1', area: null }) }, patientProfile: { findUnique: async () => ({ market: 'EG' }) } }; // F2 (W540): the patient market is known; an unknown market is refused before the channel gate
  svc.markets = { assertLive: async () => undefined };
  // AH-C3 slice 2: createIntent asks the provider-side market gate; this spec is about the channel feature flags only.
  svc.marketGate = { assertBookingChannel: async () => undefined };
  svc.flags = {
    assertEnabled: async (k: string) => { asserted.push(k); if (k === 'kiorly.marketplace' && !marketplaceOn) { const e: any = new Error('FEATURE_DISABLED'); e.code = 'FEATURE_DISABLED'; throw e; } },
    evaluate: async () => { throw STOP; }, // first call after the gate
  };
  return { svc, asserted };
}
const intent = (channel?: any) => ({ providerId: 'p1', typeId: 't', startsAt: '2027-01-05T10:00:00Z', ...(channel ? { channel } : {}) });

describe('createIntent channel gate', () => {
  const old = process.env.PROVIDER_SITES_ENABLED;
  afterEach(() => { if (old === undefined) delete process.env.PROVIDER_SITES_ENABLED; else process.env.PROVIDER_SITES_ENABLED = old; });

  it('CLINIC_LINK with sites ON and marketplace OFF passes the gate and never asks the marketplace flag', async () => {
    process.env.PROVIDER_SITES_ENABLED = 'true';
    const { svc, asserted } = make(false);
    await expect(svc.createIntent('s', intent('CLINIC_LINK'))).rejects.toBe(STOP);
    expect(asserted).not.toContain('kiorly.marketplace');
  });
  it('CLINIC_LINK with sites OFF or unset is refused (fail closed), even with marketplace ON', async () => {
    for (const v of [undefined, 'false', '1', 'TRUE']) {
      if (v === undefined) delete process.env.PROVIDER_SITES_ENABLED; else process.env.PROVIDER_SITES_ENABLED = v;
      const { svc } = make(true);
      await expect(svc.createIntent('s', intent('CLINIC_LINK'))).rejects.toMatchObject({ code: 'FEATURE_DISABLED' });
    }
  });
  it('MARKETPLACE, WHATSAPP and missing channel keep the marketplace check in every combination', async () => {
    for (const sites of ['true', 'false']) for (const ch of ['MARKETPLACE', 'WHATSAPP', undefined, 'SOMETHING_NEW']) {
      process.env.PROVIDER_SITES_ENABLED = sites;
      const off = make(false);
      await expect(off.svc.createIntent('s', intent(ch))).rejects.toMatchObject({ code: 'FEATURE_DISABLED' });
      expect(off.asserted).toEqual(['kiorly.marketplace']);
      const on = make(true);
      await expect(on.svc.createIntent('s', intent(ch))).rejects.toBe(STOP);
      expect(on.asserted).toEqual(['kiorly.marketplace']);
    }
  });
});

describe('confirm channel gate (stored channel of the booking)', () => {
  const old = process.env.PROVIDER_SITES_ENABLED;
  afterEach(() => { if (old === undefined) delete process.env.PROVIDER_SITES_ENABLED; else process.env.PROVIDER_SITES_ENABLED = old; });
  const gate = (svc: any, ch: any) => svc.assertChannelGate(ch, 'EG');
  it('behaves the same as intent creation', async () => {
    process.env.PROVIDER_SITES_ENABLED = 'true';
    const a = make(false);
    await expect(gate(a.svc, 'CLINIC_LINK')).resolves.toBeUndefined();
    await expect(gate(a.svc, 'MARKETPLACE')).rejects.toMatchObject({ code: 'FEATURE_DISABLED' });
    await expect(gate(a.svc, undefined)).rejects.toMatchObject({ code: 'FEATURE_DISABLED' });
    process.env.PROVIDER_SITES_ENABLED = 'false';
    await expect(gate(make(true).svc, 'CLINIC_LINK')).rejects.toMatchObject({ code: 'FEATURE_DISABLED' });
  });
});
