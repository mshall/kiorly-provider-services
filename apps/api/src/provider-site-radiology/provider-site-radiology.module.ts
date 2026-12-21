import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { ControlPlaneModule, FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { IMAGING_PORT, type ImagingPort } from '../imaging/imaging-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderSiteBookingModule, ProviderSiteBookingService } from '../provider-site-booking/provider-site-booking-public';
import { AdapterGateway, ProductBindingRegistry, ProviderSitesModule } from '../provider-sites/provider-sites-public';
import { ImagingPortCentre } from './imaging-port-centre';
import { PrismaRadiologySiteStore } from './prisma-store';
import { RadiologyAdapter } from './radiology-site.adapter';
import { RadiologyBinding } from './radiology-site.binding';
import { MockPaymentReference, NotConfiguredVault, QuarantineOnlyScanner } from './radiology-site.defaults';
import type { RadiologyCentrePort, RadiologySiteStore } from './radiology-site.ports';
import { RadiologySiteService } from './radiology-site.service';

export const RadiologySiteStoreToken = Symbol('RADIOLOGY_SITE_STORE');
export const RadiologyCentreToken = Symbol('RADIOLOGY_SITE_CENTRE');

/**
 * V6-I: the Radiology adapter for the provider-sites engine. Registers a RADIOLOGY ProductBinding (My Website) and a VerticalAdapter (public journey) at init. Service-only (no HTTP route):
 * the renderer and the staff surfaces call RadiologySiteService. It does nothing while PROVIDER_SITES_ENABLED is OFF, and a binding entitles nothing while `radiology.passport_portal_v1` is OFF.
 */
@Module({
  imports: [PrismaModule, ProviderSitesModule, ProviderSiteBookingModule, ControlPlaneModule],
  providers: [
    { provide: RadiologySiteStoreToken, inject: [PrismaService], useFactory: (db: PrismaService) => new PrismaRadiologySiteStore(db) },
    { provide: RadiologyCentreToken, inject: [IMAGING_PORT], useFactory: (p: ImagingPort) => new ImagingPortCentre(p) },
    {
      provide: RadiologySiteService, inject: [RadiologySiteStoreToken, RadiologyCentreToken, FlagsService, ProviderSiteBookingService],
      useFactory: (store: RadiologySiteStore, centre: RadiologyCentrePort, flags: FlagsService, booking: ProviderSiteBookingService) => new RadiologySiteService({
        store, centre, payments: new MockPaymentReference(), scanner: new QuarantineOnlyScanner(), vault: new NotConfiguredVault(),
        flags: { isOn: (key, orgId) => flags.isEnabled(key, { orgId }) },
        handoff: {
          issuePortal: async (i) => {
            const host = (() => { try { return new URL(process.env.PROVIDER_SITE_PLATFORM_ORIGIN ?? '').host; } catch { return ''; } })();
            const r = await booking.issueHandoff({ siteId: i.siteId, intent: 'PORTAL', returnPath: i.returnPath, facts: { siteServes: true, canonicalHost: host || null, callerSub: i.callerSub } });
            return r.ok ? { ok: true, url: r.url, expiresAt: r.record.expiresAt.toISOString() } : { ok: false, code: r.code };
          },
        },
        viewerOrigins: (process.env.RADIOLOGY_VIEWER_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      }),
    },
  ],
  exports: [RadiologySiteService],
})
export class ProviderSiteRadiologyModule implements OnModuleInit {
  constructor(private readonly gateway: AdapterGateway, private readonly bindings: ProductBindingRegistry, private readonly svc: RadiologySiteService, private readonly flags: FlagsService, private readonly prisma: PrismaService, @Inject(RadiologyCentreToken) private readonly centre: RadiologyCentrePort) {}
  onModuleInit(): void {
    const store = new PrismaRadiologySiteStore(this.prisma);
    if (!this.gateway.has('RADIOLOGY')) this.gateway.register(new RadiologyAdapter(this.svc, store));
    this.bindings.register(new RadiologyBinding(store, this.centre, { isOn: (k, o) => this.flags.isEnabled(k, { orgId: o }) }));
  }
}
