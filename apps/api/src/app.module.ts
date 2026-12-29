import { Module } from '@nestjs/common';
import { ContentI18nModule } from '@kiorly/platform/content-i18n/content-i18n-public';
import { ServicePortsModule, OwnerClientsModule, assertPortTransportConfig } from '@kiorly/platform/service-ports/service-ports-public';
import { ProviderPortsModule } from './provider-ports/provider-ports-public';
import { MarketplaceBridgeModule } from './marketplace-bridge/marketplace-bridge.module';
import { OpsStaffModule } from './ops-staff/ops-staff.module';
import { ProviderHealthModule } from './provider-runtime/provider-health';
import { ProviderFlagSnapshotModule } from './provider-flag-snapshot/provider-flag-snapshot.module';
import { ProviderAvailabilityModule } from './provider-availability/provider-availability.module';
import { AddressModule } from '@kiorly/platform/address/address-public';
import { HomeCareModule } from './homecare/homecare-public';
import { AuthModule } from '@kiorly/platform/auth/auth-public';
import { BookingModule } from './booking/booking-public';
import { CatalogModule } from './catalog/catalog-public';
import { ControlPlaneModule } from '@kiorly/platform/control-plane/control-plane-public';
import { EngagementModule } from '@kiorly/platform/engagement/engagement-public';
import { HealthModule } from '@kiorly/platform/health/health.module';
import { WidgetModule } from './widget/widget-public';
import { MarketModule } from '@kiorly/platform/market/market-public';
import { PolicyReadersModule } from '@kiorly/platform/policy/policy-public';
import { MessagingModule } from '@kiorly/platform/messaging/messaging-public';
import { ProviderSignalsModule } from './provider-signals/provider-signals-public';
import { ChannelConfigModule } from '@kiorly/platform/channel-config/channel-config-public';
import { ProvidersModule, ProvidersAdminModule } from '@kiorly/platform/providers/providers-public';
import { KiorlyModule } from '@kiorly/platform/kiorly-link/kiorly-public';
import { CommsModule } from '@kiorly/platform/comms/comms-public';
import { OnboardingImportModule } from './onboarding-import/onboarding-import-public';
import { PartnersModule } from '@kiorly/platform/partners/partners-public';
import { PartnerOnboardingModule } from './partner-onboarding/partner-onboarding-public';
import { ProviderApplicationsModule } from './provider-applications/provider-applications-public';
import { ControlCenterEmergencyModule } from '@kiorly/platform/ops/ops-public';
import { ProviderOpsModule } from './provider-ops/provider-ops-public';
import { ProviderProvisioningModule } from './provider-provisioning/provider-provisioning-public';
import { SitePlansModule } from './site-plans/site-plans-public';
import { CommercialOffersModule } from './commercial-offers/commercial-offers-public';
import { OutboxModule } from '@kiorly/platform/outbox/outbox-public';
import { LabModule } from './lab/lab-public';
import { ImagingModule } from './imaging/imaging-public';
import { DentalCareModule } from './dental-care/dental-care-public';
import { VerticalsModule } from './verticals/verticals-public';
import { PharmacyModule } from './pharmacy/pharmacy-public';
import { WaitlistModule } from './waitlist/waitlist-public';
import { PassportModule } from '@kiorly/platform/passport/passport-public';
import { RelationshipsModule } from '@kiorly/platform/relationships/relationships-public';
import { OrganizationRegistryModule } from '@kiorly/platform/organization-registry/organization-registry-public';
import { PatientModule } from '@kiorly/platform/patient/patient-public';
import { PatientDsarModule } from '@kiorly/platform/patient/patient-dsar.module';
import { PayModule } from '@kiorly/platform/pay/pay-public';
import { PatientPayModule } from '@kiorly/platform/patient-pay/patient-pay-public';
import { ProviderPayOwnerModule } from './pay-owner/provider-pay-owner.module';
import { FinanceDocumentsModule } from '@kiorly/platform/finance-documents/finance-documents-public';
import { ProviderDomainsModule, ProviderSubdomainsModule } from './provider-domains/provider-domains-public';
import { ProviderSitesModule } from './provider-sites/provider-sites-public';
import { ProviderSiteNursingModule } from './provider-site-nursing/provider-site-nursing-public';
import { ProviderEntitlementsModule } from './provider-entitlements/provider-entitlements-public';
import { ProviderSiteSeoModule } from './provider-site-seo/provider-site-seo-public';
import { ProviderSiteWorklistModule } from './provider-site-worklist/provider-site-worklist-public';
import { ProviderSiteJourneyModule } from './provider-site-journey/provider-site-journey-public';
import { ProviderSitePortalModule } from './provider-site-portal/provider-site-portal-public';
import { ProviderSitePageModule } from './provider-site-page/provider-site-page-public';
import { ProviderSiteDiscoveryModule } from './provider-site-discovery/provider-site-discovery-public';
import { ProviderSiteBookingModule } from './provider-site-booking/provider-site-booking-public';
import { ProviderSiteLabModule } from './provider-site-lab/provider-site-lab-public';
import { ProviderSiteRadiologyModule } from './provider-site-radiology/provider-site-radiology-public';
import { ProviderSiteClinicModule } from './provider-site-clinic/provider-site-clinic-public';
import { ProviderSiteDentalModule } from './provider-site-dental/provider-site-dental-public';
import { ProviderSitePharmacyModule } from './provider-site-pharmacy/provider-site-pharmacy-public';
import { CommissionsModule } from '@kiorly/platform/commissions/commissions-public';
import { TelemedicineModule } from './telemedicine/telemedicine-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { OnboardingKpisModule } from './onboarding-kpis/onboarding-kpis-public';
import { ProviderSuccessModule } from './provider-success/provider-success-public';
import { ProfessionalModule } from './professional/professional-public';
import { ApplicantPortalModule } from './applicant-portal/applicant-portal-public';
import { ReliabilityModule } from '@kiorly/platform/reliability/reliability-public';
import { WebhooksModule } from '@kiorly/platform/webhooks/webhooks.module';
import { WebhooksInboxAdminModule } from '@kiorly/platform/webhooks/webhooks-inbox-admin.module'; // 0.66.0 split: the 2 inbox routes (adoption note in the BC CHANGELOG)
import { ProviderRegistryModule } from './provider-registry/provider-registry-public';
import { ProviderOwnedHandlesModule } from './provider-registry/provider-owned-handles.module';
import { WebhookRoutingModule } from '@kiorly/platform/common/ports/webhook-routes';

