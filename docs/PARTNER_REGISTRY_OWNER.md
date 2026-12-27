# Partner registry owner: PROVIDER (V20.2 F-01 / D10)

Status: owner decided (design `AH-C2_PARTNER_REGISTRY_OWNERSHIP_F01_2026-12-25.md` in the Clinic repository, DeepSeek confirmation in the mailbox). This repository holds the PROVIDER side: expand step done, contract step not approved.

## What this repository does
- `PartnerRegistration` (client key, encrypted client and webhook secrets, base URL, kind, active) is read and written in this service's OWN database. Every reader in this service uses its own `prisma.partnerRegistration`; the shared `PartnerRegistry` (`@kiorly/platform` 0.5.0) reads and writes through the provider-owned access only.
- Inbound partner webhook authentication therefore works with the Marketplace absent: `test/partner-registry-standalone.int.spec.ts` runs the real app with every Marketplace-owned operation refused (the bridge's own denial) and proves registered key accepted, wrong signature / unknown key / paused registration 401, replay single effect, outbound connection, directory fan-out and the ops list without secrets. FIXTURE_TESTED.
- The Marketplace reads the registry through this service's owner-read port (`PartnerRegistration` is a `ZoneReads` model owned by PROVIDER, registered in `partner-onboarding-zone-reads.ts`; `partnerRegistration` is in `PROVIDER_OWNED_DELEGATES` and `PROVIDER_OWNED_ACCESS_OPS`, no delete).

## Moving the data (only needed when the databases are physically separate)
While the services share one database nothing moves: `scripts/partner-registry-backfill.mjs` reports `SHARED_DATABASE`. For a split database:
1. Precondition: this service's `FIELD_ENCRYPTION_KEY` opens the source ciphertexts. `plan --check-decrypt` proves it; `run` refuses (`UNDECRYPTABLE`) otherwise. If the keys differ, re-encrypt with the secrets owner first; never copy credentials this service cannot use.
2. `SOURCE_DATABASE_URL=<read-only source> DATABASE_URL=<provider> node scripts/partner-registry-backfill.mjs plan` (dry-run, exit 3 on conflicts).
3. `KX_ENV=test ... run --apply` inserts only the missing rows in one transaction; an existing row is never updated (a differing row is a reported CONFLICT naming columns only). Second run inserts 0.
4. `... verify` compares ids, kind, key, active and ciphertext digests.
Live data moves only through the owner gate (never run this against the pilot or production without it).

## Rollback
Expand-only: the Marketplace table is untouched and still listed under the Marketplace tokens for one release. Revert the pin bump to return to the old reader; nothing was dropped or rewritten.

## Not done here (later gate)
Contract step: remove `partnerRegistration` from the Marketplace lists, freeze and drop the Marketplace copy after the owner gate.
