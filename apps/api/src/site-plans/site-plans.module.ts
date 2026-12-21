import { SitePlansLibModule } from '@kiorly/platform/site-plans-lib/site-plans-lib-public';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { Global, Module } from '@nestjs/common';
import { SitePlansAdminController, SitePlansPublicController } from './site-plans.controller';
import { OffersAdminController } from './offers.controller';
import { OffersService } from './offers.service';
import { SitePlansService } from './site-plans.service';
import { SubscriptionCreditService } from './subscription-credit.service';
import { PlanPriceProposalService } from './plan-price-proposals.service';
import { ProductPlansClient, ProductPlansModule } from '@kiorly/platform/product-plans/product-plans-public';
import { SitePlansZoneReads } from './site-plans-zone-reads';

@Global()
@Module({
  imports: [ProductPlansModule, SitePlansLibModule],
  controllers: [SitePlansPublicController, SitePlansAdminController, OffersAdminController],
  providers: [SitePlansZoneReads, { provide: SVC.sitePlans, useExisting: SitePlansService }, { provide: SVC.planPriceProposals, useExisting: PlanPriceProposalService }, { provide: SVC.productPlans, useExisting: ProductPlansClient }, { provide: SVC.offers, useExisting: OffersService }, SitePlansService, PlanPriceProposalService, OffersService, SubscriptionCreditService],
  exports: [SVC.sitePlans, SVC.planPriceProposals, SVC.productPlans, SVC.offers, SitePlansService, PlanPriceProposalService, OffersService, SubscriptionCreditService],
})
export class SitePlansModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    sitePlans: SitePlansService;
    planPriceProposals: PlanPriceProposalService;
    productPlans: ProductPlansClient;
    offers: OffersService;
  }
}
