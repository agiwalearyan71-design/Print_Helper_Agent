# Storage quota lifecycle

All quota and `PrintFile` state changes must happen in the same Prisma transaction. Each transition locks the singleton `StorageQuota` row before reading or changing the file, so it serializes with new reservations.

## Allowed transitions

| Operation | File state | Quota effect | Required condition |
|---|---|---|---|
| Complete upload | pending → uploaded | reserved decreases; stored increases | R2 HEAD confirms exact reserved size and content type |
| Release abandoned upload | pending → failed | reserved decreases | Five-minute PUT URL expired and object is confirmed absent or deleted |
| Confirm deletion | uploaded → deleted | stored decreases | R2 deletion has been confirmed |

All operations are idempotent when the file is already in the requested destination state. Unexpected states, missing quota rows, and counter underflow fail closed.

## Ordering requirements

- Create the pending `PrintFile` and reserve its bytes in one transaction before signing an upload URL.
- Verify the uploaded object before calling `completeStorageUpload`.
- Do not release an abandoned reservation until its upload grant has expired and any object created with that grant is confirmed absent or successfully deleted.
- Do not call `confirmStorageDeletion` until the object store confirms deletion.
- If a transaction fails, the file state and quota counters roll back together.

These helpers update database accounting only. They do not call R2, issue URLs, scan document contents, or schedule cleanup. The caller must perform the required external storage checks first and retry safely on failure.
