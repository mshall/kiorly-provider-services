import { Module } from '@nestjs/common';
import { STORAGE, storageAdapter } from '@kiorly/platform/common/storage';
import { DocumentIntelService } from './document-intel.service';

/** W346 document intelligence: engine resolution (LOCAL first, explicit UNAVAILABLE), analysis, review and retention. Consumed by the partner onboarding service. */
@Module({ providers: [DocumentIntelService, { provide: STORAGE, useFactory: storageAdapter }], exports: [DocumentIntelService] })
export class DocumentIntelModule {}
