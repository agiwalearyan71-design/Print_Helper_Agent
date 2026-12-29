import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { claimDocumentForProcessing, persistDocumentProcessingResult } from './persistence.js';
import { createCanonicalArtifactKey } from './storage-adapter.js';
import type { ProcessDocumentResult } from './processor.js';
import type { PrismaClient } from '@prisma/client';

const SHOP = randomUUID();
const ORDER = randomUUID();
const FILE = randomUUID();
const sourceSha = 'a'.repeat(64);

function database(file: Record<string, unknown> | null) {
  const tx = {
    $queryRaw: vi.fn(async () => []),
    printFile: {
      findFirst: vi.fn(async () => file),
      updateMany: vi.fn(async (_arg?: unknown) => ({ count: 1 })),
    },
  };
  const db = { $transaction: vi.fn(async (run: (value: unknown) => unknown) => run(tx)) } as unknown as PrismaClient;
  return { db, tx };
}

function passedResult(mode: 'real' | 'mock'): ProcessDocumentResult {
  const now = new Date().toISOString();
  return {
    securityStatus: 'passed',
    evidence: {
      sourceSha256: sourceSha,
      sourceBytes: 100,
      detectedFormat: 'pdf',
      detectedContentType: 'application/pdf',
      structuralValidationPassed: true,
      malwareScan: { status: 'clean', scanner: 'clamav-test', mode, checkedAt: now, definitionsUpdatedAt: now },
      normalizedScan: { status: 'clean', scanner: 'clamav-test', mode, checkedAt: now, definitionsUpdatedAt: now },
      converter: { name: 'converter-test', mode },
      normalizedKey: createCanonicalArtifactKey(ORDER),
      normalizedContentType: 'application/pdf',
      normalizedSha256: 'b'.repeat(64),
      normalizedBytes: 120,
      previewKey: createCanonicalArtifactKey(ORDER),
      previewContentType: 'image/png',
      previewSha256: 'c'.repeat(64),
      previewBytes: 64,
      pageCount: 2,
      pageCountMethod: 'poppler_pdfinfo',
      securityCheckedAt: now,
    },
  };
}

const scanningFile = {
  id: FILE,
  orderId: ORDER,
  objectKey: createCanonicalArtifactKey(ORDER),
  bytes: 100,
  status: 'uploaded',
  securityStatus: 'scanning',
  sha256: sourceSha,
};

describe('canonical document persistence adapter', () => {
  it('does not claim a foreign-shop file for processing', async () => {
    const { db, tx } = database(null);
    await expect(claimDocumentForProcessing(db, { fileId: FILE, orderId: ORDER, shopId: SHOP })).resolves.toBeUndefined();
    expect(tx.printFile.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: FILE, orderId: ORDER, order: { shopId: SHOP } },
    }));
    expect(tx.printFile.updateMany).not.toHaveBeenCalled();
  });

  it('persists only real-mode evidence and leaves mock evidence in an error state', async () => {
    const { db, tx } = database(scanningFile);
    await expect(persistDocumentProcessingResult(db, { fileId: FILE, orderId: ORDER, shopId: SHOP, result: passedResult('mock') })).resolves.toBe('rejected');
    const update = tx.printFile.updateMany.mock.calls[0]![0] as { data: { securityStatus: string; failureCode: string } };
    expect(update.data).toMatchObject({ securityStatus: 'error', failureCode: 'untrusted_security_evidence' });
  });

  it('writes normalized evidence only to the matching uploaded file transition', async () => {
    const { db, tx } = database(scanningFile);
    await expect(persistDocumentProcessingResult(db, { fileId: FILE, orderId: ORDER, shopId: SHOP, result: passedResult('real') })).resolves.toBe('persisted');
    expect(tx.printFile.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: FILE, orderId: ORDER, status: 'uploaded', securityStatus: 'scanning' },
      data: expect.objectContaining({ securityStatus: 'passed', normalizedContentType: 'application/pdf', failureCode: null }),
    }));
  });

  it('rejects a stale or cross-order processing completion', async () => {
    const { db, tx } = database({ ...scanningFile, securityStatus: 'pending' });
    await expect(persistDocumentProcessingResult(db, { fileId: FILE, orderId: ORDER, shopId: SHOP, result: passedResult('real') })).resolves.toBe('stale');
    expect(tx.printFile.updateMany).not.toHaveBeenCalled();
  });
});
