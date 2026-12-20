# gitleaks triage — provider-services (DS-4a)

State: the repository is public and empty. gitleaks 8.30.1 on the marketplace tree reported
**99 findings** (90 `generic-api-key`, 7 `stripe-access-token`, 2 `aws-access-token`); the full
history scan reported **390**. Every one of the samples inspected is a synthetic fixture, a
generated inventory token, or an identifier misread as a key — not a live credential.

## Allowlist design (`.gitleaks.toml`)

The allowlist is **path-only** and limited to test fixtures and generated inventories:

- `test/**`, `**/__tests__/**`
- `*.unit.spec.ts(x)`, `*.int.spec.ts(x)`, `*.spec.ts(x)`, `*.test.ts(x)`
- `Docs/recovery/{naming,feature,route}-inventory.json`

Applying the same config to the marketplace tree scan drops 99 findings to 7 (the 7 are runtime
false positives listed below). Nothing outside those paths is allowlisted.

## Fixture strings that should be rewritten (so the allowlist can shrink)

These live in unit/integration specs today and match the default rules. Rewrite them to obviously
fake patterns (the default `generic-api-key` stopwords and the `stripe-access-token`/`aws-access-token`
prefixes will no longer match where the prefix is not literal):

| Kind | Where seen (counts) | Rewrite to |
|---|---|---|
| Stripe-style test tokens (7) | `apps/api/src/channel-config/provider-contract.messaging.unit.spec.ts`, `messaging/messaging-config.unit.spec.ts`, `channel-config/channel-config.unit.spec.ts`, `common/providers/vendors/vendors.unit.spec.ts` | `sk_test_FAKE_000000000000000000000000`, `pk_test_FAKE...` — use an obviously fake suffix, not a token-looking body |
| AWS-style test access keys (2) | `unit.spec.ts` fixtures (`aws-access-token` rule) | `AKIAFAKE0000000000` / `ASIAFAKE...` with an obviously fake body |
| generic test keys (~60) | `passport-core.unit.spec.ts` (8), `provider-contract.messaging.unit.spec.ts` (6), `messaging-config.unit.spec.ts` (6), `channel-config.unit.spec.ts` (4), `vendors.unit.spec.ts` (3), `apps/api/test/*.int.spec.ts`, `pay-fixtures.ts`, growth specs | `sk_test_FAKE...`, `test-key-FAKE-0000`, or a value that hits a stopword (`example`, `dummy`, `fake`, `not_a_real_key`) |
| Generated inventories (20) | `Docs/recovery/naming-inventory.json` — `token` fields such as environment names, audience ids and contract ids (non-secret identifiers) | keep allowed by path (generated); no edit needed |
| Env example | `apps/api/.env.example` — dev-only `FIELD_ENCRYPTION_KEY` | replace with an obviously fake placeholder (e.g. `dev-only-FAKE-...`) |

## Runtime false positives still flagged after the allowlist (7, marketplace only)

Not allowlisted by path (they are not test fixtures). When these files move to this repository,
either use an inline `gitleaks:allow` comment or a narrow regex allowlist entry:

- `apps/api/src/common/config.ts`, `apps/api/src/common/security.ts`, `apps/api/.env.example` — the
  dev-only `FIELD_ENCRYPTION_KEY` default (not a production key).
- `apps/api/src/growth/config/growth-defaults.ts` — a growth asset path-prefix identifier (not a key).
- `apps/api/src/ops/internal-dashboards.service.ts` — an internal dashboard metric-name string (not a key).
- `apps/mobile/src/lib/growthConsent.ts` — a local storage-key constant name (not a secret).
