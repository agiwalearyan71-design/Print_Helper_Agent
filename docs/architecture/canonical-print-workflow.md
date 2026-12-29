# Canonical print workflow and database contract

Status: proposed; this document does not change Prisma schema or migrations.

## Design decisions

- Keep order lifecycle, shop review, each file's security result, payment attempts, and print execution separate.
- A file is unsafe until server-side structural validation, malware scanning, normalization and artifact-integrity checks all pass.
- Store upload bytes in durable private quarantine; PostgreSQL stores metadata and opaque keys only.
- Server-derived page counts and versioned shop rates determine the amount. Save validated print options, rate version, calculation, currency and total as an immutable quote.
- Customer-entered UPI references are untrusted evidence and never verify payment.
- Grant browser print-view access only after manual shop acceptance, every required security gate, and required payment verification pass.
- Use same-shop composite foreign keys where possible; return 404 for cross-shop object lookup.

## Stage 1 compatibility boundary

Stage 1 is additive document intake only. Preserve the existing FileStatus enum and values uploaded, deleted, pending, failed. Preserve PrintFile.objectKey, deleteAfter and bytes Int, and PrintOrder.amountPaise Int and paidAt DateTime? with their current meanings. No baseline field or enum is renamed, removed, widened or reinterpreted.

PrintFile.status = uploaded means the source object passed the storage upload lifecycle only. It does not mean malware scanning or document validation passed. Add separate securityStatus with default pending. Existing rows remain readable with nullable metadata and pending security state; no missing evidence implies success. Pricing snapshots, review, authoritative payment records and print jobs are later stages. Legacy paidAt alone never establishes provider-verified payment without trusted reconciliation.

## Proposed enums

This document describes the full future contract. Stage 1 adds only UploadSessionStatus and FileSecurityStatus; later-stage enums and models below are not part of the first migration.

| Enum | Values |
|---|---|
| OrderStatus | pending, queued, printing, completed, failed, cancelled, expired |
| ReviewStatus | pending, accepted, rejected |
| UploadSessionStatus | issued, receiving, completed, failed, expired, cancelled |
| FileStatus (existing) | uploaded, deleted, pending, failed |
| FileSecurityStatus (new) | pending, scanning, passed, failed, error |
| PaymentMethod | cash, upi, online |
| PaymentAttemptStatus | pending, submitted, verifying, verified, failed, expired, refunded |
| PrintJobStatus | authorized, previewed, awaiting_shopkeeper_confirmation, completed, cancelled, expired, failed |
| PaperSize | A4, A3 |
| ColourMode | bw, colour |
| AuditActorType | customer, shop_owner, super_admin, system, payment_provider |

There is no order-level security flag. Stage 1 does not add payment state. Later payment attempts are authoritative; paidAt remains a compatibility field and is not proof of verified payment. For browser printing, completed means the shopkeeper explicitly reported completion; it never means a printer or browser verified physical output.

## Proposed Prisma model contract

Types use Prisma notation. Required fields have no question mark. Keep the baseline Shop, User, Device, PrintOrder and PrintFile relations, extending them as described.

### PrintOrder

| Field | Type | Purpose |
|---|---|---|
| id, shopId | String, String | UUID PK and tenant |
| status | OrderStatus | Overall order lifecycle, default pending |
| amountPaise | Int | Existing field; unchanged in Stage 1 |
| paidAt | DateTime? | Existing field; unchanged and not proof of provider verification |
| reviewStatus | ReviewStatus | Later stage: separate manual review, default pending |
| reviewedAt, reviewedById | DateTime?, String? | Later stage: both set for accepted/rejected review |
| expiresAt, cancelledAt | DateTime? | Later-stage lifecycle additions |
| createdAt, updatedAt | DateTime | Required |
| files, uploadSessions, paymentAttempts, auditEvents | relation lists | Files and uploadSessions in Stage 1; other relations later |
| price | OrderPriceSnapshot? | Later stage: one immutable final quote |
| printJob | PrintJob? | Later stage: at most one job |

Required Shop relation. Reviewer relation uses [reviewedById, shopId] → User [id, shopId]. Unique [id, shopId]. Indexes [shopId, status, createdAt] and [shopId, reviewStatus, createdAt]. Check that review actor and timestamp are both null while pending and both non-null after review; application also checks role.

### UploadSession

