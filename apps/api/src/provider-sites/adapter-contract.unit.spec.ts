import { AdapterError, AdapterGateway, OPERATIONS, checkAdapterDeclaration, rejectClientPrice, type VerticalAdapter } from './adapter-contract';
import { fakeAdapter } from './testkit';
import { PRODUCTS, type ProductKey } from './site-model';

const scope = (product: ProductKey) => ({ siteId: 's1', organizationId: 'orgA', branchId: null, product, source: 'DIRECT' as const });
const guest = { kind: 'GUEST' as const };
const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return e instanceof AdapterError ? e.code : `ERR:${(e as Error).message}`; } };

describe('V6-B adapter contract', () => {
  it('a conforming adapter exists for each of the six products and the gateway routes by product', async () => {
    const g = new AdapterGateway(); const ads = PRODUCTS.map((p) => fakeAdapter(p));
    ads.forEach((a) => g.register(a));
    for (const p of PRODUCTS) { expect(g.has(p)).toBe(true); await g.call(scope(p), 'PUBLIC_CATALOG', { locale: 'ar', actor: guest }, {}); }
    expect(ads.every((a) => a.calls.length === 1)).toBe(true);
  });
  it('declaration is checked: undeclared, declared-but-missing, implemented-but-undeclared, missing reason, request without quote', () => {
    const a = fakeAdapter('CLINIC') as VerticalAdapter;
    expect(checkAdapterDeclaration(a)).toEqual([]);
    expect(checkAdapterDeclaration({ ...a, operations: { ...a.operations, QUOTE: undefined as never } })).toContain('UNDECLARED:QUOTE');
    expect(checkAdapterDeclaration({ ...a, catalog: undefined })).toContain('DECLARED_BUT_MISSING:PUBLIC_CATALOG');
    expect(checkAdapterDeclaration({ ...a, operations: { ...a.operations, CANCEL: { support: 'UNSUPPORTED', reason: 'x' } } })).toContain('IMPLEMENTED_BUT_UNDECLARED:CANCEL');
    expect(checkAdapterDeclaration({ ...fakeAdapter('LAB', { CANCEL: ' ' }) })).toContain('REASON_REQUIRED:CANCEL');
    expect(checkAdapterDeclaration(fakeAdapter('LAB', { QUOTE: 'no quotes' }))).toContain('REQUEST_NEEDS_QUOTE');
    expect(() => new AdapterGateway().register({ ...a, contractVersion: 'v0' as never })).toThrow(AdapterError);
    const g = new AdapterGateway(); g.register(a); expect(() => g.register(fakeAdapter('CLINIC'))).toThrow(/twice/);
  });
  it('an unsupported operation answers UNSUPPORTED with the declared reason, never a fake success', async () => {
    const g = new AdapterGateway(); g.register(fakeAdapter('DENTAL', { PAYMENT_REFERENCE: 'payments are taken at the clinic' }));
    await expect(g.call(scope('DENTAL'), 'PAYMENT_REFERENCE', { locale: 'en', actor: guest, idempotencyKey: 'k-1' }, { requestId: 'r' })).rejects.toMatchObject({ code: 'UNSUPPORTED', message: 'payments are taken at the clinic' });
    expect(await code(new AdapterGateway().call(scope('LAB'), 'PUBLIC_CATALOG', { locale: 'en', actor: guest }, {}))).toBe('NO_ADAPTER');
  });
  it('client prices are rejected at any depth; the client names a quote', async () => {
    const g = new AdapterGateway(); g.register(fakeAdapter('PHARMACY'));
    for (const bad of [{ price: 1 }, { items: [{ ref: 'a', unitPrice: 5 }] }, { nested: { deep: { Total: 1 } } }, { currency: 'EGP' }]) expect(() => rejectClientPrice(bad)).toThrow(AdapterError);
    expect(await code(g.call(scope('PHARMACY'), 'REQUEST', { locale: 'ar', actor: guest, idempotencyKey: 'k-price-1' }, { quoteId: 'q-1', payload: { total: 1 } }))).toBe('CLIENT_PRICE_REJECTED');
    expect(await code(g.call(scope('PHARMACY'), 'REQUEST', { locale: 'ar', actor: guest, idempotencyKey: 'k-price-2' }, { quoteId: 'q-1' }))).toBe('OK');
  });
  it('mutating operations need a key; same key and input replays once; different input is refused', async () => {
    const g = new AdapterGateway(); const a = fakeAdapter('CLINIC'); g.register(a);
    expect(await code(g.call(scope('CLINIC'), 'REQUEST', { locale: 'en', actor: guest }, { quoteId: 'q-1' }))).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const first = await g.call(scope('CLINIC'), 'REQUEST', { locale: 'en', actor: guest, idempotencyKey: 'dup-key-1' }, { quoteId: 'q-1', contact: { a: '1', b: '2' } });
    const second = await g.call(scope('CLINIC'), 'REQUEST', { locale: 'en', actor: guest, idempotencyKey: 'dup-key-1' }, { contact: { b: '2', a: '1' }, quoteId: 'q-1' });
    expect(second).toBe(first); expect(a.calls.filter((c) => c === 'request')).toHaveLength(1);
    expect(await code(g.call(scope('CLINIC'), 'REQUEST', { locale: 'en', actor: guest, idempotencyKey: 'dup-key-1' }, { quoteId: 'q-2' }))).toBe('IDEMPOTENCY_MISMATCH');
    // concurrent duplicates: still one adapter effect per key once the first result is stored
    const par = await Promise.all([1, 2, 3].map(() => g.call(scope('CLINIC'), 'CONFIRM', { locale: 'en', actor: guest, idempotencyKey: 'par-key-1' }, { requestId: 'r1' })));
    expect(new Set(par.map((x) => JSON.stringify(x))).size).toBe(1);
  });
  it('idempotency keys are scoped per site and operation', async () => {
    const g = new AdapterGateway(); const a = fakeAdapter('CLINIC'); g.register(a);
    await g.call(scope('CLINIC'), 'REQUEST', { locale: 'en', actor: guest, idempotencyKey: 'same-key-1' }, { quoteId: 'q-1' });
    await g.call({ ...scope('CLINIC'), siteId: 's2' }, 'REQUEST', { locale: 'en', actor: guest, idempotencyKey: 'same-key-1' }, { quoteId: 'q-1' });
    expect(a.calls.filter((c) => c === 'request')).toHaveLength(2);
  });
  it('scope and source come from the server: the adapter sees the site, organisation, branch and DIRECT source, and a correlation id', async () => {
    const g = new AdapterGateway(undefined, () => 'generated-corr'); const seen: unknown[] = [];
    const a = fakeAdapter('LAB'); a.catalog = async (c) => { seen.push(c); return { items: [], nextCursor: null }; }; g.register(a);
    await g.call({ siteId: 's9', organizationId: 'orgZ', branchId: 'br-1', product: 'LAB', source: 'DIRECT' }, 'PUBLIC_CATALOG', { locale: 'fr', actor: guest }, {});
    expect(seen[0]).toMatchObject({ siteId: 's9', organizationId: 'orgZ', branchId: 'br-1', source: 'DIRECT', correlationId: 'generated-corr', locale: 'fr' });
  });
  it('result shape is enforced: quote must be complete with mandatory fees inside the total; request ack must be typed; handoff must be https with audience', async () => {
    const g = new AdapterGateway(); const a = fakeAdapter('RADIOLOGY');
    a.quote = async () => ({ quoteId: 'q', total: { amountMinor: 100, currency: 'EGP' }, mandatoryFees: [{ code: 'F', amount: { amountMinor: 500, currency: 'EGP' } }], durationMinutes: null, validUntil: 'x', estimate: true, cancellationTerms: null });
    a.request = async () => ({ requestId: 'r', correlationId: 'c', state: 'PAID' as never, expectedResponse: null, paymentRequired: false, reservationExpiresAt: null });
    a.portalHandoff = async (c) => ({ url: 'http://insecure.example/x', expiresAt: 'x', audience: { siteId: c.siteId, branchId: null } });
    g.register(a);
    expect(await code(g.call(scope('RADIOLOGY'), 'QUOTE', { locale: 'en', actor: guest }, { serviceRefs: ['a'] }))).toBe('CONTRACT_VIOLATION');
    expect(await code(g.call(scope('RADIOLOGY'), 'REQUEST', { locale: 'en', actor: guest, idempotencyKey: 'shape-key-1' }, { quoteId: 'q' }))).toBe('CONTRACT_VIOLATION');
    expect(await code(g.call(scope('RADIOLOGY'), 'PORTAL_HANDOFF', { locale: 'en', actor: guest }, {}))).toBe('CONTRACT_VIOLATION');
  });
  it('adapter exceptions become ADAPTER_FAILED and a failed mutation is not stored as success', async () => {
    const g = new AdapterGateway(); const a = fakeAdapter('NURSING'); let fail = true;
    a.request = async () => { if (fail) throw new Error('boom'); return { requestId: 'r', correlationId: 'c', state: 'RECEIVED' as const, expectedResponse: null, paymentRequired: false, reservationExpiresAt: null }; };
    g.register(a);
    expect(await code(g.call(scope('NURSING'), 'REQUEST', { locale: 'en', actor: guest, idempotencyKey: 'retry-key-1' }, { quoteId: 'q' }))).toBe('ADAPTER_FAILED');
    fail = false;
    expect(await code(g.call(scope('NURSING'), 'REQUEST', { locale: 'en', actor: guest, idempotencyKey: 'retry-key-1' }, { quoteId: 'q' }))).toBe('OK');
  });
  it('contract lists all eleven operations from the specification', () => { expect(OPERATIONS).toHaveLength(11); });
});
