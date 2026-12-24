# Notification failure and recovery for provider-site requests (V6 B17, acceptance A05)

Test: `apps/api/test/v6b17-notification-failure.int.spec.ts` (FIXTURE_TESTED: real application, private Postgres, mock providers, synthetic data). It drives the product services that the site adapters call; it is not a hosted website journey.

## Two different failures
| Failure | What happens | Recovery |
|---|---|---|
| The provider cannot send (timeout, bounce) | The request is unaffected. The `Message` row is `FAILED` and a `ChannelDeadLetter` row is written | Retryable: automatic, bounded, with backoff. Permanent or exhausted: `DEAD`, requeued by a super admin |
| The notify step itself throws (database or profile fault) | The request has already moved on | Pharmacy and Lab: the outbox or partner redelivery sends the notice once (deduplicated). Clinic: recorded on the booking timeline, not resent |

## Who can see a failure
- Platform ops only: `GET /admin/channels/dead-letters/list`; `POST /admin/channels/dead-letters/:id` (`requeue` or `discard`, super admin).
- Clinic booking timeline: a `sideEffectError` event.
- Provider staff **cannot** see notification failures: the website worklist carries no delivery state.

## Coverage per product
| Product | Patient notice for a site request | State |
|---|---|---|
| Clinic | Confirmation and reminders | Send failure and notify fault tested |
| Lab | Booking confirmed | Send failure and notify fault tested. A lab rejection sends **no** notice |
| Pharmacy | Ready, out for delivery, dispensed, partial refund, rejected | Send failure on ready; notify fault on ready, dispensed, partial, rejected. Out for delivery shares the code path and is not tested |
| Radiology | None on request; later imaging notices log and swallow a notify fault | Not tested here |
| Dental | No notification path in this service | Gap |
| Nursing | No notification path for site requests | Gap |

## Other gaps
- No product notifies provider staff of a new website request; they find it in the worklist.
- Clinic has no resend for a confirmation whose notify step failed.
- A notify fault in the Lab or Pharmacy path is retried only as long as the outbox or the partner redelivers; after that there is no row to requeue.
