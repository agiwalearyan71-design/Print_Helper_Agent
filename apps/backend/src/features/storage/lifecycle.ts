import type { Prisma } from '@prisma/client';

type FileRow = {
  bytes: number;
  status: 'pending' | 'uploaded' | 'deleted' | 'failed';
};

export type StorageLifecycleTransaction = Pick<
  Prisma.TransactionClient,
  '$queryRaw' | '$executeRaw' | 'printFile'
>;

type FileTransition = {
  from: FileRow['status'];
  to: FileRow['status'];
  counter: 'reserved' | 'stored';
  operation: 'promote' | 'release';
};

const transitions = {
  completeUpload: {
    from: 'pending',
    to: 'uploaded',
    counter: 'reserved',
    operation: 'promote',
  },
  releasePending: {
    from: 'pending',
    to: 'failed',
    counter: 'reserved',
    operation: 'release',
  },
  confirmDeletion: {
    from: 'uploaded',
    to: 'deleted',
    counter: 'stored',
    operation: 'release',
  },
} as const satisfies Record<string, FileTransition>;

/**
 * Move a file between storage states and update the matching quota counter.
 * Call inside a Prisma transaction. The quota lock serializes lifecycle changes
 * with new reservations and with other lifecycle changes.
 */
async function transitionFile(
  tx: StorageLifecycleTransaction,
  fileId: string,
  transition: FileTransition,
): Promise<boolean> {
  if (!fileId.trim()) {
    throw new Error('File ID is required.');
  }

  const quotaRows = await tx.$queryRaw<Array<{ id: number }>>`
    SELECT "id"
    FROM "StorageQuota"
    WHERE "id" = 1
    FOR UPDATE
  `;

  if (!quotaRows[0]) {
    throw new Error('Storage quota row is missing. Apply the storage quota migration first.');
  }

  const file = await tx.printFile.findUnique({
    where: { id: fileId },
    select: { bytes: true, status: true },
  });

  if (!file) {
    throw new Error('Print file not found.');
  }

  if (file.status === transition.to) {
    return false;
  }

  if (file.status !== transition.from) {
    throw new Error(`Cannot change file from ${file.status} to ${transition.to}.`);
  }

  if (!Number.isSafeInteger(file.bytes) || file.bytes < 1) {
    throw new Error('Print file byte count is invalid.');
  }

  const changed = await tx.printFile.updateMany({
    where: { id: fileId, status: transition.from },
    data: { status: transition.to },
  });

  if (changed.count !== 1) {
    throw new Error('Print file state changed unexpectedly.');
  }

  const bytes = BigInt(file.bytes);
  let updated: number;

  if (transition.operation === 'promote') {
    updated = await tx.$executeRaw`
      UPDATE "StorageQuota"
      SET "reservedBytes" = "reservedBytes" - ${bytes},
          "storedBytes" = "storedBytes" + ${bytes},
          "updatedAt" = NOW()
      WHERE "id" = 1
        AND "reservedBytes" >= ${bytes}
    `;
  } else if (transition.counter === 'reserved') {
    updated = await tx.$executeRaw`
      UPDATE "StorageQuota"
      SET "reservedBytes" = "reservedBytes" - ${bytes},
          "updatedAt" = NOW()
      WHERE "id" = 1
        AND "reservedBytes" >= ${bytes}
    `;
  } else {
    updated = await tx.$executeRaw`
      UPDATE "StorageQuota"
      SET "storedBytes" = "storedBytes" - ${bytes},
          "updatedAt" = NOW()
      WHERE "id" = 1
        AND "storedBytes" >= ${bytes}
    `;
  }

  if (updated !== 1) {
    throw new Error('Storage quota counters are inconsistent with the file record.');
  }

  return true;
}

/** Call only after HEAD verification has confirmed the uploaded object. */
export function completeStorageUpload(
  tx: StorageLifecycleTransaction,
  fileId: string,
): Promise<boolean> {
  return transitionFile(tx, fileId, transitions.completeUpload);
}

/**
 * Call only after the upload URL has expired and any object for the key has
 * been confirmed absent or successfully deleted.
 */
export function releasePendingStorageReservation(
  tx: StorageLifecycleTransaction,
  fileId: string,
): Promise<boolean> {
  return transitionFile(tx, fileId, transitions.releasePending);
}

/** Call only after object deletion has been confirmed by the storage provider. */
export function confirmStorageDeletion(
  tx: StorageLifecycleTransaction,
  fileId: string,
): Promise<boolean> {
  return transitionFile(tx, fileId, transitions.confirmDeletion);
}
