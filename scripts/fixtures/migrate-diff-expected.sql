-- DropForeignKey
ALTER TABLE "CmsPublishRun" DROP CONSTRAINT "CmsPublishRun_documentId_fkey";

-- DropForeignKey
ALTER TABLE "CmsPublishStaging" DROP CONSTRAINT "CmsPublishStaging_documentId_fkey";

-- DropForeignKey
ALTER TABLE "CorporateLeadHistory" DROP CONSTRAINT "CorporateLeadHistory_leadId_fkey";

-- DropForeignKey
ALTER TABLE "GrowthAttributionDecision" DROP CONSTRAINT "GrowthAttributionDecision_policyVersionId_fkey";

-- DropForeignKey
ALTER TABLE "GrowthCampaignBudgetDaily" DROP CONSTRAINT "GrowthCampaignBudgetDaily_campaignId_fkey";

-- DropForeignKey
ALTER TABLE "GrowthCampaignCreative" DROP CONSTRAINT "GrowthCampaignCreative_campaignId_fkey";

-- DropForeignKey
ALTER TABLE "GrowthCampaignStatusHistory" DROP CONSTRAINT "GrowthCampaignStatusHistory_campaignId_fkey";

-- DropForeignKey
ALTER TABLE "GrowthProviderProspectHistory" DROP CONSTRAINT "GrowthProviderProspectHistory_prospectId_fkey";

-- DropForeignKey
ALTER TABLE "LeadEnrolmentReveal" DROP CONSTRAINT "LeadEnrolmentReveal_requestId_fkey";

-- DropForeignKey
ALTER TABLE "LeadEvent" DROP CONSTRAINT "LeadEvent_leadId_fkey";

-- DropForeignKey
ALTER TABLE "LeadOnboardingRequest" DROP CONSTRAINT "LeadOnboardingRequest_leadId_fkey";

-- DropForeignKey
ALTER TABLE "PartnershipCode" DROP CONSTRAINT "PartnershipCode_programId_fkey";

-- DropForeignKey
ALTER TABLE "PartnershipCodeRedemption" DROP CONSTRAINT "PartnershipCodeRedemption_programId_fkey";

-- DropForeignKey
ALTER TABLE "PartnershipProgram" DROP CONSTRAINT "PartnershipProgram_campaignId_fkey";

-- DropForeignKey
ALTER TABLE "RewardLedgerEntry" DROP CONSTRAINT "RewardLedgerEntry_lotId_fkey";

-- DropIndex
DROP INDEX "NurseLabRelay_registrationId_idx";

-- DropIndex
DROP INDEX "PaymentIntent_status_createdAt_idx";

-- DropIndex
DROP INDEX "Provider_searchText_trgm";

-- AlterTable
ALTER TABLE "LabSiteOrder" DROP COLUMN "holdsRequest";

-- DropTable
DROP TABLE "CmsPublishRun";

-- DropTable
DROP TABLE "CmsPublishStaging";

-- DropTable
DROP TABLE "CorporateLeadHistory";

-- DropTable
DROP TABLE "GrowthAttributionDecision";

-- DropTable
DROP TABLE "GrowthCampaignBudgetDaily";

-- DropTable
DROP TABLE "GrowthCampaignCreative";

-- DropTable
DROP TABLE "GrowthCampaignStatusHistory";

-- DropTable
DROP TABLE "GrowthProviderProspectHistory";

-- DropTable
DROP TABLE "LeadEnrolmentReveal";

-- DropTable
DROP TABLE "LeadEvent";

-- DropTable
DROP TABLE "LeadOnboardingRequest";

-- DropTable
DROP TABLE "PartnershipCode";

-- DropTable
DROP TABLE "PartnershipCodeRedemption";

-- DropTable
DROP TABLE "PartnershipProgram";

-- DropTable
DROP TABLE "RewardLot";

