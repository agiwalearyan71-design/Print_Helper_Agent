import { describe, expect, it, vi } from 'vitest';
import {
  cleanExpiredStorageFiles,
  type CleanupDatabase,
} from './cleanup.js';

function databaseWithFiles(files: Array<{ id: string; objectKey: string }>) {
  const findMany = vi.fn().mockResolvedValue(files);
  const queryRaw = vi.fn().mockResolvedValue([{ id: 1 }]);
  const executeRaw = vi.fn().mockResolvedValue(1);
  const findUnique = vi.fn().mockResolvedValue({ bytes: 1024, status: 'uploaded' });
  const updateMany = vi.fn().mockResolvedValue({ count: 1 });
  const lifecycleTransaction = {
    $queryRaw: queryRaw,
    $executeRaw: executeRaw,
    printFile: { findUnique, updateMany },
  };
  const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) =>
    callback(lifecycleTransaction),
  );
  const db = {
    printFile: { findMany },
    $transaction: transaction,
  } as unknown as CleanupDatabase;

  return { db, findMany, transaction, queryRaw, executeRaw, updateMany };
}

describe('expired storage cleanup', () => {
  it('deletes due uploaded files and confirms their database deletion', async () => {
    const { db, findMany, transaction, updateMany } = databaseWithFiles([
      { id: 'file-1', objectKey: 'documents/order/file-1' },
      { id: 'file-2', objectKey: 'documents/order/file-2' },
    ]);
    const deleteObject = vi.fn().mockResolvedValue(undefined);
    const now = new Date('2026-12-25T12:00:00.000Z');

    const result = await cleanExpiredStorageFiles(db, { deleteObject }, {
      now,
      batchSize: 10,
    });

    expect(result).toEqual({ scanned: 2, cleaned: 2, failed: 0 });
    expect(findMany).toHaveBeenCalledWith({
      where: { status: 'uploaded', deleteAfter: { not: null, lte: now } },
      orderBy: { deleteAfter: 'asc' },
      take: 10,
      select: { id: true, objectKey: true },
    });
    expect(deleteObject).toHaveBeenCalledTimes(2);
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(updateMany).toHaveBeenCalledTimes(2);
  });

  it('keeps failed object deletions retryable', async () => {
    const { db, transaction } = databaseWithFiles([
      { id: 'file-1', objectKey: 'documents/order/file-1' },
      { id: 'file-2', objectKey: 'documents/order/file-2' },
    ]);
    const deleteObject = vi.fn()
      .mockRejectedValueOnce(new Error('storage unavailable'))
      .mockResolvedValueOnce(undefined);

    const result = await cleanExpiredStorageFiles(db, { deleteObject });

    expect(result).toEqual({ scanned: 2, cleaned: 1, failed: 1 });
    expect(transaction).toHaveBeenCalledOnce();
  });

  it('validates batch size and time before querying', async () => {
    const { db, findMany } = databaseWithFiles([]);
    const storage = { deleteObject: vi.fn().mockResolvedValue(undefined) };
    await expect(cleanExpiredStorageFiles(db, storage, { batchSize: 0 })).rejects.toThrow(
      'between 1 and 100',
    );
    await expect(
      cleanExpiredStorageFiles(db, storage, { now: new Date(Number.NaN) }),
    ).rejects.toThrow('valid date');
    expect(findMany).not.toHaveBeenCalled();
  });
});
