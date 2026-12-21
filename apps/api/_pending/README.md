# Cross-zone specs held back (not deleted, not weakened)

Both specs compare provider code with a marketplace-owned module that is not part of `@kiorly/platform` (a marketplace growth or lead module would pull most of the marketplace in):

| Spec | Marketplace module it needs | What it guards |
|---|---|---|
| `commercial-selection.unit.spec.ts` | `leads/lead-validation`, `leads/lead-config` | the provider's commercial-selection shape is accepted by the marketplace lead intake |
| `widget-policy.unit.spec.ts` | `growth/config/growth-defaults` | `WIDGET_POLICY_DEFAULT` equals the marketplace growth default for the widget policy |

They are excluded from this repository's jest roots (`_pending` is not matched) and keep running in the marketplace repository while the provider modules also exist there.
Follow-up: a cross-service contract fixture (the marketplace publishes the two values, this repository asserts against them with the same expectations).

## Integration checks that need marketplace-served routes

`test/home-visits.int.spec.ts` has two tests and one step of a third that call routes the marketplace serves, not this service: `POST /api/v1/analytics/events` (analytics rules; one step of the PHI/address leak test) and the complaints flow (`/api/v1/complaints`, `/api/v1/admin/complaints` behind `report-problem`). They run only when `KX_TEST_MARKETPLACE_ROUTES=1` (a cross-service run that composes the marketplace). In this repository they are reported as skipped, never as passed. The rest of the file, including the leak test's log and payload assertions, runs here.
