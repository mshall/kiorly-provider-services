import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';

/** Read port of the tables this module owns (ImagingFacilityRecord): shared code reads them through ZoneReads, never through Prisma (boundary rule R4). Read-only view of the owner's own delegate. */
@Injectable()
export class ImagingZoneReads implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly reads: ZoneReads) {}
  onModuleInit(): void {
    this.reads.provide('ImagingFacilityRecord', this.prisma.imagingFacilityRecord);
  }
}
