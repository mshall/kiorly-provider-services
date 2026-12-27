'use strict';
// REAL Kiorly Lab API (its own AppModule and database), booted with the Lab's own test helpers, plus control commands for the driver. Synthetic data only.
const { join } = require('node:path');
const serve = require('./agent-server.cjs');
const api = process.env.B16_LAB_API;
const H = require(join(api, 'test/helpers/app'));

(async () => {
  const t = await H.bootApp();
  const labs = new Map();
  await serve({
    // one synthetic lab organisation connected to Passport (integration client KIORLY_BOOKING whose callback is the Passport service)
    async setup({ passportUrl }) {
      const lab = await H.makeLab(t);
      await t.prisma.tenant.update({ where: { id: lab.orgId }, data: { integrationMode: 'INTEGRATED', marketplaceEnabled: true } });
      const c = await H.call(t, 'POST', '/integration-clients', { token: lab.tokens.OWNER, body: { source: 'KIORLY_BOOKING', kiorlyBaseUrl: passportUrl } });
      if (c.status !== 201) throw new Error(`client: ${c.status} ${JSON.stringify(c.body)}`);
      labs.set(lab.orgId, lab);
      return { baseUrl: t.base, orgId: lab.orgId, labId: lab.labId, key: c.body.key, secret: c.body.secret, webhookSecret: c.body.webhookSecret };
    },
    async order({ orgId, orderId }) {
      const o = await t.prisma.labOrder.findFirst({ where: { id: orderId, orgId }, include: { items: { include: { test: true } } } });
      return o ? { status: o.status, source: o.source, electronicOrderId: o.electronicOrderId, tests: o.items.map((i) => i.test.code) } : null;
    },
    async counts({ orgId }) { return { orders: await t.prisma.labOrder.count({ where: { orgId } }), electronic: await t.prisma.electronicLabOrder.count({ where: { orgId } }) }; },
    async electronic({ orgId }) { return t.prisma.electronicLabOrder.findMany({ where: { orgId }, select: { labOrderId: true, version: true, status: true }, orderBy: [{ labOrderId: 'asc' }, { version: 'asc' }] }); },
    // the Lab's own workflow: collect, QC, enter, validate, sign, release
    async release({ orgId, orderId, channels }) {
      const lab = labs.get(orgId);
      // reception verifies two identifiers before anything is collected (KLORD03), as for any order that arrives from outside
      const v = await H.call(t, 'POST', `/orders/${orderId}/verify-identity`, { token: lab.tokens.RECEPTION, body: { identifiersChecked: ['phone', 'externalId'] } });
      if (v.status >= 300) throw new Error(`verify identity: ${v.status} ${JSON.stringify(v.body)}`);
      // reception completes the record the booking could not carry (sex, date of birth) before a specimen is taken
      const lo = await t.prisma.labOrder.findFirstOrThrow({ where: { id: orderId, orgId } });
      const u = await H.call(t, 'PUT', `/patients/${lo.patientId}`, { token: lab.tokens.RECEPTION, body: { sex: 'F', dateOfBirth: '1990-05-10' } });
      if (u.status >= 300) throw new Error(`patient update: ${u.status} ${JSON.stringify(u.body)}`);
      const o = (await H.call(t, 'GET', `/orders/${orderId}`, { token: lab.tokens.RECEPTION })).body;
      const r = await H.releaseOrder(t, lab, { orderId, order: o, specimens: o.specimens.map((s) => ({ id: s.id, barcode: s.barcode })) }, { channels });
      return { reportId: r.reportId };
    },
    async marketplace({ orgId, on }) { await t.prisma.tenant.update({ where: { id: orgId }, data: { marketplaceEnabled: on, participationSetAt: new Date() } }); return { on }; },
    async redeliver({ orgId }) { return t.prisma.outboxEvent.updateMany({ where: { orgId, status: 'SENT' }, data: { status: 'PENDING', nextAttemptAt: new Date(), sentAt: null } }); },
    async dispatch() { return t.outbox.dispatchDue(new Date(Date.now() + 1000), 200); },
    async outbox({ orgId }) { return (await t.prisma.outboxEvent.findMany({ where: { orgId }, orderBy: { occurredAt: 'asc' } })).map((e) => ({ type: e.type, status: e.status, target: e.target, lastError: e.lastError })); },
  });
})().catch((e) => { console.error(e); process.exit(1); });
