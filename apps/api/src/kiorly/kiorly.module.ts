import { Global, Module } from '@nestjs/common';
import { CLINIC_LINK } from '@kiorly/platform/common/clinic-link';
import { OPS_CLINIC_CIRCUITS } from '@kiorly/platform/common/ports/ops-zone.port';
import { KiorlyClient } from './kiorly.client';

@Global()
@Module({ providers: [KiorlyClient, { provide: OPS_CLINIC_CIRCUITS, useExisting: KiorlyClient }, { provide: CLINIC_LINK, useExisting: KiorlyClient }], exports: [KiorlyClient, OPS_CLINIC_CIRCUITS, CLINIC_LINK] })
export class KiorlyModule {}
