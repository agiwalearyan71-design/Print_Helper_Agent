import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { S3Client } from '@aws-sdk/client-s3';
import { createR2Storage, type R2Config } from '../storage/r2.js';
import { checkObjectKey, createObjectKey } from '../storage/policy.js';
import { MAX_NORMALIZED_BYTES, MAX_PREVIEW_BYTES, PipelineError } from './types.js';

export type PrivateDocumentStorage = {
  readonly backend: 'r2' | 'test';
  putStream(
    key: string,
    stream: Readable,
    options: { contentType: 'application/pdf' | 'image/png'; maxBytes: number; expectedBytes?: number },
  ): Promise<{ key: string; bytes: number; sha256: string; contentType: string }>;
  openStream(key: string): Promise<{ stream: Readable; contentLength?: number }>;
  headObject(key: string): Promise<{ key: string; bytes: number; contentType?: string; etag?: string } | null>;
  deleteObject(key: string): Promise<void>;
  verifyIntegrity(
    key: string,
    expected: { sha256: string; bytes: number },
  ): Promise<{ ok: true; actualBytes: number; actualSha256: string } | { ok: false; reason: string }>;
  close?(): void;
};

/** Canonical key shape remains documents/<order UUID>/<object UUID>; file/order scope comes from Prisma. */
export function createCanonicalArtifactKey(orderId: string): string {
  return createObjectKey(orderId);
}

/**
 * Adapter over the one canonical R2 client/configuration. It deliberately does
 * not authorize a key: callers must obtain keys from a shop/order-scoped DB row.
 */
export function createCanonicalDocumentStorage(config: R2Config, client?: S3Client): PrivateDocumentStorage {
  const r2 = createR2Storage(config, client);
  return {
    backend: 'r2',
    async putStream(key, stream, options) {
      const safeKey = checkObjectKey(key);
      const maxBytes = Math.min(options.maxBytes, options.contentType === 'application/pdf' ? MAX_NORMALIZED_BYTES : MAX_PREVIEW_BYTES);
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
        throw new PipelineError(400, 'INVALID_STORAGE_LIMIT', 'Invalid processed document size limit.');
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of stream) {
        const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += part.length;
        if (bytes > maxBytes) throw new PipelineError(413, 'DOCUMENT_SIZE_LIMIT', 'Processed document exceeds its size limit.');
        chunks.push(part);
      }
      if (bytes < 1 || (options.expectedBytes !== undefined && bytes !== options.expectedBytes))
        throw new PipelineError(409, 'DOCUMENT_SIZE_MISMATCH', 'Processed document size did not match its reservation.');
      return r2.putPrivateObject(safeKey, Buffer.concat(chunks, bytes), options.contentType);
    },
    async openStream(key) {
      const object = await r2.openObject(checkObjectKey(key));
      return { stream: object.body, contentLength: object.contentLength };
    },
    headObject: (key) => r2.headObject(checkObjectKey(key)),
    deleteObject: (key) => r2.deleteObject(checkObjectKey(key)),
    async verifyIntegrity(key, expected) {
      if (!/^[a-f0-9]{64}$/i.test(expected.sha256) || !Number.isSafeInteger(expected.bytes) || expected.bytes < 1)
        return { ok: false, reason: 'invalid_expected_integrity' };
      try {
        const { body: stream } = await r2.openObject(checkObjectKey(key));
        const hash = createHash('sha256');
        let actualBytes = 0;
        for await (const chunk of stream) {
          const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          actualBytes += part.length;
          if (actualBytes > expected.bytes) return { ok: false, reason: 'size_mismatch' };
          hash.update(part);
        }
        const actualSha256 = hash.digest('hex');
        if (actualBytes !== expected.bytes) return { ok: false, reason: 'size_mismatch' };
        if (actualSha256 !== expected.sha256.toLowerCase()) return { ok: false, reason: 'sha256_mismatch' };
        return { ok: true, actualBytes, actualSha256 };
      } catch {
        return { ok: false, reason: 'object_unavailable' };
      }
    },
    close: () => r2.close(),
  };
}
