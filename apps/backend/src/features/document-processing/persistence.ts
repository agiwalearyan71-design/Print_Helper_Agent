import type { Prisma, PrismaClient } from '@prisma/client';
import { checkObjectKey } from '../storage/policy.js';
import type { ProcessDocumentResult } from './processor.js';
import { PipelineError, SHA256_PATTERN } from './types.js';

type Tx = Pick<Prisma.TransactionClient, '$queryRaw' | 'printFile'>;
const detectedMime = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

function belongsToOrder(key: string, orderId: string): boolean {
  try {
    return checkObjectKey(key).split('/')[1]?.toLowerCase() === orderId.toLowerCase();
  } catch {
    return false;
  }
}

function failureCode(value: string): string {
  return /^[a-z0-9_]{1,100}$/i.test(value) ? value : 'processing_failed';
}

async function lockFile(tx: Tx, input: { fileId: string; orderId: string; shopId: string }) {
  await tx.$queryRaw`SELECT id FROM "PrintOrder" WHERE id=${input.orderId} AND "shopId"=${input.shopId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "PrintFile" WHERE id=${input.fileId} AND "orderId"=${input.orderId} FOR UPDATE`;
}

/** Atomically claim a DB-owned uploaded file. Caller gets no object key from client input. */
export async function claimDocumentForProcessing(
  db: PrismaClient,
  input: { fileId: string; orderId: string; shopId: string },
  now = new Date(),
): Promise<{ fileId: string; orderId: string; shopId: string; objectKey: string; bytes: number; originalName: string; declaredContentType?: string; sha256: string } | undefined> {
  return db.$transaction(async (tx) => {
    await lockFile(tx, input);
    const file = await tx.printFile.findFirst({
      where: { id: input.fileId, orderId: input.orderId, order: { shopId: input.shopId } },
      select: { id: true, orderId: true, objectKey: true, bytes: true, originalName: true, declaredContentType: true, sha256: true, status: true, securityStatus: true },
    });
    if (!file || file.status !== 'uploaded' || !['pending', 'error'].includes(file.securityStatus)) return undefined;
    if (!belongsToOrder(file.objectKey, file.orderId) || !file.sha256 || !SHA256_PATTERN.test(file.sha256))
      throw new PipelineError(409, 'SOURCE_EVIDENCE_MISSING', 'Uploaded source evidence is incomplete.');
    const claimed = await tx.printFile.updateMany({
      where: { id: file.id, orderId: file.orderId, status: 'uploaded', securityStatus: file.securityStatus },
      data: { securityStatus: 'scanning', failureCode: null },
    });
    if (claimed.count !== 1) return undefined;
    return {
      fileId: file.id,
      orderId: file.orderId,
      shopId: input.shopId,
      objectKey: file.objectKey,
      bytes: file.bytes,
      originalName: file.originalName ?? 'document.bin',
      declaredContentType: file.declaredContentType ?? undefined,
      sha256: file.sha256,
    };
  }, { isolationLevel: 'Serializable' });
}

/**
 * Persist only evidence produced by real scanner/converter modes and bound to
 * the exact uploaded PrintFile. Existing schema fields hold printable facts;
 * the full provenance contract is documented as requiring additive schema work.
 */
