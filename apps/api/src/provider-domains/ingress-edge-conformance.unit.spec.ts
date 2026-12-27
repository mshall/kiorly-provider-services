import { INGRESS_HEADERS, signIngress, verifyIngress } from './resolver-core';

/**
 * Conformance with the platform edge function (kiorly-clinic, infra/tofu/modules/aws/provider-site-edge/host-header.js.tftpl): the same fixed vector is asserted there.
 * Fixture key only.
 */
const KEY = 'fixture-ingress-secret-0123456789abcdef';
const EDGE_ID = 'kiorly-provider-sites-test';
const TS = 1800000000;
const SIG = 'dO0OCVn9Mfj3O4KqHckE9tbAeoUTkQ3vKLydZikNXvQ';
const HOST = 'dr-demo.test.kiorly.com';
const edgeHeaders = { [INGRESS_HEADERS.host]: HOST, [INGRESS_HEADERS.id]: EDGE_ID, [INGRESS_HEADERS.ts]: String(TS), [INGRESS_HEADERS.sig]: SIG };
const at = new Date(TS * 1000);

describe('edge ingress conformance', () => {
  it('accepts exactly what the edge function sends', () => {
    expect(signIngress(KEY, HOST, EDGE_ID, TS)).toBe(SIG);
    expect(verifyIngress(edgeHeaders, [KEY], at)).toEqual({ ok: true, host: HOST, edgeId: EDGE_ID });
  });
  it('refuses the earlier unsigned host and static secret headers, and an unsigned edge host', () => {
    expect(verifyIngress({ host: HOST, 'x-kiorly-viewer-host': HOST, 'x-kiorly-edge-secret': KEY }, [KEY], at)).toEqual({ ok: false, reason: 'MISSING_HEADERS' });
    expect(verifyIngress({ [INGRESS_HEADERS.host]: HOST, 'x-kiorly-edge-secret': KEY }, [KEY], at)).toEqual({ ok: false, reason: 'MISSING_HEADERS' });
  });
  it('refuses a changed host, a stale signature and no configured key', () => {
    expect(verifyIngress({ ...edgeHeaders, [INGRESS_HEADERS.host]: 'other.test.kiorly.com' }, [KEY], at)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    expect(verifyIngress(edgeHeaders, [KEY], new Date((TS + 121) * 1000))).toEqual({ ok: false, reason: 'STALE_OR_FUTURE' });
    expect(verifyIngress(edgeHeaders, [], at)).toEqual({ ok: false, reason: 'MISSING_HEADERS' });
  });
});
