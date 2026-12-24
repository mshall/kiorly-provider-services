# Provider sites: staff worklist (V6 B03)

Staff side of the requests made through the [public journey API](PROVIDER_SITE_JOURNEY_API.md). Behind `PROVIDER_SITES_ENABLED` (default OFF). No tables, no migration. Evidence: FIXTURE_TESTED.

| Method and path | Headers | Body |
|---|---|---|
| `GET /api/v1/provider/my-website/requests?organizationId=&product=` | sign-in | |
| `POST /api/v1/provider/my-website/requests/:product/:siteId/:requestId/actions` | sign-in, `Idempotency-Key` | `{action}`: `START_REVIEW`, `CONFIRM`, `DECLINE`, `CANCEL` |

## Who
An account holding the `SCHEDULE` permission on the organisation (and the request's branch), read live from the relationship registry on every call. A website role (author, publisher, billing) grants nothing here. Out of scope answers `REQUEST_NOT_FOUND`; a list of an organisation you have no right on answers `FORBIDDEN`.

Nursing rows pass a second check, the Nursing staff port (V6 B05, `provider-site-nursing/nursing-staff-auth.ts`): `DISPATCHER` = the same registry `SCHEDULE` permission, deny by default, a registry error denies. `NURSE` is never granted: nothing links a sign-in account to a nursing staff record.

## What a row holds
`requestId`, `correlationId`, product, kind, the request, payment and fulfilment states, times, the actions allowed now and a note code. No name, phone, address, care need or document.

## Per product
| Product | Here | Not here |
|---|---|---|
| Clinic | start review, confirm, decline | cancel of a confirmed visit: in the Clinic calendar. A hold lapses on the booking system's timer; review does not extend it |
| Dental | start review, confirm, decline, cancel | needs the Dental website door configured (V6-B06), else `NOT_WIRED` |
| Radiology | see, decline | confirmation runs through the qualified checks |
| Laboratory, Pharmacy | see only | accept and fulfil in the product's own system |
| Nursing | see, start review, decline | confirmation needs an assigned nurse who accepts: no staff route assigns, and the `NURSE` role is granted to nobody |

`EXPIRED` is set by time when the list or the patient reads the request; no one sets it by hand. `RECEIVED` is where a request starts; nothing returns to it. Lists show the newest 50 requests per site and product.

## Safety
One action at a time per request; the same key repeats the stored answer for 24 hours and a reused key with another action is refused. Each action writes `request.staff_action` (who, ids, states, code) to the site event log before it runs; these events are not shown in website history.

## CI guards (V6 B11)
| Guard | Fails when | Runs in |
|---|---|---|
| `apps/api/src/provider-site-worklist/inbox-coverage.unit.spec.ts` | a product's real request reaches staff differently from [PROVIDER_SITE_INBOX_GAPS.json](PROVIDER_SITE_INBOX_GAPS.json) (new, changed or closed gap; new product; broken source; quick-launch action on a module the journey does not serve) | `ci`, job `unit` |
| `apps/site-renderer/test/cta-guard.test.ts` | the public page shows a dead or stand-in action in any locale, product and journey state | `site-renderer`, job `image` (not part of `ci-required`) |

Not covered: hosted pages; content an owner types outside the action label; arrival in the Pharmacy or Laboratory system's own inbox; the staff screen itself (marketplace web).