export async function persistDocumentProcessingResult(
  db: PrismaClient,
  input: { fileId: string; orderId: string; shopId: string; result: ProcessDocumentResult; now?: Date },
): Promise<'persisted' | 'stale' | 'rejected'> {
  const now = input.now ?? new Date();
  return db.$transaction(async (tx) => {
    await lockFile(tx, input);
    const file = await tx.printFile.findFirst({
      where: { id: input.fileId, orderId: input.orderId, order: { shopId: input.shopId } },
      select: { id: true, orderId: true, objectKey: true, bytes: true, status: true, securityStatus: true, sha256: true },
    });
    if (!file || file.status !== 'uploaded' || file.securityStatus !== 'scanning') return 'stale';

    const result = input.result;
    let update: Prisma.PrintFileUpdateManyMutationInput;
    let rejected = false;
    if (result.securityStatus !== 'passed') {
      update = {
        securityStatus: result.securityStatus,
        securityCheckedAt: now,
        failureCode: failureCode(result.failureCode),
        normalizedKey: null,
        normalizedContentType: null,
        normalizedSha256: null,
        previewKey: null,
        pageCount: null,
      };
    } else {
      const evidence = result.evidence;
      const trustworthy =
        evidence.structuralValidationPassed === true &&
        evidence.malwareScan.status === 'clean' && evidence.malwareScan.mode === 'real' &&
        evidence.normalizedScan.status === 'clean' && evidence.normalizedScan.mode === 'real' &&
        evidence.converter.mode === 'real' && evidence.converter.name.length > 0 &&
        evidence.pageCountMethod === 'poppler_pdfinfo' &&
        evidence.sourceBytes === file.bytes && evidence.sourceSha256.toLowerCase() === file.sha256?.toLowerCase() &&
        SHA256_PATTERN.test(evidence.sourceSha256) && SHA256_PATTERN.test(evidence.normalizedSha256) &&
        SHA256_PATTERN.test(evidence.previewSha256) && detectedMime.has(evidence.detectedContentType) &&
        evidence.normalizedContentType === 'application/pdf' && evidence.previewContentType === 'image/png' &&
        belongsToOrder(file.objectKey, file.orderId) &&
        belongsToOrder(evidence.normalizedKey, file.orderId) && belongsToOrder(evidence.previewKey, file.orderId) &&
        Number.isSafeInteger(evidence.pageCount) && evidence.pageCount >= 1 && evidence.pageCount <= 100 &&
        Number.isSafeInteger(evidence.normalizedBytes) && evidence.normalizedBytes > 0 &&
        Number.isSafeInteger(evidence.previewBytes) && evidence.previewBytes > 0 &&
        Number.isFinite(Date.parse(evidence.securityCheckedAt)) &&
        Number.isFinite(Date.parse(evidence.malwareScan.checkedAt)) &&
        Number.isFinite(Date.parse(evidence.normalizedScan.checkedAt)) &&
        Number.isFinite(Date.parse(evidence.malwareScan.definitionsUpdatedAt ?? '')) &&
        Number.isFinite(Date.parse(evidence.normalizedScan.definitionsUpdatedAt ?? '')) &&
        evidence.malwareScan.scanner.length > 0 && evidence.normalizedScan.scanner.length > 0 &&
        evidence.normalizedKey !== evidence.previewKey;
      if (!trustworthy) {
        rejected = true;
        update = {
          securityStatus: 'error',
          securityCheckedAt: now,
          failureCode: 'untrusted_security_evidence',
          normalizedKey: null,
          normalizedContentType: null,
          normalizedSha256: null,
          previewKey: null,
          pageCount: null,
        };
      } else {
        update = {
          securityStatus: 'passed',
          securityCheckedAt: new Date(evidence.securityCheckedAt),
          detectedContentType: evidence.detectedContentType,
          sha256: evidence.sourceSha256,
          normalizedKey: evidence.normalizedKey,
          normalizedContentType: evidence.normalizedContentType,
          normalizedSha256: evidence.normalizedSha256,
          previewKey: evidence.previewKey,
          pageCount: evidence.pageCount,
          failureCode: null,
        };
      }
    }
    const updated = await tx.printFile.updateMany({
      where: { id: file.id, orderId: file.orderId, status: 'uploaded', securityStatus: 'scanning' },
      data: update,
    });
    return updated.count === 1 ? (rejected ? 'rejected' : 'persisted') : 'stale';
  }, { isolationLevel: 'Serializable' });
}

export async function recordDocumentProcessingFailure(
  db: PrismaClient,
  input: { fileId: string; orderId: string; shopId: string; code?: string; now?: Date },
): Promise<'persisted' | 'stale' | 'rejected'> {
  return persistDocumentProcessingResult(db, {
    ...input,
    result: { securityStatus: 'error', failureCode: failureCode(input.code ?? 'processing_failed') },
    now: input.now,
  });
}