| Field | Type | Purpose |
|---|---|---|
| id, orderId, shopId | String | UUID and tenant-bound order |
| tokenHash | String @db.Char(64) | Unique digest; raw bearer token is not stored |
| status | UploadSessionStatus | Default issued |
| objectKey | String | Unique server-created private quarantine key |
| expectedBytes | BigInt | Required bounded size |
| receivedBytes | BigInt? | Actual bytes on completion |
| clientFileName | String | Sanitized display name, never a path |
| declaredContentType | String? | Untrusted hint |
| printOptions | Json | Validated input snapshot, not a client price |
| expiresAt | DateTime | Short expiry |
| startedAt, completedAt, consumedAt | DateTime? | Lifecycle timestamps; consumedAt is set atomically when the one-time session claim succeeds |
| createdAt, updatedAt | DateTime | Required |

Composite relation [orderId, shopId] → PrintOrder [id, shopId]. Unique tokenHash, objectKey and [id, shopId] for tenant-safe child references. Check expectedBytes is positive and at or below the configured 25 MiB limit; receivedBytes is within bounds. Index [shopId, status, expiresAt] and [orderId, createdAt]. Completion is conditional and atomic, so a token cannot complete twice.

A storage multipart identifier is operational metadata, not authorization. After a process restart, resume the same private upload or expire the session and issue another. Incomplete objects never become printable.

### PrintFile

Stage 1 preserves every existing storage-lifecycle field and adds nullable metadata for legacy-row compatibility.

| Field | Type | Purpose |
|---|---|---|
| id, orderId | String | Existing UUID and order relation |
| objectKey | String | Existing unique private source-object key; remains the key used by current cleanup |
| bytes | Int | Existing field and type; unchanged |
| status | FileStatus | Existing storage lifecycle, default pending; values remain uploaded, deleted, pending, failed |
| deleteAfter | DateTime? | Existing retention/cleanup deadline; unchanged |
| createdAt | DateTime | Existing creation time |
| uploadSessionId | String? @unique | Nullable same-order session relation for new intake; null on legacy rows |
| originalName | String? | Sanitized display name; nullable for legacy compatibility |
| declaredContentType | String? | Untrusted client hint |
| detectedContentType | String? | Server-inspected type |
| sha256 | String? @db.Char(64) | Server-computed source digest |
| securityStatus | FileSecurityStatus | Separate security state, default pending |
| normalizedKey, previewKey | String? @unique | Private derived-artifact keys; null and unused in Stage 1 |
| pageCount | Int? | Isolated processor result |
| securityCheckedAt | DateTime? | Time a complete security pipeline passed |
| failureCode | String? | Bounded non-sensitive code |
| updatedAt | DateTime | New update timestamp with a safe default for existing rows |

Keep the existing orderId relation and indexes. The optional session relation must prove session and file belong to the same order; session ownership is transitive through the order. Scope file queries through order.shopId. Do not add a required tenant field that breaks legacy rows.

There is no separate quarantineKey: existing objectKey remains the private original/quarantine source key. Stage 1 does not write normalized or preview artifacts. Preserve cleanup: select status uploaded rows with due deleteAfter, delete objectKey, then confirm storage deletion and quota transitions. Before a later stage writes derived keys, extend cleanup and quota accounting for them.

A file is security-passed only when securityStatus = passed; securityCheckedAt is present; detectedContentType is an allowed server-detected type; sha256 is a valid server-computed digest matching the verified source; structural validation, malware scanning and normalization succeeded; and the normalized artifact exists with verified integrity and format. Missing results remain pending, failed or error. A row check may require timestamp, detected type, digest and normalized key for passed state, while application logic verifies storage and processor evidence. Stage 1 never makes files print-eligible. Later dispatch also requires storage status uploaded and every review, payment, shop and job gate.

### Later-stage pricing: ShopPricingRule and OrderPriceSnapshot

These models are not part of Stage 1. Add them only in the later pricing/payment stage. Keep PrintOrder.amountPaise and paidAt unchanged; do not infer verified payment from legacy paidAt without trusted reconciliation.


| Model/field | Type | Purpose |
|---|---|---|
| ShopPricingRule.id, shopId | String | UUID and Shop relation |
| version | Int | Monotonic per shop |
| paperSize, colourMode, duplex | PaperSize, ColourMode, Boolean | Rate dimensions |
| pricePerSheetPaise | Int | Server-owned nonnegative rate |
| effectiveAt, retiredAt | DateTime, DateTime? | Validity |
| createdAt | DateTime | Audit time |
| OrderPriceSnapshot.orderId | String | PK; one final quote per order |
| shopId | String | Composite relation to order |
| currency | String @db.VarChar(3) | Required, default INR |
| ruleVersion | Int | Rate version used |
| amountPaise | Int | Final server-calculated amount |
| options, calculation | Json | Immutable options and page/sheet/copy/rate breakdown |
| createdAt | DateTime | Required |

