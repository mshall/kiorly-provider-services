import { EmbedHandlers } from './embed.controller';

/**
 * Flag-gated embed language (P3 row 2): platform.i18n_fr / platform.i18n_es are LAUNCH_LOCKED and OFF. With them OFF an embed asked for
 * fr/es keeps the approved English shell and the ar/en handshake. Only when the read-only flag evaluation says ON does the MACHINE_DRAFT
 * fr/es copy become selectable. No test here writes a flag.
 */
function rig(flagsOn: { fr?: boolean; es?: boolean }) {
  const on = { fr: flagsOn.fr === true, es: flagsOn.es === true };
  const flags = {
    evaluate: async () => ({ effective: true, reason: 'ON', scope: 'GLOBAL' }),
    isEnabled: async (key: string) => (key === 'platform.i18n_fr' ? on.fr : key === 'platform.i18n_es' ? on.es : false),
  };
  const regs = {
    resolve: async () => ({ orgRef: 'org-1', orgSlug: 'nile-clinic', origins: ['https://clinic.example'], status: 'ACTIVE' }),
    effectiveOrigins: () => ['https://clinic.example'],
  };
  const audit = { denied: async () => undefined };
  const assets = {
    ready: () => true,
    appFiles: () => ({ main: 'main-x.js', css: 'style-x.css', callback: 'callback-x.js' }),
    sdkFile: () => ({ manifest: { version: '1.0.0', path: '/v1/abc/sdk.js', integrity: 'sha384-test' }, etag: 'x', body: '' }),
  };
  const policy = { get: async () => ({ sessionTokenTtlSeconds: 300, sdkCacheSeconds: 300 }) };
  const h = new EmbedHandlers(flags as never, regs as never, audit as never, assets as never, policy as never);
  const call = async (handler: (req: never, res: never) => Promise<void> | void, req: Record<string, unknown>) => {
    const out = { status: 0, headers: {} as Record<string, string>, body: '' };
    const res: Record<string, unknown> = {
      headersSent: false, req,
      status(code: number) { out.status = code; return res; },
      set(headers: Record<string, string>) { Object.assign(out.headers, headers); return res; },
      type() { return res; },
      send(body: string) { out.body = body; return res; },
      end() { return res; },
      json(body: unknown) { out.body = JSON.stringify(body); return res; },
    };
    await handler(req as never, res as never);
    return out;
  };
  return { h, call };
}

const shellReq = (query: Record<string, string> = {}, headers: Record<string, string> = {}) => ({
  query, params: { orgSlug: 'nile-clinic' }, protocol: 'http',
  headers: { host: 'localhost:4000', referer: 'https://clinic.example', 'sec-fetch-dest': 'iframe', ...headers },
});

const bootOf = (body: string): Record<string, unknown> => {
  const m = body.match(/<script type="application\/json" id="kx-boot">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('no boot block');
  return JSON.parse(m[1]!) as Record<string, unknown>;
};

describe('provider embed locale gate (launch-locked platform.i18n_fr / platform.i18n_es)', () => {
  it('gate OFF: ?locale=fr / es and a French Accept-Language keep the approved English shell, ar/en handshake and English title', async () => {
    const { h, call } = rig({ fr: false, es: false });
    const queries: Array<Record<string, string>> = [{ locale: 'fr' }, { locale: 'es' }, {}];
    for (const q of queries) {
      const r = await call(h.shell, shellReq(q, { 'accept-language': 'fr-FR,fr;q=0.9' }));
      expect(r.status).toBe(200);
      expect(r.body).toContain('<html lang="en" dir="ltr">');
      expect(r.body).toContain('<title>Book an appointment</title>');
      expect(r.body).toMatch(/<noscript>Online booking needs JavaScript\.<\/noscript>/);
      expect(bootOf(r.body)).toMatchObject({ locale: 'en', locales: ['ar', 'en'] });
    }
    const ar = await call(h.shell, shellReq({ locale: 'ar' }));
    expect(ar.body).toContain('<html lang="ar" dir="rtl">');
    expect(bootOf(ar.body)).toMatchObject({ locale: 'ar', locales: ['ar', 'en'] });
  });

  it('gate ON: fr/es become selectable and the shell carries the MACHINE_DRAFT copy; boot lists the selectable locales', async () => {
    const { h, call } = rig({ fr: true, es: true });
    const fr = await call(h.shell, shellReq({ locale: 'fr' }));
    expect(fr.body).toContain('<html lang="fr" dir="ltr">');
    expect(fr.body).toContain('<title>Prendre rendez-vous</title>');
    expect(fr.body).toMatch(/<noscript>La réservation en ligne nécessite JavaScript\.<\/noscript>/);
    expect(bootOf(fr.body)).toMatchObject({ locale: 'fr', locales: ['ar', 'en', 'fr', 'es'] });
    const es = await call(h.shell, shellReq({}, { 'accept-language': 'es-ES,es;q=0.9' }));
    expect(es.body).toContain('<html lang="es" dir="ltr">');
    expect(es.body).toContain('<title>Reservar una cita</title>');
    expect(bootOf(es.body)).toMatchObject({ locale: 'es', locales: ['ar', 'en', 'fr', 'es'] });
  });

  it('partial gate (fr only): es falls back to English while fr is served', async () => {
    const { h, call } = rig({ fr: true, es: false });
    const es = await call(h.shell, shellReq({ locale: 'es' }));
    expect(es.body).toContain('<html lang="en" dir="ltr">');
    expect(bootOf(es.body)).toMatchObject({ locale: 'en', locales: ['ar', 'en', 'fr'] });
    const fr = await call(h.shell, shellReq({ locale: 'fr' }));
    expect(bootOf(fr.body)).toMatchObject({ locale: 'fr' });
  });

  it('popup return page follows the same gate (MACHINE_DRAFT text only when ON)', async () => {
    const off = rig({ fr: false, es: false });
    const closeOff = await off.call(off.h.callback, { query: { locale: 'fr' }, params: {}, protocol: 'http', headers: { host: 'localhost:4000' } });
    expect(closeOff.body).toContain('You can close this window.');
    const on = rig({ fr: true, es: true });
    const closeOn = await on.call(on.h.callback, { query: { locale: 'fr' }, params: {}, protocol: 'http', headers: { host: 'localhost:4000' } });
    expect(closeOn.body).toContain('Vous pouvez fermer cette fenêtre.');
    expect(closeOn.body).toContain('<html lang="fr">');
  });
});
