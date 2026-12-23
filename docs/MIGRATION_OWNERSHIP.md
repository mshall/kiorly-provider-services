# Migration ownership (provider repository)

Rule: exactly one repository owns each migration. A migration file is never kept in two repositories as an independent copy.

| Path (this repo) | Owner | Why | State |
|---|---|---|---|
| `apps/api/prisma/migrations/00000000000000_baseline`, `00000000000001_baseline_supplement` | provider repo | Generated here from the derived schema (`scripts/derive-schema.mjs`, `scripts/derive-supplement.mjs`) for the provider's OWN database. Deterministic, never hand-edited. | owned here |
| `apps/api/prisma/migrations/00000000000002_owner_access_intent` | provider repo from now on | Added in the marketplace first (owner-access intents). The provider database needs it, so this repo applies it. Removal condition: the marketplace drops its provider zone; from then the provider is the only author of changes to the tables it owns. | byte-identical to the marketplace file until that removal |
| `apps/api/prisma/migrations/00000000000003_demo_marker` | provider repo | Additive `DemoMarker` side table for the pinned `@kiorly/platform/common/demo-data` (`markDemoRows` / `planDemoRemoval` / `removeDemoRows`). Same table shape as the marketplace `20270309090000_demo_marker` migration, authored here in the provider's numeric convention. | owned here |
| `apps/api/prisma/migrations/00000000000004_commercial_offers` | provider repo | Additive tables `CommercialOffer`, `CommercialOfferDecision`, `CommercialOfferException`, `CommercialOfferIdempotency` plus guard triggers (ADR-212 rule 2, D-G). Not in the marketplace; authored here. | owned here |
| `apps/api/prisma/split/provider/migrations/*` (4 files) | provider repo | The incremental migrations for the provider database (`data-split`), fingerprinted by `split/provider.state.json`. They describe provider-owned tables only. | byte-identical to the marketplace files until the marketplace removes its provider zone; after that the marketplace copies are deleted and this repo is the single author |

Migration owner (accountable role): the provider service owner. Adding a provider-table migration happens only here, additive (expand then contract), with the next timestamp prefix. A change to a table the provider does NOT own is requested from that owner through its port; it is never made here.

Duplicate-guard link: the 4 split migrations and `00000000000002` show up in `docs/DUPLICATE_OWNERSHIP_REPORT.json` as class `infra`. They are not exempted. The fix is the marketplace removing its copies, recorded as a bridge in `docs/SEPARATION_BRIDGE.md` (owner marketplace agent, removal condition: provider zone removed from the marketplace, expiry set by the coordinator).

Evidence label: UNVERIFIED for the marketplace side (not checked beyond byte equality at today's guard run); BUILT for this repo's side.
