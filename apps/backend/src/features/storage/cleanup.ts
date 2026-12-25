import type { Prisma, PrismaClient } from '@prisma/client';
import { confirmStorageDeletion, type StorageLifecycleTransaction } from './lifecycle.js';

export type CleanupDatabase = Pick<PrismaClient, '$transaction' | 'printFile'>;
type ObjectStorage = {
  deleteObject(key: string): Promise<void>;
};

type CleanupFile = {
  id: string;
  objectKey: string;
};

export type CleanupResult = {
  scanned: number;
  cleaned: number;
  failed: number;
};

/**
 * Delete uploaded files whose retention deadline has passed.
 *
 * The object deletion happens before the database transition. If the database
 * transaction fails, the next run safely retries the idempotent object delete.
 * Pending uploads are intentionally excluded until a claim/lease prevents a
 * concurrent upload-completion request from racing with cleanup.
 */
export async function cleanExpiredStorageFiles(
  db: CleanupDatabase,
  storage: ObjectStorage,
  options: { now?: Date; batchSize?: number } = {},
): Promise<CleanupResult> {
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? 25;

  if (!Number.isFinite(now.getTime())) {
    throw new Error('Cleanup time must be a valid date.');
  }
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100) {
    throw new Error('Cleanup batch size must be between 1 and 100.');
  }

  const files = (await db.printFile.findMany({
    where: {
      status: 'uploaded',
      deleteAfter: { not: null, lte: now },
    },
    orderBy: { deleteAfter: 'asc' },
    take: batchSize,
    select: { id: true, objectKey: true },
  })) as CleanupFile[];

  let cleaned = 0;
  let failed = 0;

  for (const file of files) {
    try {
      await storage.deleteObject(file.objectKey);
      await db.$transaction(async (tx: Prisma.TransactionClient) => {
        await confirmStorageDeletion(
          tx as StorageLifecycleTransaction,
          file.id,
        );
      });
      cleaned++;
    } catch {
      failed++;
    }
  }

  return { scanned: files.length, cleaned, failed };
}
