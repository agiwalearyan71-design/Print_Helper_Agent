import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  MAX_NORMALIZED_BYTES,
  MAX_PDF_PAGES,
  MAX_PREVIEW_BYTES,
  type FileSecurityStatus,
  type SecurityEvidence,
} from './types.js';
import type { DocumentConverter } from './normalizer.js';
import type { MalwareScanner } from './scanner.js';
import { createCanonicalArtifactKey, type PrivateDocumentStorage } from './storage-adapter.js';
import {
  UnsafeDocumentError,
  countPdfPagesFromStructure,
  validateDocumentBytes,
} from './validator.js';

export type ProcessDocumentResult =
  | {
      securityStatus: 'passed';
      evidence: SecurityEvidence;
    }
  | {
      securityStatus: Extract<FileSecurityStatus, 'failed' | 'error'>;
      failureCode: string;
    };

export type ProcessDocumentInput = {
  shopId: string;
  orderId: string;
  quarantineKey: string;
  originalName: string;
  declaredContentType?: string;
  expectedSourceSha256: string;
  expectedSourceBytes: number;
};

export type PipelineProcessorDeps = {
  /** Processing is opt-in. No canonical route or bootstrap enables it in this phase. */
  enabled?: boolean;
  env?: NodeJS.ProcessEnv;
  storage: PrivateDocumentStorage;
  scanner: MalwareScanner;
  converter: DocumentConverter;
  /** Production processing must verify both daemon readiness and definition freshness. */
  verifyScannerReadiness?: () => Promise<boolean>;
  maxConcurrentJobs?: number;
};

const sha256Hex = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

/**
 * Complete fail-closed document processing pipeline:
 * 1. Read quarantined source from private storage and verify byte size + SHA-256
 * 2. Detect format from actual file bytes and perform deep structural validation
 * 3. Scan source bytes with malware scanner (fail closed on unavailable/timeout/error/infected)
 * 4. Normalize to safe print-ready PDF + preview PNG via isolated converter
 * 5. Validate normalized PDF and preview PNG structure
 * 6. Re-scan normalized PDF output
 * 7. Determine trustworthy pageCount from normalized PDF
 * 8. Write derived artifacts to private normalized/preview tiers
 * 9. Verify stored integrity; clean up derived artifacts on any failure
 */
