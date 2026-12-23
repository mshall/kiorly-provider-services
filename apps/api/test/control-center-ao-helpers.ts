import type { TestCtx } from './harness';
import { futureSlot, seedProvider } from './harness';

/**
 * Shared synthetic fixtures for the Control Center A–O business acceptance suites (master prompt §38).
 * Every subject, organisation, record and amount here is synthetic; nothing points at a real tenant, patient or PSP.
 */
export type Auth = Record<string, string>;
export const V1 = '/api/v1';
export const CC = `${V1}/admin/internal/control-center`;
export const PHI_MARKER = 'AO-SYNTHETIC-PHI-7f3a';

/**
 * A staff token optionally pinned to a market through X-Kiorly-Market (legacy X-Kiorly-Market still accepted by the API).
 * Default: fresh MFA step-up (acr + auth_time). Pass `mfa: false` for a session without step-up,
 * or `authAgeSeconds` to mint a stale MFA claim (still has acr/amr, but older than STEP_UP_MAX_AGE_S).
 */
export async function staff(c: TestCtx, sub: string, roles: string[], o: { market?: string; mfa?: boolean; authAgeSeconds?: number } = {}): Promise<Auth> {
  const mfa = o.mfa === false
    ? { noStepUp: true }
    : { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) - (o.authAgeSeconds ?? 0) };
  const h: Auth = { Authorization: `Bearer ${await c.token({ sub, roles, email: `${sub}@synthetic.invalid`, claims: mfa })}` };
  if (o.market) h['X-Kiorly-Market'] = o.market;
  return h;
}

/** A LIVE synthetic provider plus a signed-in synthetic patient with a profile, ready to book. */
export async function marketplaceFixture(c: TestCtx, o: { tenantId?: string; clinicId?: string; depositAmount?: number } = {}) {
  c.kiorly.slots = [futureSlot(72), futureSlot(96), futureSlot(120)];
  const providerId = await seedProvider(c, { tenantId: o.tenantId ?? 'org_ao_clinic', clinicId: o.clinicId ?? 'cl_ao_1', ...(o.depositAmount ? { depositAmount: o.depositAmount } : {}) });
  const patient = await c.as('sub_ao_patient');
  await c.http().put(`${V1}/me/profile`).set(patient).send({ nameEn: 'Synthetic Patient' }).expect(200);
  return { providerId, patient };
}

/** Hold + confirm one booking for the synthetic patient; returns the booking id. */
export async function book(c: TestCtx, patient: Auth, providerId: string, slot = 0): Promise<string> {
  const h = await c.http().post(`${V1}/bookings`).set(patient).send({ providerId, typeId: 'typ_1', ...c.kiorly.slots[slot] }).expect(201);
  await c.http().post(`${V1}/bookings/${h.body.id}/confirm`).set(patient).send({ marketplaceConsent: true }).expect(200);
  return h.body.id as string;
}
