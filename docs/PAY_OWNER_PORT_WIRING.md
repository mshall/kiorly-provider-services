# Provider wiring of the Pay owner port (W544, AH-C2 F1 lift)

W540 (#169) made the Provider's own database refuse money writes (`kiorly.pay_ledger_guard=deny`, 503 `PAY_LEDGER_NOT_OWNED_HERE`). This wiring routes the money operations of this service to the central Pay owner instead of failing. Platform side: `@kiorly/platform/pay-owner-port` 0.32.0 (`docs/PAY_OWNER_PORT.md` in `kiorly-backend-components`). All money is MOCK.

## Behaviour
| Setting | Result |
|---|---|
| `PAY_OWNER_PORT_REMOTE` unset or `false` (default) | Nothing changes. This process is the Pay owner, exactly as before (shared database), or fails closed with 503 `PAY_LEDGER_NOT_OWNED_HERE` when the guard is `deny` and no owner is configured. |
| `PAY_OWNER_PORT_REMOTE=true` + `SEPARATION_PEER_SHARED_URL` + `SEPARATION_PORT_SECRET` (32+ chars, secret reference) + `SEPARATION_PORT_CALLER` | `PayService` money methods go to the owner over the signed `pay-owner` port: deposit and order intents, refunds, releases, capture, hold, intent reads. No money row is written on this database. Missing URL or secret: the service refuses to boot. Any other value: boot error. |

`src/pay-owner/provider-pay-owner.module.ts` mounts the port (no Pay runtime value is imported, so `test/pay-embedded-callers.json` is unchanged). `provider-pay-owner-route.ts` resolves the owner-side tenant: a booking's clinic; an order payment's partner (`ph:<pharmacyId>`, `lab:<labId>`). Unplaceable booking or payment: 404 `PAY_OWNER_NOT_FOUND`, nothing sent.

## What still fails with the route on (by design, owner-side)
Flows of the owner (PSP webhooks, review decisions, settlement imports, disputes, fake checkout, pay link checkout) answer a typed 503 `PAY_OWNER_ROUTE_NOT_AVAILABLE` here; the Pay owner serves them. Suites that test PayModule internals against rows in this database cannot pass here with the guard on: they belong on the owner's database (classification in the W544 knowledge note).

## Not proven
End to end with the real Pay owner: UNVERIFIED (the owner service does not serve `pay-owner` yet). The integration suite `test/pay-owner-port.int.spec.ts` uses the MOCK fixture owner and proves routing, idempotent replay, failure handling and 0 money writes on this database.
