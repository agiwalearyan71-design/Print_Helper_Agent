import { randomUUID } from 'node:crypto';
export const MiB = 1024 * 1024;
export const MAX_FILE_BYTES = 100 * MiB;
export const MAX_ORDER_BYTES = 250 * MiB;
export const MAX_ORDER_FILES = 20;
export const STORAGE_WARNING_BYTES = 5_000_000_000;
export const STORAGE_STOP_BYTES = 8_000_000_000;
export const UPLOAD_TTL_SECONDS = 300;
export const DOWNLOAD_TTL_SECONDS = 120;
export const PRINT_RETENTION_MS = 5 * 60_000;
export const ABANDONED_RETENTION_MS = 24 * 60 * 60_000;
const types = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export type FileType = (typeof types)[number];
export type FileMetadata = { bytes: number; contentType: FileType };
export function validateFile(input: { bytes: number; contentType: string }): FileMetadata {
  if (!Number.isSafeInteger(input.bytes) || input.bytes < 1 || input.bytes > MAX_FILE_BYTES)
    throw new Error('File must be 1 byte to 100 MiB.');
  if (!types.includes(input.contentType as FileType)) throw new Error('Unsupported document type.');
  return { bytes: input.bytes, contentType: input.contentType as FileType };
}
export function validateOrder(files: readonly { bytes: number; contentType: string }[]) {
  if (files.length < 1 || files.length > MAX_ORDER_FILES) throw new Error('Choose 1–20 files.');
  const metadata = files.map(validateFile);
  const bytes = metadata.reduce((total, file) => total + file.bytes, 0);
  if (bytes > MAX_ORDER_BYTES) throw new Error('Order exceeds 250 MiB.');
  return { files: metadata, bytes };
}
/** Caller must atomically reserve against all outstanding and stored bytes. Not a billing cap. */
export function storageCapacity(reservedAndStored: number, additional: number) {
  if (![reservedAndStored, additional].every((n) => Number.isSafeInteger(n) && n >= 0))
    throw new Error('Invalid storage counter.');
  const projected = reservedAndStored + additional;
  if (!Number.isSafeInteger(projected)) throw new Error('Invalid storage counter.');
  return { allowed: projected <= STORAGE_STOP_BYTES, warning: projected >= STORAGE_WARNING_BYTES };
}
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const keyPattern = new RegExp('^documents/' + uuid + '/' + uuid + '$');
export function checkObjectKey(key: string) {
  if (!keyPattern.test(key)) throw new Error('Invalid object key.');
  return key;
}
export function createObjectKey(orderId: string) {
  return checkObjectKey('documents/' + orderId + '/' + randomUUID());
}
