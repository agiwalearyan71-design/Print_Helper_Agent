import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createCanonicalArtifactKey, createCanonicalDocumentStorage } from './storage-adapter.js';

describe('canonical private R2 document adapter', () => {
  it('writes, reads and verifies derived bytes through the canonical R2 client', async () => {
    let stored = Buffer.alloc(0);
    const send = vi.fn(async (command: { constructor: { name: string }; input?: { Body?: Buffer } }) => {
      if (command.constructor.name === 'PutObjectCommand') stored = command.input?.Body ?? Buffer.alloc(0);
      if (command.constructor.name === 'HeadObjectCommand') return { ContentLength: stored.length, ContentType: 'application/pdf', ETag: 'synthetic' };
      if (command.constructor.name === 'GetObjectCommand') return { Body: Readable.from(stored), ContentLength: stored.length };
      return {};
    });
    const storage = createCanonicalDocumentStorage({ accountId: 'a'.repeat(32), bucket: 'private-documents', accessKeyId: 'synthetic-id', secretAccessKey: 'synthetic-secret' }, { send, destroy: vi.fn() } as never);
    const key = createCanonicalArtifactKey('22222222-2222-4222-8222-222222222222');
    const bytes = Buffer.from('%PDF-1.4 synthetic derived data');
    const written = await storage.putStream(key, Readable.from(bytes), { contentType: 'application/pdf', maxBytes: 1024, expectedBytes: bytes.length });
    expect(written.bytes).toBe(bytes.length);
    expect(await storage.verifyIntegrity(key, { sha256: written.sha256, bytes: written.bytes })).toEqual({ ok: true, actualBytes: bytes.length, actualSha256: written.sha256 });
    expect((await storage.headObject(key))?.contentType).toBe('application/pdf');
    await storage.close?.();
  });

  it('rejects arbitrary client-shaped storage keys before the R2 client is called', async () => {
    const send = vi.fn(async () => ({}));
    const storage = createCanonicalDocumentStorage({ accountId: 'a'.repeat(32), bucket: 'private-documents', accessKeyId: 'synthetic-id', secretAccessKey: 'synthetic-secret' }, { send, destroy: vi.fn() } as never);
    await expect(storage.openStream('../another-shop/original.pdf')).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    await storage.close?.();
  });
});
