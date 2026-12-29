import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_UPLOAD_BYTES,
  createCanonicalArtifactKey,
  createDocumentProcessor,
  createHttpIsolatedConverter,
  createMockConverter,
  createMockScanner,
  validateDocumentBytes,
  type PrivateDocumentStorage,
} from './index.js';

const SHOP_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = '22222222-2222-4222-8222-222222222222';
const sha256 = (value: Buffer) => createHash('sha256').update(value).digest('hex');

function pdf(pages = 1) {
  return Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n${Array.from({ length: pages }, (_, i) => `${i + 2} 0 obj << /Type /Page >> endobj\n`).join('')}%%EOF\n`, 'latin1');
}

function png() {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const length = Buffer.alloc(4); length.writeUInt32BE(13);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(4, 0); ihdr.writeUInt32BE(4, 4);
  const iendLength = Buffer.alloc(4);
  return Buffer.concat([signature, length, Buffer.from('IHDR'), ihdr, Buffer.alloc(4), iendLength, Buffer.from('IEND'), Buffer.alloc(4)]);
}

function compressedZip(name: string, content: Buffer) {
  const nameBytes = Buffer.from(name);
  const compressed = deflateRawSync(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(content.length, 22); local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(content.length, 24); central.writeUInt16LE(nameBytes.length, 28);
  const centralOffset = local.length + nameBytes.length + compressed.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + nameBytes.length, 12); eocd.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([local, nameBytes, compressed, central, nameBytes, eocd]);
}

function memoryStorage(initial: Map<string, Buffer> = new Map()): PrivateDocumentStorage {
  const objects = initial;
  return {
    backend: 'test',
    async putStream(key, stream, options) {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of stream) {
        const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += part.length;
        if (bytes > options.maxBytes) throw new Error('too large');
        chunks.push(part);
      }
      const body = Buffer.concat(chunks, bytes);
      if (!bytes || (options.expectedBytes !== undefined && options.expectedBytes !== bytes)) throw new Error('bad size');
      objects.set(key, body);
      return { key, bytes, sha256: sha256(body), contentType: options.contentType };
    },
    async openStream(key) {
      const body = objects.get(key);
      if (!body) throw new Error('missing');
      return { stream: Readable.from(body), contentLength: body.length };
    },
    async headObject(key) {
      const body = objects.get(key);
      return body ? { key, bytes: body.length } : null;
    },
    async deleteObject(key) { objects.delete(key); },
    async verifyIntegrity(key, expected) {
      const body = objects.get(key);
      if (!body) return { ok: false, reason: 'object_missing' };
      const actualSha256 = sha256(body);
      if (body.length !== expected.bytes) return { ok: false, reason: 'size_mismatch' };
      if (actualSha256 !== expected.sha256) return { ok: false, reason: 'sha256_mismatch' };
      return { ok: true, actualBytes: body.length, actualSha256 };
    },
  };
}

describe('internal document processing guards', () => {
  it('rejects unsupported, malformed, path-traversing, and oversized documents', () => {
    expect(() => validateDocumentBytes('bad.pdf', Buffer.from('not a PDF'))).toThrow();
    expect(() => validateDocumentBytes('../sample.pdf', pdf())).toThrow();
    expect(() => validateDocumentBytes('sample.exe', Buffer.from('MZ'))).toThrow();
    expect(() => validateDocumentBytes('large.pdf', Buffer.alloc(MAX_UPLOAD_BYTES + 1))).toThrow();
  });

  it('rejects OOXML archive expansion bombs before extraction', () => {
    const bomb = compressedZip('word/document.xml', Buffer.alloc(1_000_000, 'A'));
    expect(() => validateDocumentBytes('large.docx', bomb)).toThrow(/office_expansion_limit/);
  });

  it('keeps processing disabled unless explicitly enabled', async () => {
    const storage = memoryStorage();
    const scan = vi.fn(() => Promise.resolve({ clean: true as const, scanner: 'mock', mode: 'mock' as const, durationMs: 0, checkedAt: new Date() }));
    const processor = createDocumentProcessor({ storage, scanner: { name: 'mock', mode: 'mock', scan }, converter: createMockConverter(() => ({ ok: false, reason: 'conversion_failed' })) });
    await expect(processor.processQuarantinedDocument({ shopId: SHOP_ID, orderId: ORDER_ID, quarantineKey: createCanonicalArtifactKey(ORDER_ID), originalName: 'a.pdf', expectedSourceSha256: 'a'.repeat(64), expectedSourceBytes: 1 })).resolves.toEqual({ securityStatus: 'error', failureCode: 'processing_disabled' });
    expect(scan).not.toHaveBeenCalled();
  });

  it('rejects mock scanner and converter configuration for production', () => {
    const productionStorage = { ...memoryStorage(), backend: 'r2' as const };
    expect(() => createDocumentProcessor({ enabled: true, env: { NODE_ENV: 'production' }, storage: productionStorage, scanner: createMockScanner(() => ({ clean: true })), converter: createMockConverter(() => ({ ok: false, reason: 'conversion_failed' })) })).toThrow(/Mock scanner and converter modes are forbidden/);
  });

  it('fails closed when scanner readiness or definition freshness is not verified', async () => {
    const source = pdf();
    const key = createCanonicalArtifactKey(ORDER_ID);
    const objects = new Map([[key, source]]);
    const storage = memoryStorage(objects);
    const scan = vi.fn(() => Promise.resolve({ clean: true as const, scanner: 'mock', mode: 'mock' as const, durationMs: 0, checkedAt: new Date() }));
    const processor = createDocumentProcessor({ enabled: true, env: { NODE_ENV: 'test' }, storage, scanner: { name: 'mock', mode: 'mock', scan }, converter: createMockConverter(() => ({ ok: false, reason: 'conversion_failed' })), verifyScannerReadiness: async () => false });
    const result = await processor.processQuarantinedDocument({ shopId: SHOP_ID, orderId: ORDER_ID, quarantineKey: key, originalName: 'sample.pdf', expectedSourceSha256: sha256(source), expectedSourceBytes: source.length });
    expect(result).toEqual({ securityStatus: 'error', failureCode: 'scanner_not_ready_or_stale' });
    expect(scan).not.toHaveBeenCalled();
  });

  it('uses canonical order-scoped keys and rejects source digest mismatch before scanning', async () => {
    const source = pdf();
    const key = createCanonicalArtifactKey(ORDER_ID);
    expect(key).toMatch(new RegExp(`^documents/${ORDER_ID}/[a-f0-9-]{36}$`));
    const scan = vi.fn(() => Promise.resolve({ clean: true as const, scanner: 'mock', mode: 'mock' as const, durationMs: 0, checkedAt: new Date() }));
    const processor = createDocumentProcessor({ enabled: true, env: { NODE_ENV: 'test' }, storage: memoryStorage(new Map([[key, source]])), scanner: { name: 'mock', mode: 'mock', scan }, converter: createMockConverter(() => ({ ok: false, reason: 'conversion_failed' })) });
    const result = await processor.processQuarantinedDocument({ shopId: SHOP_ID, orderId: ORDER_ID, quarantineKey: key, originalName: 'sample.pdf', expectedSourceSha256: 'f'.repeat(64), expectedSourceBytes: source.length });
    expect(result).toEqual({ securityStatus: 'failed', failureCode: 'source_sha256_mismatch' });
    expect(scan).not.toHaveBeenCalled();
  });

  it('rejects malware and conversion failures without creating print artifacts', async () => {
    const source = pdf();
    const key = createCanonicalArtifactKey(ORDER_ID);
    const objects = new Map([[key, source]]);
    const storage = memoryStorage(objects);
    const infected = createDocumentProcessor({ enabled: true, env: { NODE_ENV: 'test' }, storage, scanner: createMockScanner(() => ({ clean: false, reason: 'infected' })), converter: createMockConverter(() => ({ ok: true, normalizedPdf: pdf(), previewPng: png(), pageCount: 1 })) });
    const infectedResult = await infected.processQuarantinedDocument({ shopId: SHOP_ID, orderId: ORDER_ID, quarantineKey: key, originalName: 'sample.pdf', expectedSourceSha256: sha256(source), expectedSourceBytes: source.length });
    expect(infectedResult).toEqual({ securityStatus: 'failed', failureCode: 'malware_detected' });
    expect(objects.size).toBe(1);

    const converterFailure = createDocumentProcessor({ enabled: true, env: { NODE_ENV: 'test' }, storage, scanner: createMockScanner(() => ({ clean: true })), converter: createMockConverter(() => ({ ok: false, reason: 'conversion_timeout' })) });
    const failed = await converterFailure.processQuarantinedDocument({ shopId: SHOP_ID, orderId: ORDER_ID, quarantineKey: key, originalName: 'sample.pdf', expectedSourceSha256: sha256(source), expectedSourceBytes: source.length });
    expect(failed).toEqual({ securityStatus: 'error', failureCode: 'conversion_timeout' });
  });

  it('rejects malformed normalized output', async () => {
    const source = pdf();
    const key = createCanonicalArtifactKey(ORDER_ID);
    const objects = new Map([[key, source]]);
    const storage = memoryStorage(objects);
    const processor = createDocumentProcessor({ enabled: true, env: { NODE_ENV: 'test' }, storage, scanner: createMockScanner(() => ({ clean: true })), converter: createMockConverter(() => ({ ok: true, normalizedPdf: Buffer.from('not pdf'), previewPng: png(), pageCount: 1 })) });
    const result = await processor.processQuarantinedDocument({ shopId: SHOP_ID, orderId: ORDER_ID, quarantineKey: key, originalName: 'sample.pdf', expectedSourceSha256: sha256(source), expectedSourceBytes: source.length });
    expect(result.securityStatus).toBe('error');
    expect(objects.size).toBe(1);
  });

  it('derives page count from normalized bytes rather than the converter-supplied count', async () => {
    const source = pdf(1);
    const key = createCanonicalArtifactKey(ORDER_ID);
    const processor = createDocumentProcessor({ enabled: true, env: { NODE_ENV: 'test' }, storage: memoryStorage(new Map([[key, source]])), scanner: createMockScanner(() => ({ clean: true })), converter: createMockConverter(() => ({ ok: true, normalizedPdf: pdf(2), previewPng: png(), pageCount: 99 })) });
    const result = await processor.processQuarantinedDocument({ shopId: SHOP_ID, orderId: ORDER_ID, quarantineKey: key, originalName: 'sample.pdf', declaredContentType: 'application/pdf', expectedSourceSha256: sha256(source), expectedSourceBytes: source.length });
    expect(result.securityStatus).toBe('passed');
    if (result.securityStatus === 'passed') {
      expect(result.evidence.pageCount).toBe(2);
      expect(result.evidence.converter.mode).toBe('mock');
    }
  });

  it('rejects converter payloads whose integrity headers do not match returned bytes', async () => {
    const normalizedPdf = pdf();
    const previewPng = png();
    const prefix = Buffer.alloc(8); prefix.writeBigUInt64BE(BigInt(previewPng.length));
    const payload = Buffer.concat([prefix, previewPng, normalizedPdf]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(payload, { status: 200, headers: { 'x-preview-length': String(previewPng.length), 'x-page-count': '1', 'x-normalized-sha256': '0'.repeat(64), 'x-preview-sha256': sha256(previewPng) } })));
    try {
      const converter = createHttpIsolatedConverter({ workerUrl: 'http://worker.internal', workerToken: 'a'.repeat(32) });
      await expect(converter.convertToSafePdfAndPreview({ fileName: 'sample.pdf', detectedFormat: 'pdf', sourceBytes: pdf() })).resolves.toMatchObject({ ok: false, reason: 'invalid_output' });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
