# Database-backed storage quota

The storage quota is a single account-wide counter shared by every shop.

## Limits

- Warning threshold: 5,000,000,000 bytes.
- Hard stop: 8,000,000,000 bytes.
- The 9.5 GB planning ceiling and the provider's 10 GB-month free allowance are not the application hard stop.

## Reservation contract

`reserveStorageBytes` must run inside the same Prisma transaction that creates the pending `PrintFile` row. If `allowed` is false, the caller must not create the file row or issue an upload URL. If the transaction fails, both the quota increment and file creation roll back together.

The function locks the singleton `StorageQuota` row with `SELECT ... FOR UPDATE`, checks the combined reserved and stored bytes, and applies a guarded increment. This serializes quota decisions across concurrent requests and all shops.

Example:

```ts
const result = await db.$transaction(async (tx) => {
  const quota = await reserveStorageBytes(tx, file.bytes);
  if (!quota.allowed) return quota;

  await tx.printFile.create({
    data: {
      orderId,
      objectKey: serverGeneratedObjectKey,
      bytes: file.bytes,
      status: 'pending',
    },
  });

  return quota;
});
```

The example is a transaction pattern, not a live endpoint. Customer authorization, server-side order creation, and object signing are intentionally not implemented here.

## Current scope and remaining work

This change adds the quota table, its initial singleton row, and the atomic reservation primitive. It does not yet implement reservation release, promotion from reserved to stored after verified upload, decrement after confirmed object deletion, or reconciliation against R2. Do not wire customer upload URLs to this primitive until those lifecycle transitions are implemented and tested.

The migration is versioned for a future deployment. It has not been applied to any database.
