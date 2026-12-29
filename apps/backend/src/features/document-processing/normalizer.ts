import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  MAX_NORMALIZED_BYTES,
  MAX_PREVIEW_BYTES,
  type DocumentFormat,
} from './types.js';

export type IsolationLimits = {
  timeoutMs: number;
  maxMemoryBytes: number;
  maxCpuSeconds: number;
  allowMacros: false;
  allowNetwork: false;
  restrictedFilesystem: true;
};

export const DEFAULT_ISOLATION_LIMITS: Readonly<IsolationLimits> = Object.freeze({
  timeoutMs: 35_000,
  maxMemoryBytes: 512 * 1024 * 1024,
  maxCpuSeconds: 30,
  allowMacros: false,
  allowNetwork: false,
  restrictedFilesystem: true,
});

export type ConversionResult =
  | {
      ok: true;
      normalizedPdf: Buffer;
      previewPng: Buffer;
      pageCount: number;
      converter: string;
      mode: 'real' | 'mock';
    }
  | {
      ok: false;
      reason:
        | 'converter_unavailable'
        | 'conversion_failed'
        | 'conversion_timeout'
        | 'invalid_output'
        | 'macro_blocked';
      converter: string;
      mode: 'real' | 'mock';
    };

export interface DocumentConverter {
  readonly name: string;
  readonly mode: 'real' | 'mock';
  readonly limits: IsolationLimits;
  convertToSafePdfAndPreview(input: {
    fileName: string;
    detectedFormat: DocumentFormat;
    sourceBytes: Buffer;
  }): Promise<ConversionResult>;
}

/**
 * Generates strict LibreOffice headless flags for an isolated conversion worker.
 * Must still be run inside a network-disabled container/sandbox with memory & CPU limits.
 */
export function buildIsolatedLibreOfficeArgs(input: {
  inputPath: string;
  outputDir: string;
  userProfileDir: string;
}): string[] {
  return [
    '--headless',
    '--invisible',
    '--nocrashreport',
    '--nodefault',
    '--nofirststartwizard',
    '--nolockcheck',
    '--nologo',
    '--norestore',
    `-env:UserInstallation=file://${input.userProfileDir}`,
    '--convert-to',
    'pdf:writer_pdf_Export',
    '--outdir',
    input.outputDir,
    input.inputPath,
  ];
}

/**
 * HTTP client for an external isolated document-conversion worker.
 * Sends source bytes over Bearer-authenticated POST with redirect disabled and bounded output.
 */
export function createHttpIsolatedConverter(config: {
  workerUrl: string;
  workerToken: string;
  limits?: Partial<IsolationLimits>;
}): DocumentConverter {
  const limits: IsolationLimits = {
    ...DEFAULT_ISOLATION_LIMITS,
    ...config.limits,
    allowMacros: false,
    allowNetwork: false,
    restrictedFilesystem: true,
  };
  const endpoint = `${config.workerUrl.replace(/\/$/, '')}/v1/process`;

  return {
    name: 'http-isolated-converter',
    mode: 'real',
    limits,
    async convertToSafePdfAndPreview(input): Promise<ConversionResult> {
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.workerToken}`,
            'Content-Type': 'application/octet-stream',
            'X-Document-Name': encodeURIComponent(path.basename(input.fileName)),
            'X-Document-Format': input.detectedFormat,
            'X-Disable-Macros': 'true',
          },
          body: new Uint8Array(input.sourceBytes),
          signal: AbortSignal.timeout(limits.timeoutMs),
          redirect: 'error',
        });
      } catch (error) {
        const isTimeout = error instanceof Error && error.name === 'TimeoutError';
        return {
          ok: false,
          reason: isTimeout ? 'conversion_timeout' : 'converter_unavailable',
          converter: this.name,
          mode: 'real',
        };
      }

      if (!response.ok) {
        return {
          ok: false,
          reason: 'conversion_failed',
          converter: this.name,
          mode: 'real',
        };
      }

      const previewLength = Number(response.headers.get('x-preview-length'));
      const headerPageCount = Number(response.headers.get('x-page-count'));
      const expectedNormalizedSha256 = response.headers.get('x-normalized-sha256');
      const expectedPreviewSha256 = response.headers.get('x-preview-sha256');
      if (
        !Number.isSafeInteger(previewLength) ||
        previewLength < 45 ||
        previewLength > MAX_PREVIEW_BYTES ||
        !/^[a-f0-9]{64}$/i.test(expectedNormalizedSha256 ?? '') ||
        !/^[a-f0-9]{64}$/i.test(expectedPreviewSha256 ?? '') ||
        !response.body
      ) {
        return { ok: false, reason: 'invalid_output', converter: this.name, mode: 'real' };
      }

      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let total = 0;
      const maxCombined = 8 + MAX_PREVIEW_BYTES + MAX_NORMALIZED_BYTES;

      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          total += part.value.length;
          if (total > maxCombined) {
            await reader.cancel();
            return { ok: false, reason: 'invalid_output', converter: this.name, mode: 'real' };
          }
          chunks.push(Buffer.from(part.value));
        }
      } catch {
        return { ok: false, reason: 'invalid_output', converter: this.name, mode: 'real' };
      }

      const payload = Buffer.concat(chunks, total);
      if (payload.length <= 8 + previewLength || payload.readBigUInt64BE(0) !== BigInt(previewLength)) {
        return { ok: false, reason: 'invalid_output', converter: this.name, mode: 'real' };
      }

      const previewPng = payload.subarray(8, 8 + previewLength);
      const normalizedPdf = payload.subarray(8 + previewLength);
      const normalizedSha256 = createHash('sha256').update(normalizedPdf).digest('hex');
      const previewSha256 = createHash('sha256').update(previewPng).digest('hex');
      if (
        normalizedPdf.length > MAX_NORMALIZED_BYTES ||
        normalizedSha256 !== expectedNormalizedSha256!.toLowerCase() ||
        previewSha256 !== expectedPreviewSha256!.toLowerCase()
      ) {
        return { ok: false, reason: 'invalid_output', converter: this.name, mode: 'real' };
      }

      return {
        ok: true,
        normalizedPdf,
        previewPng,
        pageCount: Number.isSafeInteger(headerPageCount) && headerPageCount > 0 ? headerPageCount : 0,
        converter: this.name,
        mode: 'real',
      };
    },
  };
}

/**
 * Explicit test double. ALWAYS tagged mode: 'mock' so it is never confused with real LibreOffice conversion.
 */
export function createMockConverter(
  handler: (input: {
    fileName: string;
    detectedFormat: DocumentFormat;
    sourceBytes: Buffer;
  }) =>
    | Promise<
        | { ok: true; normalizedPdf: Buffer; previewPng: Buffer; pageCount: number }
        | { ok: false; reason: 'converter_unavailable' | 'conversion_failed' | 'conversion_timeout' | 'invalid_output' | 'macro_blocked' }
      >
    | { ok: true; normalizedPdf: Buffer; previewPng: Buffer; pageCount: number }
    | { ok: false; reason: 'converter_unavailable' | 'conversion_failed' | 'conversion_timeout' | 'invalid_output' | 'macro_blocked' },
  name = 'mock-converter',
): DocumentConverter {
  return {
    name,
    mode: 'mock',
    limits: DEFAULT_ISOLATION_LIMITS,
    async convertToSafePdfAndPreview(input): Promise<ConversionResult> {
      try {
        const result = await handler(input);
        return { ...result, converter: name, mode: 'mock' };
      } catch {
        return { ok: false, reason: 'conversion_failed', converter: name, mode: 'mock' };
      }
    },
  };
}
