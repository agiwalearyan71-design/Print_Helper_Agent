import { describe, expect, it, vi } from 'vitest';
import { reserveStorageBytes, type StorageQuotaTransaction } from './quota.js';
import { STORAGE_STOP_BYTES, STORAGE_WARNING_BYTES } from './policy.js';

function transactionWithQuota(reservedBytes: bigint, storedBytes: bigint) {
  const queryRaw = vi.fn().mockResolvedValue([{ reservedBytes, storedBytes }]);
  const executeRaw = vi.fn().mockResolvedValue(1);
  const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw } as unknown as StorageQuotaTransaction;
  return { tx, queryRaw, executeRaw };
}

describe('database storage reservations', () => {
  it('locks the shared quota row before reserving bytes', async () => {
    const { tx, queryRaw, executeRaw } = transactionWithQuota(100n, 200n);
    const result = await reserveStorageBytes(tx, 50);

    expect(result).toEqual({
      allowed: true,
      warning: false,
      reservedBytes: 150,
      storedBytes: 200,
      projectedBytes: 350,
    });
    expect(queryRaw).toHaveBeenCalledOnce();
    expect(queryRaw.mock.calls[0]![0].strings.join(' ')).toContain('FOR UPDATE');
    expect(executeRaw).toHaveBeenCalledOnce();
    expect(executeRaw.mock.calls[0]![0].strings.join(' ')).toContain('<= ');
  });

  it('warns when the reservation reaches the warning threshold', async () => {
    const { tx, executeRaw } = transactionWithQuota(BigInt(STORAGE_WARNING_BYTES - 1), 0n);
    const result = await reserveStorageBytes(tx, 1);

    expect(result.allowed).toBe(true);
    expect(result.warning).toBe(true);
    expect(executeRaw).toHaveBeenCalledOnce();
  });

  it('does not update the quota when the hard stop would be exceeded', async () => {
    const { tx, executeRaw } = transactionWithQuota(BigInt(STORAGE_STOP_BYTES), 0n);
    const result = await reserveStorageBytes(tx, 1);

    expect(result.allowed).toBe(false);
    expect(result.warning).toBe(true);
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it('rejects invalid reservation sizes and missing quota rows', async () => {
    const { tx } = transactionWithQuota(0n, 0n);
    await expect(reserveStorageBytes(tx, 0)).rejects.toThrow('positive safe integer');
    await expect(reserveStorageBytes(tx, Number.NaN)).rejects.toThrow('positive safe integer');

    const missing = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      $executeRaw: vi.fn(),
    } as unknown as StorageQuotaTransaction;
    await expect(reserveStorageBytes(missing, 1)).rejects.toThrow('quota row is missing');
  });

  it('fails closed if the guarded database update affects no row', async () => {
    const { tx, executeRaw } = transactionWithQuota(0n, 0n);
    executeRaw.mockResolvedValue(0);

    await expect(reserveStorageBytes(tx, 1)).rejects.toThrow('changed unexpectedly');
  });
});
