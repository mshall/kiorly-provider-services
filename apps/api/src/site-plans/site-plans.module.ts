import { modulesAgree, resolveCommercial } from './commercial-selection';
import { parsePriceInput } from './price-input';
import { isOps as canProposePlanPrice } from './plan-price-proposals.service';
import { parseOfferInput, bestOffer } from './offers';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { PRODUCT_PLANS_READ } from '@kiorly/platform/common/ports/product-plans.port';
import { Global, Module } from '@nestjs/common';
import { SitePlansAdminController, SitePlansPublicController } from './site-plans.controller';
import { OffersAdminController } from './offers.controller';
import { OffersService } from './offers.service';
import { SitePlansService } from './site-plans.service';
import { SubscriptionCreditService } from './subscription-credit.service';
import { PlanPriceProposalService } from './plan-price-proposals.service';
import { ProductPlansClient } from './product-plans.client';
import { SitePlansZoneReads } from './site-plans-zone-reads';

@Global()
@Module({
  controllers: [SitePlansPublicController, SitePlansAdminController, OffersAdminController],
  providers: [SitePlansZoneReads, { provide: SVC.commercial, useValue: { modulesAgree, resolveCommercial } }, { provide: SVC.sitePlans, useExisting: SitePlansService }, { provide: SVC.planPriceProposals, useExisting: PlanPriceProposalService }, { provide: SVC.productPlans, useExisting: ProductPlansClient }, { provide: SVC.offers, useExisting: OffersService }, { provide: SVC.planInputs, useValue: { parsePriceInput, canProposePlanPrice, parseOfferInput, bestOffer } }, SitePlansService, PlanPriceProposalService, ProductPlansClient, { provide: PRODUCT_PLANS_READ, useExisting: ProductPlansClient }, OffersService, SubscriptionCreditService],
  exports: [SVC.commercial, SVC.sitePlans, SVC.planPriceProposals, SVC.productPlans, SVC.offers, SVC.planInputs, ProductPlansClient, PRODUCT_PLANS_READ, SitePlansService, PlanPriceProposalService, OffersService, SubscriptionCreditService],
})
export class SitePlansModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    commercial: { modulesAgree: typeof modulesAgree; resolveCommercial: typeof resolveCommercial };
    sitePlans: SitePlansService;
    planPriceProposals: PlanPriceProposalService;
    productPlans: ProductPlansClient;
    offers: OffersService;
    planInputs: { parsePriceInput: typeof parsePriceInput; canProposePlanPrice: typeof canProposePlanPrice; parseOfferInput: typeof parseOfferInput; bestOffer: typeof bestOffer };
  }
}
