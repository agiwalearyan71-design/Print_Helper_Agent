# Expired uploaded-file cleanup

`cleanExpiredStorageFiles` is a bounded, sequential cleanup batch. It selects only files whose state is `uploaded` and whose `deleteAfter` deadline has passed.

For each file it:
1. Requests deletion from the private object store.
2. Only after the storage request succeeds, marks the file `deleted` and decrements stored-byte accounting in one database transaction.
3. Leaves failures unchanged so a later run can retry.

Object deletion is safe to retry. If object deletion succeeds but the database transaction fails, the next run repeats the delete and retries the database transition. The lifecycle transition is idempotent.

## Deliberate safety boundary

Pending uploads are not selected. A pending upload can race with a customer completion request. Abandoned-pending cleanup needs a database claim/lease or equivalent serialization before deleting the object; it must not be implemented as a simple age-based scan.

This module does not schedule itself. A separately reviewed worker or scheduler may call it after retention policy and operational monitoring are approved. It does not create cloud resources, run on deployment, or enable customer uploads.
