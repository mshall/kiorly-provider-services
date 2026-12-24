'use strict';
// REAL Kiorly Clinic API (its compiled AppModule on its own database), plus control commands for the driver. Synthetic data only.
const { createRequire } = require('node:module');
const { join } = require('node:path');
const serve = require('./agent-server.cjs');
const api = process.env.B16_CLINIC_API;
const req = createRequire(join(api, 'package.json'));
const dist = (p) => require(join(api, 'dist/src', p));

(async () => {
  req('reflect-metadata');
  const { NestFactory } = req('@nestjs/core');
  const { RequestMethod } = req('@nestjs/common');
  const app = await NestFactory.create(dist('app.module').AppModule, { rawBody: true, logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: [{ path: 'marketplace/v1/(.*)', method: RequestMethod.ALL }] });
  app.useGlobalPipes(new (dist('common/lenient-dto').AppValidationPipe)());
  await app.listen(Number(process.env.B16_CLINIC_PORT), '127.0.0.1');
  const prisma = app.get(dist('prisma/prisma.service').PrismaService);
  const orders = app.get(dist('clinical/lab-orders.service').LabOrdersService, { strict: false });
  const shares = app.get(dist('marketplace/record-share.service').RecordShareService, { strict: false });
  const dispatcher = app.get(dist('messaging/outbox-dispatcher.service').OutboxDispatcherService, { strict: false });
  const clients = app.get(dist('marketplace/platform-integration-client.service').PlatformIntegrationClientService, { strict: false });
  const jwt = (u) => ({ userId: u.id, tenantId: u.tenantId, role: u.role, email: u.email });
  const userOf = async (id) => jwt(await prisma.user.findUniqueOrThrow({ where: { id } }));
  let n = 0;

  await serve({
    // one synthetic organisation: two branches, one verified and one unverified physician, one catalogue test
    async seed({ tag }) {
      const stamp = `${Date.now()}${n++}`;
      const market = (await prisma.market.findFirst({ where: { code: 'EG' } })) ?? (await prisma.market.create({ data: { code: 'EG', name: 'Egypt', nameAr: 'مصر', defaultCurrency: 'EGP', defaultTimezone: 'Africa/Cairo' } }));
      const tenantId = (await prisma.tenant.create({ data: { name: `B16 ${tag} ${stamp}`, marketId: market.id, deploymentCell: 'frankfurt', baseCurrency: 'EGP' } })).id;
      const branch = async (s) => (await prisma.clinic.create({ data: { tenantId, nameEn: `B16 Clinic ${tag}${s}`, nameAr: 'عيادة', addressEn: 'x', addressAr: 'ا', country: 'EG', city: 'Cairo', locationUrl: 'https://maps.example/x', timezone: 'Africa/Cairo', phone: '201000000001', email: `b16.${tag}.${s}.${stamp}@example.test`, licenseNumber: `EG-B16-${tag}-${s}-${stamp}`, defaultCurrency: 'EGP' } })).id;
      const clinicId = await branch('1');
      const patientId = (await prisma.patient.create({ data: { tenantId, mrn: `B16-${stamp}`, firstNameEn: 'Synthetic', lastNameEn: `Patient${tag}`, gender: 'M', phone: `2012${stamp.slice(-8)}`, homeBranchId: clinicId } })).id;
      const doctor = async (s, verified) => {
        const u = await prisma.user.create({ data: { tenantId, email: `b16-${tag}-${s}-${stamp}@example.test`, passwordHash: 'x', displayName: `Dr ${s} ${tag}`, role: 'PHYSICIAN', profession: 'PHYSICIAN' } });
        if (verified) await prisma.clinicianVerification.create({ data: { userId: u.id, tenantId, status: 'VERIFIED', verifiedProfession: 'PHYSICIAN', nextReverifyAt: new Date(Date.now() + 90 * 86_400_000), verifiedAt: new Date(), syndicateNumber: `SYN-${tag}-${u.id.slice(-4)}` } });
        return u.id;
      };
      const catalogItemId = (await prisma.serviceCatalogItem.create({ data: { tenantId, code: 'CBC', nameEn: 'Complete blood count', nameAr: 'صورة دم', category: 'LAB' } })).id;
      return { tenantId, clinicId, otherClinicId: await branch('2'), patientId, doctorId: await doctor('verified', true), unverifiedDoctorId: await doctor('unverified', false), catalogItemId };
    },
    async client() { return clients.createClient(`B16 Passport ${Date.now()}`); },
    async consent({ tenantId, patientId, granted }) { await shares.upsertFromClinic(tenantId, patientId, [{ scope: 'LAB_RESULTS', granted }]); return { granted }; },
    async draft({ tenantId, clinicId, patientId, catalogItemId, userId }) { const o = await orders.createDraft(tenantId, await userOf(userId), { clinicId, patientId, tests: [{ catalogItemId }] }); return { orderId: o.id }; },
    async issue({ tenantId, userId, orderId }) { const r = await orders.issue(tenantId, await userOf(userId), orderId, { acknowledgeDuplicates: true }); return { alreadyIssued: r.alreadyIssued, version: r.version, digestSha256: r.digestSha256 }; },
    async cancel({ tenantId, userId, orderId }) { await orders.cancel(tenantId, await userOf(userId), orderId, { reasonCode: 'ISSUED_IN_ERROR', reason: 'synthetic cancellation' }); return {}; },
    // the Clinic sends an already delivered order event again (same eventId), as an outbox retry after a lost response would
    async redeliver({ tenantId }) { return prisma.outboxEvent.updateMany({ where: { tenantId, type: 'LabOrderIssued', status: 'SENT' }, data: { status: 'PENDING', nextAttemptAt: new Date(), sentAt: null } }); },
    async dispatch() { return dispatcher.processBatch(100); },
    async outbox({ tenantId }) { return prisma.outboxEvent.findMany({ where: { tenantId }, select: { type: true, status: true, target: true }, orderBy: { createdAt: 'asc' } }); },
    async order({ orderId }) {
      const o = await prisma.clinicalOrder.findUniqueOrThrow({ where: { id: orderId } });
      const imports = await prisma.labResultImport.findMany({ where: { orderId }, select: { status: true, reportVersion: true, secureLink: true, patientId: true, tenantId: true } });
      const values = await prisma.labResultValue.count({ where: { orderId } });
      return { status: o.status, labStatus: o.labStatus, labOrderRef: o.labOrderRef, clinicId: o.clinicId, tenantId: o.tenantId, imports, values };
    },
  });
})().catch((e) => { console.error(e); process.exit(1); });
