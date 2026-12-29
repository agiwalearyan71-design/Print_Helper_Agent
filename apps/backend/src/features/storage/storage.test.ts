import { describe, expect, it } from 'vitest';
import { S3Client, HeadObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { createR2Storage, readR2Config } from './r2.js';
import { Readable } from 'node:stream';
import {
  createObjectKey,
  validateFile,
  validateOrder,
  storageCapacity,
  MiB,
  STORAGE_STOP_BYTES,
  STORAGE_WARNING_BYTES,
} from './policy.js';
const meta = (bytes: number) => ({ bytes, contentType: 'application/pdf' as const });
const config = {
  accountId: 'a'.repeat(32),
  bucket: 'rn-test',
  accessKeyId: 'fake-local-key',
  secretAccessKey: 'fake-local-secret',
};
describe('R2 storage foundation (no network)', () => {
  it.each([1, 4, 10, 50, 100])('accepts and signs a %i MiB reservation', async (size) => {
    const storage = createR2Storage(config);
    try {
      const key = createObjectKey(randomUUID());
      const signed = await storage.signUpload(key, meta(size * MiB));
      const url = new URL(signed.url);
      expect(url.hostname).toContain(config.accountId + '.r2.cloudflarestorage.com');
      expect(url.pathname).toContain(key);
      expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
      expect(url.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toEqual(
        expect.arrayContaining(['content-length', 'content-type', 'host', 'if-none-match']),
      );
      expect(signed.headers).toEqual({ 'Content-Type': 'application/pdf', 'If-None-Match': '*' });
      expect(signed.bytes).toBe(size * MiB);
      expect(signed.url).not.toContain(config.secretAccessKey);
      const download = await storage.signDownload(key);
      expect(new URL(download.url).searchParams.get('X-Amz-Expires')).toBe('120');
    } finally {
      storage.close();
    }
  });
  it('rejects invalid files, order sums, and keys', async () => {
    for (const bytes of [0, -1, NaN, 1.1, 100 * MiB + 1])
      expect(() => validateFile(meta(bytes))).toThrow();
    expect(() => validateFile({ bytes: 1, contentType: 'text/html' })).toThrow();
    expect(validateOrder([meta(100 * MiB), meta(100 * MiB), meta(50 * MiB)]).bytes).toBe(250 * MiB);
    expect(() => validateOrder([meta(100 * MiB), meta(100 * MiB), meta(51 * MiB)])).toThrow();
    expect(() => validateOrder([])).toThrow();
    expect(() => validateOrder(Array.from({ length: 21 }, () => meta(1)))).toThrow();
    expect(() => createObjectKey('../bad')).toThrow();
  });
  it('checks conservative storage thresholds', () => {
    expect(storageCapacity(STORAGE_WARNING_BYTES - 1, 1)).toEqual({ allowed: true, warning: true });
    expect(storageCapacity(STORAGE_STOP_BYTES, 1)).toEqual({ allowed: false, warning: true });
    expect(() => storageCapacity(-1, 1)).toThrow();
  });
  it('configuration is optional but invalid partial settings are rejected', () => {
    expect(readR2Config({})).toBeUndefined();
    expect(() => readR2Config({ R2_BUCKET: 'test' })).toThrow();
    expect(
      readR2Config({
        R2_ACCOUNT_ID: config.accountId,
        R2_BUCKET: config.bucket,
        R2_ACCESS_KEY_ID: config.accessKeyId,
        R2_SECRET_ACCESS_KEY: config.secretAccessKey,
      }),
    ).toEqual(config);
  });
  it('checks metadata and deletes with mocked S3, without transferring bytes', async () => {
    const client = new S3Client({ region: 'auto', credentials: config });
    const key = createObjectKey(randomUUID());
    let deletes = 0;
    // Stub SDK send at the transport boundary.
    const { vi } = await import('vitest');
    vi.spyOn(client, 'send').mockImplementation(async (cmd: unknown) => {
      if (cmd instanceof HeadObjectCommand) {
        expect(cmd.input.Key).toBe(key);
        return { ContentLength: MiB, ContentType: 'application/pdf', ETag: '"local"' };
      }
      if (cmd instanceof DeleteObjectCommand) {
        expect(cmd.input.Key).toBe(key);
        deletes++;
        return {};
      }
      throw new Error('Unexpected S3 operation');
    });
    const storage = createR2Storage(config, client);
    try {
      await expect(storage.verifyUploaded(key, meta(MiB))).resolves.toMatchObject({
        bytes: MiB,
        etag: '"local"',
      });
      await expect(storage.verifyUploaded(key, meta(MiB + 1))).rejects.toThrow();
      await storage.deleteObject(key);
      expect(deletes).toBe(1);
    } finally {
      storage.close();
    }
  });
  it('opens a private object as a server-side stream without returning a signed URL', async () => {
    const client = new S3Client({ region: 'auto', credentials: config });
    const key = createObjectKey(randomUUID());
    const bytes = Buffer.from('synthetic-print-preview-fixture');
    const { vi } = await import('vitest');
    vi.spyOn(client, 'send').mockImplementation(async (cmd: unknown) => {
      expect(cmd).toBeInstanceOf(GetObjectCommand);
      expect((cmd as GetObjectCommand).input.Key).toBe(key);
      return { Body: Readable.from([bytes]), ContentLength: bytes.length };
    });
    const storage = createR2Storage(config, client);
    try {
      const opened = await storage.openObject(key);
      expect(opened.contentLength).toBe(bytes.length);
      const chunks: Buffer[] = [];
      for await (const chunk of opened.body) chunks.push(Buffer.from(chunk));
      expect(Buffer.concat(chunks)).toEqual(bytes);
    } finally { storage.close(); }
  });
});