ShopPricingRule unique [shopId, paperSize, colourMode, duplex, version], index [shopId, effectiveAt]. OrderPriceSnapshot composite FK [orderId, shopId] → PrintOrder [id, shopId], unique/PK orderId and index [shopId, createdAt]. Rule edits insert versions; a transaction retires the prior effective rule. Overlap prevention is transactional, not a simple Prisma unique constraint. OrderPriceSnapshot is insert-only in application code. Client price and client page count are never authoritative.

### ShopPaymentPolicy

Fields: shopId String PK/Shop relation; requireVerifiedBeforeDispatch Boolean default true; cashEnabled, upiEnabled, onlineEnabled Boolean; updatedById String?; updatedAt DateTime. Same-shop owner relation for updatedById.

All enabled methods require a trusted verification transition. For cash, an authorized same-shop owner may record a verified cash-collected attempt with audit. A policy cannot turn a submitted UPI reference into verification.

### PaymentAttempt

| Field | Type | Purpose |
|---|---|---|
| id, orderId, shopId | String | UUID and composite order |
| method | PaymentMethod | Required |
| status | PaymentAttemptStatus | Default pending |
| amountPaise | Int | Copied from immutable price snapshot |
| currency | String @db.VarChar(3) | Required |
| idempotencyKey | String | Operation dedupe, not evidence |
| provider | String? | Trusted provider identifier |
| providerPaymentId, providerEventId | String? | Authoritative provider IDs |
| customerReference | String? | Untrusted evidence only |
| verifiedAt, verifiedByUserId | DateTime?, String? | Provider or same-shop manual cash verification |
| expiresAt | DateTime? | Attempt expiry |
| createdAt, updatedAt | DateTime | Required |

Composite order FK. Unique [orderId, idempotencyKey], [provider, providerPaymentId], [provider, providerEventId]. Index [shopId, status, createdAt], [orderId, status]. Check amount > 0 and verified requires verifiedAt. SQL cannot compare amount/currency to a related quote or validate provider signatures; the verification transaction must.

### Browser PrintJob and PrintAuthorization

No printer agent, pairing, desktop application, QZ Tray, PrintNode, device claim, or spooler is part of the initial release. The shopkeeper uses the normal browser and Windows print dialog.

PrintJob fields: id String UUID PK; orderId, shopId String composite order relation; status PrintJobStatus; requestKey String idempotency key; isReprint Boolean default false; reprintReason String?; createdById String; confirmedById String?; createdAt, updatedAt DateTime; confirmedAt DateTime?. Multiple jobs per order are allowed only as explicit reprints. Unique requestKey; unique [id, shopId]; indexes [shopId, status, createdAt] and [orderId, createdAt]. A transaction locks the order and prevents another active print initiation until the prior print attempt is closed. An active-job constraint/index is a second guard where supported.

PrintAuthorization fields: id String UUID PK; jobId, orderId, shopId String; tokenHash String @db.Char(64) unique; status issued/consumed/revoked/expired; expiresAt DateTime; consumedAt, revokedAt DateTime?; createdAt DateTime. Composite FKs bind authorization to the same job, order, and shop. File-preview/content requests must authorize the active shop/order/job and enforce the short expiry; do not expose durable public URLs. The bearer token is stored only as a hash. A transaction and uniqueness constraint allow at most one active authorization for an order at a time; expiration must be persisted before a new attempt can be issued.

Before print-view access, require accepted manual shop review, security-passed status for every file, an active shop, and verified payment whenever policy requires it. Present a clear preview and settings summary (copies, colour, paper size, duplex) and require the shopkeeper to confirm settings before opening the browser print dialog. Guard the initiation with an idempotency key, a short-lived authorization, a per-order lock, and a visible in-progress state to handle concurrent requests and accidental double clicks.

Calling window.print() is only a request to the browser. It does not prove the dialog was completed, the selected printer, or physical output. Do not mark an order completed from that call or from dialog closure. After the shopkeeper reports the print attempt is finished, require an explicit confirmation action and record actor/time in the append-only audit log. A manually confirmed PrintJob may be marked completed and the order may advance according to policy, but the record means only that the shopkeeper reported completion. The UI and audit data must not describe it as printer-verified output.

Reprint requires a new audited PrintJob and short-lived authorization, an explicit reprint reason, and the same security, review, payment, shop and settings gates. Reprint is visible and confirmed by a shopkeeper; no automatic retry follows an uncertain browser result. Browser controls cannot enforce printer selection or prevent screenshots, saved copies, or all duplicate physical copies.