export function createDocumentProcessor(deps: PipelineProcessorDeps) {
  const env = deps.env ?? process.env;
  const production = env.NODE_ENV === 'production';
  if (deps.enabled && production) {
    if (deps.storage.backend !== 'r2')
      throw new Error('Production document processing requires canonical private R2 storage.');
    if (deps.scanner.mode !== 'real' || deps.converter.mode !== 'real')
      throw new Error('Mock scanner and converter modes are forbidden for production processing.');
    if (!deps.verifyScannerReadiness)
      throw new Error('Production document processing requires scanner readiness and freshness verification.');
  }
  let activeJobs = 0;
  const maxConcurrent = deps.maxConcurrentJobs ?? 4;

  return {
    async processQuarantinedDocument(input: ProcessDocumentInput): Promise<ProcessDocumentResult> {
      if (!deps.enabled) return { securityStatus: 'error', failureCode: 'processing_disabled' };
      if (activeJobs >= maxConcurrent) {
        return { securityStatus: 'error', failureCode: 'worker_busy' };
      }
      activeJobs++;
      let writtenNormalizedKey: string | null = null;
      let writtenPreviewKey: string | null = null;

      try {
        if (deps.verifyScannerReadiness) {
          let ready = false;
          try {
            ready = await deps.verifyScannerReadiness();
          } catch {
            ready = false;
          }
          if (!ready) return { securityStatus: 'error', failureCode: 'scanner_not_ready_or_stale' };
        }
        // 1. Read and verify quarantined source integrity
        let sourceBytes: Buffer;
        try {
          const { stream } = await deps.storage.openStream(input.quarantineKey);
          const chunks: Buffer[] = [];
          let total = 0;
          for await (const chunk of stream) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total > input.expectedSourceBytes) {
              return { securityStatus: 'failed', failureCode: 'source_size_mismatch' };
            }
            chunks.push(buf);
          }
          sourceBytes = Buffer.concat(chunks, total);
        } catch {
          return { securityStatus: 'error', failureCode: 'quarantine_unavailable' };
        }

        if (sourceBytes.length !== input.expectedSourceBytes) {
          return { securityStatus: 'failed', failureCode: 'source_size_mismatch' };
        }
        const sourceSha256 = sha256Hex(sourceBytes);
        if (sourceSha256.toLowerCase() !== input.expectedSourceSha256.toLowerCase()) {
          return { securityStatus: 'failed', failureCode: 'source_sha256_mismatch' };
        }

        // 2. Detect format from bytes & validate structure
        let validation;
        try {
          validation = validateDocumentBytes(input.originalName, sourceBytes, {
            declaredContentType: input.declaredContentType,
          });
        } catch (error) {
          return {
            securityStatus: 'failed',
            failureCode: error instanceof UnsafeDocumentError ? error.reason : 'invalid_document',
          };
        }

        // 3. Malware scan of source bytes
        const sourceScan = await deps.scanner.scan(sourceBytes);
        if (production && sourceScan.mode !== 'real')
          return { securityStatus: 'error', failureCode: 'untrusted_source_scan' };
        if (!sourceScan.clean) {
          return {
            securityStatus: sourceScan.reason === 'infected' ? 'failed' : 'error',
            failureCode:
              sourceScan.reason === 'infected' ? 'malware_detected' : `scanner_${sourceScan.reason}`,
          };
        }

        // 4. Isolated conversion to print-ready PDF + preview PNG
        const conversion = await deps.converter.convertToSafePdfAndPreview({
          fileName: input.originalName,
          detectedFormat: validation.detectedFormat,
          sourceBytes,
        });
        if (production && (!conversion.ok || conversion.mode !== 'real'))
          return { securityStatus: 'error', failureCode: 'untrusted_converter_result' };
        if (!conversion.ok) {
          return {
            securityStatus: conversion.reason === 'macro_blocked' ? 'failed' : 'error',
            failureCode: conversion.reason,
          };
        }

        // 5. Validate normalized PDF and preview PNG structure
        try {
          validateDocumentBytes('normalized.pdf', conversion.normalizedPdf, {
            declaredContentType: 'application/pdf',
            maxBytes: MAX_NORMALIZED_BYTES,
          });
          validateDocumentBytes('preview.png', conversion.previewPng, {
            declaredContentType: 'image/png',
            maxBytes: MAX_PREVIEW_BYTES,
          });
        } catch (error) {
          return {
            securityStatus: 'error',
            failureCode:
              error instanceof UnsafeDocumentError
                ? `invalid_normalized_${error.reason}`
                : 'invalid_normalized_output',
          };
        }

        // 6. Re-scan normalized PDF output
        const normalizedScan = await deps.scanner.scan(conversion.normalizedPdf);
        if (production && normalizedScan.mode !== 'real')
          return { securityStatus: 'error', failureCode: 'untrusted_normalized_scan' };
        if (!normalizedScan.clean) {
          return {
            securityStatus: normalizedScan.reason === 'infected' ? 'failed' : 'error',
            failureCode:
              normalizedScan.reason === 'infected'
                ? 'normalized_malware_detected'
                : `normalized_scanner_${normalizedScan.reason}`,
          };
        }

        // 7. Determine trustworthy pageCount from normalized PDF
        // Never fall back to a count supplied by the converter/worker response.
        const pageCount = countPdfPagesFromStructure(conversion.normalizedPdf);
        if (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > MAX_PDF_PAGES) {
          return { securityStatus: 'error', failureCode: 'invalid_page_count' };
        }

        // 8. Store normalized PDF and preview PNG in private tiers
        const normalizedKey = createCanonicalArtifactKey(input.orderId);
        const previewKey = createCanonicalArtifactKey(input.orderId);

        let normalizedStored;
        let previewStored;
        try {
          normalizedStored = await deps.storage.putStream(
            normalizedKey,
            Readable.from(conversion.normalizedPdf),
            {
              contentType: 'application/pdf',
              maxBytes: MAX_NORMALIZED_BYTES,
              expectedBytes: conversion.normalizedPdf.length,
            },
          );
          writtenNormalizedKey = normalizedStored.key;

          previewStored = await deps.storage.putStream(
            previewKey,
            Readable.from(conversion.previewPng),
            {
              contentType: 'image/png',
              maxBytes: MAX_PREVIEW_BYTES,
              expectedBytes: conversion.previewPng.length,
            },
          );
          writtenPreviewKey = previewStored.key;
        } catch {
          if (writtenNormalizedKey) {
            await deps.storage.deleteObject(writtenNormalizedKey).catch(() => undefined);
          }
          if (writtenPreviewKey) {
            await deps.storage.deleteObject(writtenPreviewKey).catch(() => undefined);
          }
          return { securityStatus: 'error', failureCode: 'derived_storage_failed' };
        }

        // 9. Verify stored artifact integrity before marking passed
        let normVerify: Awaited<ReturnType<PrivateDocumentStorage['verifyIntegrity']>>;
        let prevVerify: Awaited<ReturnType<PrivateDocumentStorage['verifyIntegrity']>>;
        try {
          [normVerify, prevVerify] = await Promise.all([
            deps.storage.verifyIntegrity(normalizedStored.key, {
              sha256: normalizedStored.sha256,
              bytes: normalizedStored.bytes,
            }),
            deps.storage.verifyIntegrity(previewStored.key, {
              sha256: previewStored.sha256,
              bytes: previewStored.bytes,
            }),
          ]);
        } catch {
          await deps.storage.deleteObject(normalizedStored.key).catch(() => undefined);
          await deps.storage.deleteObject(previewStored.key).catch(() => undefined);
          return { securityStatus: 'error', failureCode: 'artifact_integrity_failed' };
        }
        if (!normVerify.ok || !prevVerify.ok) {
          await deps.storage.deleteObject(normalizedStored.key).catch(() => undefined);
          await deps.storage.deleteObject(previewStored.key).catch(() => undefined);
          return { securityStatus: 'error', failureCode: 'artifact_integrity_failed' };
        }

        const checkedAt = new Date().toISOString();
        const evidence: SecurityEvidence = {
          sourceSha256,
          sourceBytes: sourceBytes.length,
          detectedFormat: validation.detectedFormat,
          detectedContentType: validation.detectedContentType,
          structuralValidationPassed: true,
          malwareScan: {
            status: 'clean',
            scanner: sourceScan.scanner,
            mode: sourceScan.mode,
            checkedAt: sourceScan.checkedAt.toISOString(),
            definitionsUpdatedAt: sourceScan.definitionsUpdatedAt?.toISOString(),
          },
          normalizedScan: {
            status: 'clean',
            scanner: normalizedScan.scanner,
            mode: normalizedScan.mode,
            checkedAt: normalizedScan.checkedAt.toISOString(),
            definitionsUpdatedAt: normalizedScan.definitionsUpdatedAt?.toISOString(),
          },
          converter: { name: conversion.converter, mode: conversion.mode },
          normalizedKey: normalizedStored.key,
          normalizedContentType: 'application/pdf',
          normalizedSha256: normalizedStored.sha256,
          normalizedBytes: normalizedStored.bytes,
          previewKey: previewStored.key,
          previewContentType: 'image/png',
          previewSha256: previewStored.sha256,
          previewBytes: previewStored.bytes,
          pageCount,
          pageCountMethod: 'structural_regex',
          securityCheckedAt: checkedAt,
        };

        return { securityStatus: 'passed', evidence };
      } finally {
        activeJobs--;
      }
    },
  };
}
