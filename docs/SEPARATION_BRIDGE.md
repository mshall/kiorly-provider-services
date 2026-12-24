# Separation bridge (provider service)

The provider service never contains marketplace code. Where provider code calls something the marketplace owns, the call goes through a token
bound in `apps/api/src/marketplace-bridge/`:

| Binding | When the marketplace serves a signed port | When it does not (marketplace down, port not exposed) |
|---|---|---|
| Service handles (`availability`, `trust`, `records`, `passportLaunch`, `feedback`, ...) | remote client (`OwnerClientsModule`) | degraded handle: `deny` methods answer 503 `MARKETPLACE_HANDLE_UNAVAILABLE`; `ignore` methods (registration of callbacks, telemetry) are no-ops; `empty` answers `{}` (optional enrichment) |
| `MARKETPLACE_OWNED_READS` / `MARKETPLACE_OWNED_ACCESS` | remote reader | every table operation refused with 503 |
| Zone read `MarketOnboardingPlan` | remote reader | answers "no plan" (the reader's own documented default: the market's default specialties); a local reader is registered only in this case |

Adding a method to a handle type is a contract change with the marketplace owner.

## Owned here that the monolith kept in the marketplace

Closed (W158, V20.2 Finding B). The replay ledger of the public partner intake is owned by this service: model `ProviderIntakeNonce` (PROVIDER in the marketplace table map, additive migration `00000000000008_provider_intake_nonce`), reached only through the `IntakeReplayLedger` port (`partner-onboarding/intake-replay-ledger.ts`: atomic claim, fail closed, retention at least twice the signature skew). The marketplace keeps its own `PartnerIntakeNonce` for its guards. The old provider table `PartnerIntakeNonce` (baseline) is no longer written; dropping it is a later, separate contract-phase migration.

## Tests

Integration suites replace the marketplace with `apps/api/test/fake-marketplace.ts`: the availability handle answers OPEN, the owned read/access ports are served from the test
database, and the records relay stores the lab report row the marketplace would store. These are test doubles of another service, not copies of its rules; the marketplace's own
rules are tested in the marketplace repository. Two unit specs that need marketplace modules stay in `apps/api/_pending/` until they move to a cross-service contract test.
