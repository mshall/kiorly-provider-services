import { signControlPlaneRequest } from '@kiorly/contracts';
import { DentalBackendError, type AppointmentSnap, type DentalBackend, type DentalTarget, type FacilityFacts } from './dental-site.ports';
import type { DentalResources } from './dental-site-core';

/**
 * V6-B06: the Kiorly Dental door for practices' own websites (kiorly-dental /v1/site-service/*). Every call is signed with this service's own credential
 * (the secret never travels) and names the practice and the branches the site may show; Dental enforces both. Not configured = NOT_WIRED, the same fail-closed
 * answer as before. Only fixed messages leave this file: no response body, contact or URL is logged or passed on.
 */
export interface DentalPlaneConfig { baseUrl: string; productKey: string; secret: string; timeoutMs?: number; fetch?: typeof fetch }

/** Null unless all three are set and the address is https (http only for a loopback development server). */
export function dentalPlaneConfig(env: Record<string, string | undefined>): DentalPlaneConfig | null {
  const baseUrl = env.DENTAL_SITE_API_BASE_URL?.replace(/\/$/, '') ?? ''; const productKey = env.DENTAL_SITE_CLIENT_KEY ?? ''; const secret = env.DENTAL_SITE_CLIENT_SECRET ?? '';
  if (!/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$))/.test(baseUrl) || productKey.length < 8 || secret.length < 32) return null;
  return { baseUrl, productKey, secret };
}

const unavailable = (): never => { throw new DentalBackendError('UNAVAILABLE', 'the dental practice could not be reached'); };
const str = (v: unknown): v is string => typeof v === 'string';
const arr = (v: unknown): v is unknown[] => Array.isArray(v);
const STATES: ReadonlyArray<AppointmentSnap['state']> = ['HELD', 'CONFIRMED', 'CANCELLED', 'COMPLETED', 'NO_SHOW'];

export type DentalPlane = Pick<DentalBackend, 'facility' | 'resources' | 'hold' | 'confirm' | 'cancel' | 'appointment' | 'submitUrgent'>;

export function dentalServicePlane(cfg: DentalPlaneConfig): DentalPlane {
  const send = cfg.fetch ?? fetch;
  async function call(action: string, t: DentalTarget, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!t.branchIds.length) throw new DentalBackendError('NOT_FOUND', 'no branch is available');
    const path = `/v1/site-service/${action}`; const url = `${cfg.baseUrl}${path}`;
    const raw = JSON.stringify({ ...body, orgRef: t.orgRef, branchIds: t.branchIds });
    const signed = signControlPlaneRequest({ productKey: cfg.productKey, productSecret: cfg.secret, method: 'POST', path: new URL(url).pathname, body: raw });
    let res: Response; let json: unknown;
    try {
      res = await send(url, { method: 'POST', headers: { 'content-type': 'application/json', ...signed.headers }, body: raw, redirect: 'error', signal: AbortSignal.timeout(cfg.timeoutMs ?? 8000) });
      json = await res.json();
    } catch { return unavailable(); }
    if (!res.ok) {
      const code = (json as { code?: unknown } | null)?.code;
      if (code === 'SLOT_UNAVAILABLE' || code === 'CONFLICT_RETRY' || code === 'CHAIR_UNAVAILABLE') throw new DentalBackendError('SLOT_TAKEN', 'that time was just taken');
      if (res.status === 404) throw new DentalBackendError('NOT_FOUND', 'the practice does not offer this');
      if (res.status === 409 || res.status === 400 || res.status === 422) throw new DentalBackendError('REFUSED', 'the practice refused the request');
      return unavailable();
    }
    return json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : unavailable();
  }
  const snap = (j: Record<string, unknown>): AppointmentSnap => {
    if (!str(j.appointmentRef) || !str(j.start) || !str(j.end) || !STATES.includes(j.state as AppointmentSnap['state'])) return unavailable();
    return { appointmentRef: j.appointmentRef, branchId: str(j.branchId) ? j.branchId : '', serviceRef: str(j.serviceRef) ? j.serviceRef : '', clinicianId: str(j.clinicianId) ? j.clinicianId : '', chairId: str(j.chairId) ? j.chairId : '', equipmentIds: [], start: j.start, end: j.end, state: j.state as AppointmentSnap['state'], holdExpiresAt: str(j.holdExpiresAt) ? j.holdExpiresAt : null, depositPaidMinor: 0 };
  };
  return {
    async facility(t) {
      const j = await call('facility', t, {});
      if (![j.branches, j.team, j.services, j.paymentOptions, j.facilityAssetIds].every(arr) || !j.planPolicy) return unavailable();
      return j as unknown as FacilityFacts;
    },
    async resources(t, branchId, from, to) {
      const j = await call('resources', t, { branchId, from: from.toISOString(), to: to.toISOString() });
      if (![j.branchOpen, j.clinicians, j.chairs, j.equipment, j.bookings].every(arr) || typeof j.turnoverMinutes !== 'number' || j.branchId !== branchId) return unavailable();
      return j as unknown as DentalResources;
    },
    async hold(t, i) { return snap(await call('hold', t, { ...i })); },
    async confirm(t, appointmentRef) { return snap(await call('confirm', t, { appointmentRef })); },
    async cancel(t, appointmentRef, reason) { return snap(await call('cancel', t, { appointmentRef, reason })); },
    async appointment(t, appointmentRef) {
      try { return snap(await call('appointment', t, { appointmentRef })); } catch (e) { if (e instanceof DentalBackendError && e.code === 'NOT_FOUND') return null; throw e; }
    },
    async submitUrgent(t, i) {
      const j = await call('urgent', t, { ...i });
      return str(j.triageRef) ? { triageRef: j.triageRef } : unavailable();
    },
  };
}
