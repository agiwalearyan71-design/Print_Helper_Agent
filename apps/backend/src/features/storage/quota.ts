import type { Prisma } from '@prisma/client';
import { STORAGE_STOP_BYTES, storageCapacity } from './policy.js';

type QuotaRow = {
  reservedBytes: bigint;
  storedBytes: bigint;
};

export type StorageQuotaTransaction = Pick<
  Prisma.TransactionClient,
  '$queryRaw' | '$executeRaw'
>;

export type StorageReservationResult = {
  allowed: boolean;
  warning: boolean;
  reservedBytes: number;
  storedBytes: number;
  projectedBytes: number;
};

/**
 * Reserve bytes inside the same transaction that creates the pending PrintFile.
 * The singleton row lock serializes concurrent reservations across all shops.
 */
export async function reserveStorageBytes(
  tx: StorageQuotaTransaction,
  bytes: number,
): Promise<StorageReservationResult> {
  if (!Number.isSafeInteger(bytes) || bytes < 1) {
    throw new Error('Reservation must be a positive safe integer.');
  }

  const rows = await tx.$queryRaw<QuotaRow[]>` 
    SELECT "reservedBytes", "storedBytes"
    FROM "StorageQuota"
    WHERE "id" = 1
    FOR UPDATE
  `;

  const quota = rows[0];
  if (!quota) {
    throw new Error('Storage quota row is missing. Apply the storage quota migration first.');
  }

  const reservedBytes = Number(quota.reservedBytes);
  const storedBytes = Number(quota.storedBytes);
  if (![reservedBytes, storedBytes].every(Number.isSafeInteger)) {
    throw new Error('Storage quota counters are invalid.');
  }

  const capacity = storageCapacity(reservedBytes + storedBytes, bytes);
  const projectedBytes = reservedBytes + storedBytes + bytes;

  if (!capacity.allowed) {
    return {
      allowed: false,
      warning: capacity.warning,
      reservedBytes,
      storedBytes,
      projectedBytes,
    };
  }

  const increment = BigInt(bytes);
  const updated = await tx.$executeRaw`
    UPDATE "StorageQuota"
    SET "reservedBytes" = "reservedBytes" + ${increment},
        "updatedAt" = NOW()
    WHERE "id" = 1
      AND "reservedBytes" + "storedBytes" + ${increment} <= ${BigInt(STORAGE_STOP_BYTES)}
  `;

  if (updated !== 1) {
    throw new Error('Storage quota changed unexpectedly while the row was locked.');
  }

  return {
    allowed: true,
    warning: capacity.warning,
    reservedBytes: reservedBytes + bytes,
    storedBytes,
    projectedBytes,
  };
}
