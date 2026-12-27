import { Module } from '@nestjs/common';
import { STORAGE } from '@kiorly/platform/common/storage';
import { platform } from '@kiorly/platform';
import { DocumentIntelService } from './document-intel.service';

/** W346 document intelligence: engine resolution (LOCAL first, explicit UNAVAILABLE), analysis, review and retention. Consumed by the partner onboarding service. */
@Module({ providers: [DocumentIntelService, { provide: STORAGE, useFactory: () => platform.storageAdapter() }], exports: [DocumentIntelService] })
export class DocumentIntelModule {}
