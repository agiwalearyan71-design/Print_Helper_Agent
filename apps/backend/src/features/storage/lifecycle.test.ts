import { describe, expect, it, vi } from 'vitest';
import {
  completeStorageUpload,
  confirmStorageDeletion,
  releasePendingStorageReservation,
  type StorageLifecycleTransaction,
} from './lifecycle.js';

function transactionWithFile(
  file: { bytes: number; status: 'pending' | 'uploaded' | 'deleted' | 'failed' } | null,
) {
  const queryRaw = vi.fn().mockResolvedValue([{ id: 1 }]);
  const executeRaw = vi.fn().mockResolvedValue(1);
  const findUnique = vi.fn().mockResolvedValue(file);
  const updateMany = vi.fn().mockResolvedValue({ count: 1 });
  const tx = {
    $queryRaw: queryRaw,
    $executeRaw: executeRaw,
    printFile: { findUnique, updateMany },
  } as unknown as StorageLifecycleTransaction;

  return { tx, queryRaw, executeRaw, findUnique, updateMany };
}

describe('storage quota lifecycle', () => {
  it('moves a verified upload from reserved bytes to stored bytes', async () => {
    const { tx, queryRaw, executeRaw, updateMany } = transactionWithFile({
      bytes: 1024,
      status: 'pending',
    });

    await expect(completeStorageUpload(tx, 'file-1')).resolves.toBe(true);

    expect(queryRaw).toHaveBeenCalledOnce();
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'file-1', status: 'pending' },
      data: { status: 'uploaded' },
    });
    expect(executeRaw).toHaveBeenCalledOnce();
    expect(executeRaw.mock.calls[0]![0].join(' ')).toContain(
      '"reservedBytes" = "reservedBytes" -',
    );
    expect(executeRaw.mock.calls[0]![0].join(' ')).toContain(
      '"storedBytes" = "storedBytes" +',
    );
  });

  it('releases an expired pending reservation', async () => {
    const { tx, executeRaw, updateMany } = transactionWithFile({
      bytes: 2048,
      status: 'pending',
    });

    await expect(releasePendingStorageReservation(tx, 'file-2')).resolves.toBe(true);

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'file-2', status: 'pending' },
      data: { status: 'failed' },
    });
    expect(executeRaw.mock.calls[0]![0].join(' ')).toContain(
      '"reservedBytes" = "reservedBytes" -',
    );
  });

  it('releases stored bytes only when deletion is confirmed', async () => {
    const { tx, executeRaw, updateMany } = transactionWithFile({
      bytes: 4096,
      status: 'uploaded',
    });

    await expect(confirmStorageDeletion(tx, 'file-3')).resolves.toBe(true);

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'file-3', status: 'uploaded' },
      data: { status: 'deleted' },
    });
    expect(executeRaw.mock.calls[0]![0].join(' ')).toContain(
      '"storedBytes" = "storedBytes" -',
    );
  });

  it('is idempotent when the target state is already reached', async () => {
    const { tx, executeRaw, updateMany } = transactionWithFile({
      bytes: 1024,
      status: 'uploaded',
    });

    await expect(completeStorageUpload(tx, 'file-4')).resolves.toBe(false);

    expect(executeRaw).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('rejects invalid transitions and missing files', async () => {
    const wrongState = transactionWithFile({ bytes: 100, status: 'failed' });
    await expect(completeStorageUpload(wrongState.tx, 'file-5')).rejects.toThrow(
      'Cannot change file from failed to uploaded',
    );

    const missing = transactionWithFile(null);
    await expect(completeStorageUpload(missing.tx, 'file-6')).rejects.toThrow(
      'Print file not found',
    );
  });

  it('fails closed when the quota row or counter is inconsistent', async () => {
    const missingQuota = transactionWithFile({ bytes: 100, status: 'pending' });
    missingQuota.queryRaw.mockResolvedValue([]);
    await expect(completeStorageUpload(missingQuota.tx, 'file-7')).rejects.toThrow(
      'quota row is missing',
    );

    const insufficient = transactionWithFile({ bytes: 100, status: 'pending' });
    insufficient.executeRaw.mockResolvedValue(0);
    await expect(completeStorageUpload(insufficient.tx, 'file-8')).rejects.toThrow(
      'counters are inconsistent',
    );
  });
});
