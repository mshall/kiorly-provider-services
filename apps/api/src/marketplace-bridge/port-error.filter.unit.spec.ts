import { ProviderExceptionsFilter } from './port-error.filter';
import { degradedHandle, MARKETPLACE_HANDLE_UNAVAILABLE } from './degraded-handle';

const host = () => { const out: { status?: number; body?: unknown } = {}; const res = { status: (s: number) => { out.status = s; return res; }, json: (b: unknown) => { out.body = b; return res; } }; return { out, host: { switchToHttp: () => ({ getResponse: () => res }) } as never }; };

describe('ProviderExceptionsFilter', () => {
  it('answers a degraded marketplace handle with 503 and its stable code, never 500', async () => {
    const h = degradedHandle<{ ask(): Promise<unknown> }>('availability', { ask: 'deny' });
    const e = await h.ask().catch((x) => x);
    const { out, host: ctx } = host();
    new ProviderExceptionsFilter().catch(e, ctx);
    expect(out.status).toBe(503);
    expect(out.body).toMatchObject({ code: MARKETPLACE_HANDLE_UNAVAILABLE });
  });
  it('leaves every other error to the shared filter (unknown error stays 500 INTERNAL_ERROR)', () => {
    const { out, host: ctx } = host();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    new ProviderExceptionsFilter().catch(new Error('boom'), ctx);
    expect(out.status).toBe(500);
    expect(out.body).toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});
