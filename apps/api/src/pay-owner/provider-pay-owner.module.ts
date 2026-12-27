import { Logger, Module } from '@nestjs/common';
import { payOwnerPort } from '@kiorly/platform/pay-owner-port';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { providerPayOwnerRoute } from './provider-pay-owner-route';

/**
 * AH-C2 F1 lift (W544): the Provider does not own the Pay ledger once its database is its own (the row guard `kiorly.pay_ledger_guard=deny` refuses every money write with 503 PAY_LEDGER_NOT_OWNED_HERE).
 * With `PAY_OWNER_PORT_REMOTE=true` the money-writing PayService methods of this process go to the central Pay owner over the signed `pay-owner` port (idempotent, tenant scoped, no card data) and nothing is
 * written on this database. Unset or false (the default): nothing changes, this process is the Pay owner exactly as before. Mounted by `src/app.module.ts`; imports no Pay runtime value (the embedded-callers register is unchanged).
 */
const log = new Logger('ProviderPayOwner');
if ((process.env.PAY_OWNER_PORT_REMOTE ?? '').trim().toLowerCase() === 'true') log.log('PAY_OWNER_PORT_REMOTE=true: money operations are routed to the Pay owner; nothing is written to this database');

@Module({
  imports: [payOwnerPort.PayOwnerPortModule.register({ route: { inject: [PrismaService], useFactory: (prisma: PrismaService) => providerPayOwnerRoute(prisma) } })],
})
export class ProviderPayOwnerModule {}
