import type { PrismaClient } from '@prisma/client';
import type { PrivateDocumentStorage } from './storage-adapter.js';
import type { createDocumentProcessor, ProcessDocumentResult } from './processor.js';
import {
  claimDocumentForProcessing,
  persistDocumentProcessingResult,
  recordDocumentProcessingFailure,
} from './persistence.js';

type Processor = ReturnType<typeof createDocumentProcessor>;

/** Internal DB-owned processing entry point. This is intentionally not mounted by any router. */
export async function processCanonicalPrintFile(
  db: PrismaClient,
  input: { fileId: string; orderId: string; shopId: string },
  deps: { processor: Processor; storage: PrivateDocumentStorage },
) {
  const file = await claimDocumentForProcessing(db, input);
  if (!file) return { status: 'not_claimed' as const };

  let output: ProcessDocumentResult | undefined;
  try {
    output = await deps.processor.processQuarantinedDocument({
      shopId: file.shopId,
      orderId: file.orderId,
      quarantineKey: file.objectKey,
      originalName: file.originalName,
      declaredContentType: file.declaredContentType,
      expectedSourceSha256: file.sha256,
      expectedSourceBytes: file.bytes,
    });
    const persisted = await persistDocumentProcessingResult(db, { ...input, result: output });
    if (output.securityStatus === 'passed' && persisted !== 'persisted') {
      await Promise.all([
        deps.storage.deleteObject(output.evidence.normalizedKey).catch(() => undefined),
        deps.storage.deleteObject(output.evidence.previewKey).catch(() => undefined),
      ]);
    }
    return { status: persisted, securityStatus: persisted === 'rejected' ? 'error' as const : output.securityStatus } as const;
  } catch {
    await recordDocumentProcessingFailure(db, { ...input, code: 'processing_error' }).catch(() => undefined);
    if (output?.securityStatus === 'passed') {
      await Promise.all([
        deps.storage.deleteObject(output.evidence.normalizedKey).catch(() => undefined),
        deps.storage.deleteObject(output.evidence.previewKey).catch(() => undefined),
      ]);
    }
    return { status: 'error' as const, securityStatus: 'error' as const };
  }
}
