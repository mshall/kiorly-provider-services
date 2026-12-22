import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { BookingService } from '../src/booking/booking-public';

/**
 * WhatsApp booking channel (KXM-BK-11), provider half. The conversation (dev messaging inbound, specialty/doctor/slot steps, safety, STOP, waitlist, the flag and signed webhook) is the marketplace
 * assistant and stays in the marketplace two-service suite as named TODOs (owner: marketplace two-service suite, aa724). What the provider owns is the channel the Clinic is told about the booking.
 */
describe('WhatsApp booking channel (KXM-BK-11, provider half)', () => {
  let c: TestCtx; let auth: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { delete process.env.KIORLY_ACCEPTS_WHATSAPP_CHANNEL; await c.close(); });
  beforeEach(async () => {
    await c.reset();
    c.kiorly.slots = [futureSlot(72), futureSlot(73), futureSlot(74)];
    await seedProvider(c, { specialty: 'dermatology' });
    auth = await c.as('sub_amira');
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy', preferredLocale: 'en' }).expect(200);
  });
  afterEach(() => { delete process.env.KIORLY_ACCEPTS_WHATSAPP_CHANNEL; });

  const bookByWhatsapp = async () => {
    const p = await c.prisma.provider.findFirstOrThrow({});
    // the HTTP DTO has no channel: the marketplace assistant reaches this through the booking handle (createIntent with channel), so the spec does the same
    const svc = c.get(BookingService);
    const h = await svc.createIntent('sub_amira', { providerId: p.id, typeId: 'typ_1', ...c.kiorly.slots[0], channel: 'WHATSAPP' } as never);
    await svc.confirm('sub_amira', (h as { id: string }).id, { marketplaceConsent: true } as never);
  };

  it('sends KIORLY_WHATSAPP to Kiorly only once Kiorly accepts that channel (KIORLY_ACCEPTS_WHATSAPP_CHANNEL)', async () => {
    await bookByWhatsapp();
    expect(c.kiorly.callsTo('POST', '/bookings')[0].body.channel).toBe('MARKETPLACE'); // not accepted yet: the legacy-safe channel
    await c.reset(); c.kiorly.slots = [futureSlot(72), futureSlot(73), futureSlot(74)]; await seedProvider(c, { specialty: 'dermatology' }); auth = await c.as('sub_amira');
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy', preferredLocale: 'en' }).expect(200);
    process.env.KIORLY_ACCEPTS_WHATSAPP_CHANNEL = 'true';
    await bookByWhatsapp();
    expect(c.kiorly.callsTo('POST', '/bookings')[0].body.channel).toBe('KIORLY_WHATSAPP');
  });

  // TODO(owner: marketplace two-service suite, aa724): the conversation cases below drive the marketplace assistant (POST /dev/messaging/inbound and /dev/channels/whatsapp/conversation); they stay in test-two-service unchanged.
  it.todo('golden flow: hello -> specialty -> doctor -> slot -> hold -> YES confirms through the same holds/bookings API with source KIORLY_WHATSAPP');
  it.todo('free-text symptoms jump straight to doctors; Arabic profile gets Arabic replies');
  it.todo('NO or 0 releases the hold; replies are logged with TODO_NEEDS_HUMAN template ids and mock mode');
  it.todo('SAFETY: emergency language at any step shows 123 guidance, frees the hold and blocks booking (never a flag)');
  it.todo('unknown phone: no booking, sign-up link; STOP opts out of WhatsApp messages');
  it.todo('SLOT_TAKEN at hold time shows Kiorly alternatives and keeps the conversation; deposit link sent when a deposit is required');
  it.todo('no slots offers the waitlist (YES joins); stale sessions free the hold and restart');
  it.todo('flag kiorly.whatsapp_booking OFF (market) => replies with the app link only; signed inbound webhook enforces HMAC and the flag');
});
