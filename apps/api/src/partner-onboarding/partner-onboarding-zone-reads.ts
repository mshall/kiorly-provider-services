import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';

/** Read port of the tables this module owns (PartnerConnection, and since F-01 / D10 the partner registry PartnerRegistration): shared code reads them through ZoneReads, never through Prisma (boundary rule R4). Read-only view of the owner's own delegate. */
@Injectable()
export class PartnerOnboardingZoneReads implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly reads: ZoneReads) {}
  onModuleInit(): void {
    this.reads.provide('PartnerConnection', this.prisma.partnerConnection);
    this.reads.provide('PartnerRegistration', this.prisma.partnerRegistration); // F-01 / D10: the registry is provider-owned; the Marketplace reads it through this port
  }
}