/** The provider service root. Order matters for APP_GUARD (auth before flag guard). Marketplace-zone modules are not part of this repository: the marketplace is reached through the signed HTTP ports only. */
@Module({
  imports: [
    // service plumbing: provider health first (public route), the signed ports (this service serves booking and provider-directory; it calls the marketplace and the platform), the bridge to marketplace-owned handles
    ProviderHealthModule, ProviderFlagSnapshotModule, ProviderAvailabilityModule, ServicePortsModule, ProviderPortsModule, MarketplaceBridgeModule, OpsStaffModule,
    ...(assertPortTransportConfig().length ? [OwnerClientsModule.register(process.env)] : []), // signed HTTP clients, only when a port is remote
    PrismaModule, ContentI18nModule, WebhookRoutingModule, ProviderRegistryModule, ProviderOwnedHandlesModule, OutboxModule, MessagingModule, ChannelConfigModule, ProvidersModule, ProvidersAdminModule, MarketModule, PolicyReadersModule, AuthModule, ControlCenterEmergencyModule, ControlPlaneModule, KiorlyModule, PatientModule, PatientDsarModule, AddressModule, CatalogModule, EngagementModule, PayModule, ProviderPayOwnerModule, PatientPayModule, FinanceDocumentsModule, CommissionsModule, BookingModule, ApplicantPortalModule, ReliabilityModule, WebhooksModule, WebhooksInboxAdminModule, CommsModule, OnboardingImportModule, PartnerOnboardingModule, ProviderApplicationsModule, ProviderOpsModule, ProviderProvisioningModule, SitePlansModule, CommercialOffersModule, PassportModule, WaitlistModule, ProviderSignalsModule, PharmacyModule, LabModule, ImagingModule, DentalCareModule, VerticalsModule, PartnersModule, TelemedicineModule, HomeCareModule, WidgetModule, OnboardingKpisModule, ProviderSuccessModule, HealthModule, ProfessionalModule, RelationshipsModule, OrganizationRegistryModule, ProviderDomainsModule, ProviderSubdomainsModule, ProviderSitesModule, ProviderEntitlementsModule, ProviderSiteSeoModule, ProviderSitePageModule, ProviderSiteDiscoveryModule, ProviderSiteBookingModule, ProviderSiteDentalModule, ProviderSiteNursingModule, ProviderSiteRadiologyModule, ProviderSiteClinicModule, ProviderSiteLabModule, ProviderSitePharmacyModule, ProviderSiteJourneyModule, ProviderSitePortalModule, ProviderSiteWorklistModule],
})
export class AppModule {}
