# Pricing and payment gate foundation

This change follows `docs/architecture/canonical-print-workflow.md` and adds the next additive migration after the document intake and manual review migrations. No migration was applied to a database.

## Pricing

- Super Admins configure shop-specific rates by paper size, colour mode, and duplex mode. Each edit creates the next rule version and retires the prior effective rule under a shop row lock.
- Quotes use only server-validated page counts and the stored print options. Copies multiply the sheet count; duplex uses ceiling(page count / 2) per copy.
- A quote stores its rule ID/version, normalized options, calculation breakdown, INR amount, and timestamp in an insert-only `OrderPriceSnapshot`. The transaction also writes the same amount to the existing `PrintOrder.amountPaise` field. No client amount or page count is consumed by the quote function.
- A quote requires every source file to be uploaded, security-passed, and have a positive server page count. Unsupported or incomplete options fail closed.

## Payment

- Dispatch payment eligibility requires a final quote and an exact-amount verified INR `PaymentAttempt`. A legacy `PrintOrder.paidAt`, submitted customer reference, screenshot, failed attempt, or mismatched amount cannot satisfy the gate.
- A zero-total quote has no payment due. This is a deliberate implementation rule pending product-owner confirmation.
- Cash is disabled by default. A same-shop owner can explicitly enable or disable cash collection with a reason and audit entry. Recording cash requires the owner to attest that cash was collected, uses the immutable quote, and is idempotent. It updates `paidAt` only after creating trusted cash evidence.
- UPI references remain submitted and unverified. Online attempts can be created only when a policy enables them; there is no provider-specific payment-creation endpoint or credential.
- The provider-independent callback core validates an HMAC-SHA256 signature against the exact raw body, compares amount and currency to the quote, stores a digest and unique provider event ID, and serializes callbacks on the order. Duplicate event IDs are idempotent. Late/cancelled-order events and duplicate payments are marked for reconciliation, never made print-eligible.
- Expired and cancelled orders close outstanding attempts. Failed attempts remain failed. Refund state exists, but issuing or confirming refunds requires a provider and reconciliation policy.

## Integration boundary and product decisions

The customer page still does not submit orders or upload documents. Therefore the quote service is not yet invoked by an end-to-end customer order flow; this change supplies the server pricing/configuration and snapshot core for that later connection. Provider-specific online collection, webhook parsing/secret rotation, refunds, chargebacks, and reconciliation are not enabled.

Product-owner decisions still needed: selected payment provider and its signature/reconciliation contract; whether shopkeepers may self-authorize cash as implemented or cash must be enabled centrally; whether zero-priced orders bypass payment; refund and cancellation handling; and the initial shop rate table/options.
