# Provider domains: commercial controls and operator view (V5-E, contract v1)

Status: BUILT and FIXTURE_TESTED in `apps/api/src/provider-entitlements/` (unit tests, in-memory registry). Behind `PROVIDER_DOMAINS_ENABLED` (code default OFF). No new tables, no migration: plan snapshots are `COMMERCIAL_PLAN_SET` rows in the V5-A append-only `ProviderDomainAudit`; the entitlement itself still lives in `ProviderSite` and is changed only through `ProviderDomainsService.applyEntitlement` (grace, suspension, notification and cache purge stay there).

## Proposed plan matrix (`v1-proposed`, TEST only)
| Plan | Included site + Kiorly subdomain | Custom domain | Multiple domains |
|---|---|---|---|
| FREE | yes | none (add-on refused) | no |
| ESSENTIAL | yes | none until the paid add-on, then ADDON (1 domain = apex + www = 2 hostnames) | no |
| PROFESSIONAL | yes | INCLUDED (1 domain) | add-on, up to 5 extra |
| ENTERPRISE | yes | INCLUDED (1 domain) | contract term (contract id required), up to 50 |

Independent of the plan: branding removal (needs a contract id), Marketplace (eligibility decision plus provider consent), existing contracts and exceptions (need reason and approver; expired ones are ignored). Applying the matrix is refused (`MATRIX_NOT_APPROVED_FOR_ENV`) unless `SITE_ENVIRONMENT` is test or local. Providers buy and renew their own names; Kiorly-managed registration is a future quote and is not modelled as a purchase. No real billing.

## Surface (platform staff only, Business workspace)
`GET admin/provider-domains/commercial/overview` (ops roles), `.../cost-sheet` (super roles), `.../sites/:id/plan` (ops), `POST .../sites/:id/plan` and `.../plan/rollback` (super roles + fresh MFA step-up), `POST .../bindings/:id/action` (PAUSE, RETRY, ESCALATE; ops roles). Service methods for the tenant UI (V5-C): `planFor` (no approver, exception reason or cost) and `previewCustomDomain` (exact hostnames and charge preview, nothing claimed). A tenant never reaches another tenant's site: the answer is identical to "no such site".

The overview never returns certificate references, key material, challenge values or nonces. Cost figures come from a versioned `PriceBook` (`PRICE_BOOK_V1`, mirror of the V5-D `prices.v1.json`); UNKNOWN prices count as 0 and are listed. Hosting is never presented as free.
