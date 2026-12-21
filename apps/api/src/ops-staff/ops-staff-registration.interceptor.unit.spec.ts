import { of } from 'rxjs';
import { OpsStaffRegistrationInterceptor } from './ops-staff-registration.interceptor';

const ctx = (user: unknown, type = 'http') => ({ getType: () => type, switchToHttp: () => ({ getRequest: () => ({ user }) }) }) as never;
const next = { handle: () => of('answer') };
const ops = { sub: 'ops1', name: 'Ops One', roles: ['ops_admin'], locale: 'en' };

describe('OpsStaffRegistrationInterceptor (console users enter the marketplace round-robin from provider-served routes)', () => {
  it('reports a console user once per window, only after the marketplace confirmed it', async () => {
    const calls: unknown[] = []; const i = new OpsStaffRegistrationInterceptor({ register: async (u) => { calls.push(u); return true; } });
    await i.intercept(ctx(ops), next); await i.intercept(ctx(ops), next);
    expect(calls).toHaveLength(1); expect(calls[0]).toMatchObject({ sub: 'ops1', roles: ['ops_admin'] });
    expect(JSON.stringify(calls[0])).not.toMatch(/token|authorization/i);
  });
  it('an unreachable marketplace (soft undefined) or a thrown error never fails the request and is retried on the next request', async () => {
    let answer: unknown = undefined; let n = 0;
    const i = new OpsStaffRegistrationInterceptor({ register: async () => { n++; if (answer === 'throw') throw new Error('down'); return answer; } });
    await expect(i.intercept(ctx(ops), next)).resolves.toBeDefined(); await i.intercept(ctx(ops), next); expect(n).toBe(2); // not marked as reported
    answer = 'throw'; await expect(i.intercept(ctx(ops), next)).resolves.toBeDefined(); expect(n).toBe(3);
    answer = true; await i.intercept(ctx(ops), next); await i.intercept(ctx(ops), next); expect(n).toBe(4); // reported, now throttled
  });
  it('patients, providers, anonymous requests and non-http contexts never reach the marketplace', async () => {
    const calls: unknown[] = []; const i = new OpsStaffRegistrationInterceptor({ register: async (u) => { calls.push(u); return true; } });
    await i.intercept(ctx({ sub: 'p1', roles: ['patient'] }), next); await i.intercept(ctx({ sub: 'v1', roles: ['provider'] }), next); await i.intercept(ctx(undefined), next); await i.intercept(ctx(ops, 'rpc'), next);
    expect(calls).toHaveLength(0);
  });
  it('without a bound handle (single-process run) it is a no-op and passes the response through', async () => {
    const i = new OpsStaffRegistrationInterceptor(undefined);
    const out = await i.intercept(ctx(ops), next); await expect(new Promise((r) => out.subscribe(r))).resolves.toBe('answer');
  });
});