### OrderAuditEvent

Fields: id String UUID PK; shopId String required; orderId String?; actorType AuditActorType; actorUserId, actorDeviceId String?; action String; fromState, toState String?; details Json?; requestId String?; createdAt DateTime. Composite order/user/device relations preserve tenant binding. Index [shopId, createdAt], [orderId, createdAt], [actorUserId, createdAt]. A row check matches actorType with actor fields. Keep append-only; details must be allowlisted. Never log tokens, signed URLs, provider secrets, document bytes or raw provider payloads.

## Transitions, actors, transactions and errors

All state mutation and audit insertion happen in one transaction. Cross-shop lookups return 404.

| Transition | Actor and checks | Transaction / result |
|---|---|---|
| Create order/session | Public customer request resolved to an accepting shop; rate-limited | Read trusted shop policy/rates; validate options; create pending order and bounded, hashed-token session. Reject client amount. Errors: 404 shop, 400 options, 429 limit, 503 storage unavailable. |
| Start/resume upload | Customer with unexpired session token | Constant-time digest check; conditional session update; backpressure stream to private quarantine with actual-byte limit. Errors: 404 session, 409 used, 413 oversized, 408 interrupted. |
| Complete upload | Same session/service | Verify durable object, actual byte count and server digest; atomically complete session and create quarantined PrintFile. Errors: 409 mismatch, 503 quarantine unavailable. |
| Scan/normalize | Trusted isolated worker | Atomically claim processing; validate, scan, normalize and verify durable artifacts. Only complete success sets passed/ready_for_review. Malware → failed; scanner outage/conversion timeout → error; all stay non-printable. |
| Price | Trusted pricing service after server-derived page count | Read effective shop rate and insert one immutable snapshot transactionally. Errors: 409 not ready, 422 unsupported, 503 pricing unavailable. |
| Accept/reject | Same-shop cafe_owner session | Conditional transition from pending. Every file passed and ready; acceptance records actor/time. Rejection creates no job and revokes relevant capabilities. Errors: 404 cross-shop/not found, 403 role, 409 stale/security gate. |
| Create payment attempt | Customer may create pending attempt | Amount/currency copied from quote; unique idempotency key. Customer reference remains submitted/unverified. |
| Verify payment | Authenticated provider callback or same-shop owner for cash | Verify signature, event replay, amount/currency, quote and method in one transaction; record audit. Errors: 409 duplicate/mismatch, 422 unverified, 503 provider unavailable. |
| Initiate browser print | Same-shop shopkeeper after acceptance | Lock order; recheck every file, review, shop and required verified payment; create idempotent PrintJob and one short-lived authorization. Errors: 404 cross-shop, 409 already active, 422 gate incomplete. |
| Preview and confirm settings | Same-shop shopkeeper with live authorization | Fetch only shop/order-authorized files, show preview and print settings, require explicit settings confirmation, then invoke browser print dialog. Expired/replayed access is denied. |
| Confirm print attempt | Same-shop shopkeeper | After the browser dialog flow, require an explicit audited manual confirmation. Never infer success from window.print() or dialog closure. Record that the shopkeeper reported completion; do not claim physical-output verification. |
| Reprint | Same-shop shopkeeper with reason | Create a separate audited job and one-use short-lived authorization; repeat all eligibility and settings checks. Never silently retry. |
| Cancel/expire/revoke | Same-shop shopkeeper or scheduler | Cancel an unconfirmed attempt or revoke expired access atomically. Require a new explicit audited attempt after cancellation or expiry; 409 if already manually confirmed. |

Failure paths: interrupted or restarted upload remains incomplete; over-limit bytes fail; malware, scanner outage and conversion errors remain blocked; payment failure/replay does not verify; rejection/cancellation blocks print access; expired/replayed authorization is denied; concurrent initiation returns the already-active state; browser/dialog uncertainty requires manual review and never triggers automatic reprint.

## Database versus application enforcement

PostgreSQL enforces row checks, uniqueness, indexes, foreign keys and composite same-shop references; transactions serialize conditional transitions. Application logic must enforce role, provider signature, active pricing choice, payment-to-quote equality, object existence/hash, all-files security, shop status, short-lived shop-scoped print access, per-order concurrency, and every cross-table eligibility gate. SQL cannot prove a scan ran, provider authenticity, that a browser dialog completed, printer selection, or physical print completion; the manual confirmation is an audited shopkeeper report only.
