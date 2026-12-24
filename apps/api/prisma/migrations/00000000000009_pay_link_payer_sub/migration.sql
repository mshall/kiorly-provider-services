-- Additive (W342, AH-C1): the Pay owner remembers the Passport subject a payment link was issued for. One nullable column on "PayLinkIssue": no default, no index, no backfill;
-- every existing row stays valid (null = issued without a payer). Code that does not know the column neither reads nor writes it.
-- Rollback (safe until a Pay owner build that writes it is deployed): ALTER TABLE "PayLinkIssue" DROP COLUMN "payerSub";
ALTER TABLE "PayLinkIssue" ADD COLUMN IF NOT EXISTS "payerSub" TEXT;
