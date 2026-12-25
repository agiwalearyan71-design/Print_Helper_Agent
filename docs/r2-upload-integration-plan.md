# R2 upload integration plan

Status: design only. This document does not enable uploads, create cloud resources, or change the existing storage adapter.

## Current verified prerequisites

- `PrintOrder` and `PrintFile` exist in Prisma. `PrintFile` has an object key, byte count, status, and optional deletion time.
- The customer router currently exposes public shop lookup only. It does not create orders or issue an order-scoped upload capability.
- The agent router currently exposes heartbeat only. It does not lease print jobs or download documents.
- The API has session authentication for shop owners and a separate bearer-key check for agent heartbeat.
- The R2 adapter can sign PUT/GET URLs, verify object metadata with HEAD, and delete objects. It is not wired into the Express app.
- The current storage policy warns at 5,000,000,000 bytes and blocks at 8,000,000,000 bytes. Keep this conservative 8 GB stop below the 9.5 GB planning ceiling; do not silently raise it to the provider's 10 GB-month free allowance.

## Required dependency order

1. **Order creation and capability design.** Define a customer order flow, immutable shop association, price calculation, payment state transitions, and a high-entropy, expiring customer upload capability. A public shop code alone must never authorize an upload.
2. **Atomic storage reservations.** Add a database-backed account-wide quota/reservation record. Reserve the full declared byte count before signing any URL. Serialize reservation updates with a locked singleton quota row (or an equivalent database-enforced atomic counter); a read-then-write SUM is not safe under concurrent requests. Keep per-shop and per-IP rate limits in addition to the account-wide ceiling.
3. **Upload intent endpoint.** Authenticate the order capability, validate 1–20 files and the 100 MiB / 250 MiB limits, generate server-owned object keys, persist pending file/reservation rows, and only then issue short-lived signed PUT grants. Never accept a caller-supplied object key.
4. **Completion endpoint.** Re-authorize the same order capability, perform HEAD verification against the reservation, and transition the reservation only after exact byte length and content type checks. A client callback or declared MIME type is not proof that the object exists or is a valid PDF/image.
5. **Content validation and payment gates.** Inspect file signatures and parse documents in a resource-limited worker; enforce page-count and decompression limits. Do not enqueue a print job until payment and all required file checks are complete. Define idempotent payment/webhook transitions before connecting a real payment provider.
6. **Agent delivery.** Extend the existing device authentication with a lease/claim protocol bound to the device's shop. Issue a two-minute signed GET only for a file belonging to the currently leased order and that same shop. Never accept arbitrary object keys from an agent.
7. **Deletion and reconciliation.** Persist cleanup jobs, retry failures, and reconcile database reservations against object storage. Do not release quota when a delete is merely requested; release it only after deletion is confirmed. Keep abandoned reservations until all five-minute PUT grants have expired, then verify and clean up. Define retention for failed and disputed orders.
8. **End-to-end verification.** Use a disposable database and fake S3 transport for unit/integration tests first. Real R2, browser CORS, mobile uploads, print-agent downloads, and deletion tests require explicit owner approval and a separately reviewed cost/billing check.

## Invariants for implementation

- R2 bucket remains private; no public object URLs.
- R2 credentials remain backend-only and are never returned to clients, placed in Vite variables, committed, or logged.
- No signed URL or document bytes in application logs.
- The account-wide quota counts stored bytes plus outstanding reservations. A 10 GB-month free allowance is a billing allowance, not a hard safety cap.
- Upload grants expire after five minutes; download grants expire after two minutes.
- Do not delete an object while an upload grant could still recreate it.
- Every state transition is idempotent and scoped by order, shop, and capability/device authorization.
- No migration, cloud provisioning, deployment, payment onboarding, or production activation is part of this design document.

## Explicitly out of scope for this phase

- Creating an R2 bucket, API token, subscription, or CORS configuration.
- Enabling a customer upload endpoint or changing the existing customer UI.
- Running Prisma migrations against any shared or production database.
- Connecting payment services or triggering real charges.
- Enabling automatic deployments or modifying protected branches.
