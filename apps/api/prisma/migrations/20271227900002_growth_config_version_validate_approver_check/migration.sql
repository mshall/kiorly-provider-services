-- AH-C2 criterion 7: resolve not_valid_constraints=1. "GrowthConfigVersion_approver_required_check" was created NOT VALID by a Marketplace
-- history migration (rows written before it were not re-scanned) and copied unchanged into the frozen baseline supplement. NOT VALID still
-- enforces new and changed rows; this migration validates the legacy rows too.
-- Additive: no drop, no data change, no edit of an earlier migration. Fails closed: if any row violates the check the migration RAISES with the
-- row count (count only, no row values) and the deploy stops visibly; it never skips silently and never rewrites data.
-- VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE, so reads and writes continue. Idempotent: no-op when the constraint is absent or already validated.
-- Rollback: none needed (validating only strengthens a guarantee); the data-fix for a violating row is a separate, owner-approved step.
DO $$
DECLARE
  violating bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    WHERE c.conrelid = to_regclass('"GrowthConfigVersion"')
      AND c.conname = 'GrowthConfigVersion_approver_required_check'
      AND NOT c.convalidated
  ) THEN
    RETURN;
  END IF;

  -- Same predicate as the constraint. A CHECK is violated only when it evaluates to FALSE (NULL passes), which is exactly NOT (predicate) = TRUE.
  SELECT count(*) INTO violating
  FROM "GrowthConfigVersion"
  WHERE NOT (
    (status <> ALL (ARRAY['APPROVED'::text, 'ACTIVE'::text, 'SUPERSEDED'::text, 'ROLLED_BACK'::text]))
    OR ("approvedBy" IS NOT NULL)
    OR (ticket = 'PROPOSED_DEFAULT'::text)
  );

  IF violating > 0 THEN
    RAISE EXCEPTION 'GROWTH_CONFIG_APPROVER_CHECK_VIOLATED: % row(s) in "GrowthConfigVersion" have an approved/active/superseded/rolled-back status without approvedBy and without the PROPOSED_DEFAULT ticket; constraint "GrowthConfigVersion_approver_required_check" stays NOT VALID. Fix or retire those rows (owner-approved) and re-run; this migration never edits data.', violating
      USING ERRCODE = 'check_violation';
  END IF;

  ALTER TABLE "GrowthConfigVersion" VALIDATE CONSTRAINT "GrowthConfigVersion_approver_required_check";
END
$$;
