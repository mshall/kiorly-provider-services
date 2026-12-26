import { isDatabaseUnavailableError, SERVICE_UNAVAILABLE_CODE } from './db-unavailable-error';
import { ProviderExceptionsFilter } from './port-error.filter';
import { BadRequestException } from '@nestjs/common';

const named = (name: string, extra: Record<string, unknown> = {}, message = 'x') => Object.assign(new Error(message), { name }, extra);
const host = () => { const out: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } = { headers: {} }; const res = { setHeader: (k: string, v: string) => { out.headers[k] = v; }, status: (s: number) => { out.status = s; return res; }, json: (b: Record<string, unknown>) => { out.body = b; return res; } }; return { out, host: { switchToHttp: () => ({ getResponse: () => res }) } as never }; };

describe('database unavailable mapping (W569, P5 V4 case 2)', () => {
  it.each(['P1001', 'P1002', 'P1008', 'P1017', 'P2024'])('Prisma %s answers 503 SERVICE_UNAVAILABLE with Retry-After', (code) => {
    const { out, host: h } = host();
    new ProviderExceptionsFilter().catch(named('PrismaClientKnownRequestError', { code }, `Invalid \`prisma.x.create()\` invocation: db.internal.example:5432 ${code}`), h);
    expect(out.status).toBe(503);
    expect(out.body).toMatchObject({ code: SERVICE_UNAVAILABLE_CODE, retryAfterSec: 5 });
    expect(out.headers['Retry-After']).toBe('5');
    expect(JSON.stringify(out.body)).not.toMatch(/prisma|5432|db\.internal/i); // nothing internal leaks
  });
  it('PrismaClientInitializationError (first connection failed) answers 503', () => {
    const { out, host: h } = host();
    new ProviderExceptionsFilter().catch(named('PrismaClientInitializationError', { errorCode: 'P1001' }), h);
    expect(out.status).toBe(503);
  });
  it.each(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', '57P01', '57P03', '53300', '08006'])('driver code %s answers 503', (code) => {
    expect(isDatabaseUnavailableError(Object.assign(new Error('boom'), { code }))).toBe(true);
  });
  it('a driver adapter error wrapping the cause, and adapter kinds, answer 503', () => {
    expect(isDatabaseUnavailableError(named('DriverAdapterError', {}, 'adapter failed'))).toBe(false);
    expect(isDatabaseUnavailableError(named('DriverAdapterError', { cause: { kind: 'ConnectionClosed' } }))).toBe(true);
    expect(isDatabaseUnavailableError(named('DriverAdapterError', { cause: { cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) } }))).toBe(true);
  });
  it.each(['Connection terminated unexpectedly', 'timeout exceeded when trying to connect', "Can't reach database server at `h:5432`", 'terminating connection due to administrator command'])('known connection message "%s" answers 503', (m) => {
    expect(isDatabaseUnavailableError(new Error(m))).toBe(true);
  });
  it('negative: other errors are unchanged (unknown stays 500 INTERNAL_ERROR, client faults stay 4xx, HttpException untouched)', () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const f = new ProviderExceptionsFilter();
    for (const [ex, status, code] of [
      [new Error('boom'), 500, 'INTERNAL_ERROR'],
      [new TypeError('x is not a function'), 500, 'INTERNAL_ERROR'],
      [named('PrismaClientKnownRequestError', { code: 'P2002' }), 409, 'CONFLICT'],
      [named('PrismaClientKnownRequestError', { code: 'P2025' }), 404, 'NOT_FOUND'],
      [named('PrismaClientKnownRequestError', { code: 'P2034' }), 500, 'INTERNAL_ERROR'],
      [new BadRequestException('Connection refused is the message here'), 400, undefined],
    ] as const) {
      const { out, host: h } = host();
      f.catch(ex, h);
      expect(out.status).toBe(status);
      if (code) expect(out.body).toMatchObject({ code });
      expect(out.headers['Retry-After']).toBeUndefined();
    }
  });
});
