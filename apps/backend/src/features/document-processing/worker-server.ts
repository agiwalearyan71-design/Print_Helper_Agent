import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  MAX_NORMALIZED_BYTES,
  MAX_PREVIEW_BYTES,
  MAX_UPLOAD_BYTES,
  type DocumentFormat,
} from './types.js';
import {
  UnsafeDocumentError,
  countPdfPagesFromStructure,
  validateDocumentBytes,
} from './validator.js';

export type WorkerExecutionResult =
  | {
      ok: true;
      normalizedPdf: Buffer;
      previewPng: Buffer;
      pageCount: number;
    }
  | {
      ok: false;
      code:
        | 'conversion_failed'
        | 'conversion_timeout'
        | 'invalid_output'
        | 'macro_blocked'
        | 'unsupported_format'
        | 'worker_unavailable';
      message: string;
    };

export type WorkerExecutor = (input: {
  workDir: string;
  inputPath: string;
  outputDir: string;
  fileName: string;
  detectedFormat: DocumentFormat;
  sourceBytes: Buffer;
  signal: AbortSignal;
}) => Promise<WorkerExecutionResult>;

export type DocumentWorkerServerOptions = {
  authToken: string;
  executor: WorkerExecutor;
  maxRequestBytes?: number;
  maxConcurrentJobs?: number;
  jobTimeoutMs?: number;
  scratchRoot?: string;
};

const sha256Hex = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

function safeBearerMatch(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const presented = authHeader.slice('Bearer '.length);
  if (!presented || !expectedToken) return false;
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>) {
  if (res.headersSent) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBoundedBody(
  req: IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const declared = req.headers['content-length'];
  if (declared !== undefined) {
    const parsed = Number(declared);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maxBytes) {
      throw new WorkerHttpError(413, 'REQUEST_SIZE_LIMIT', 'Request body exceeds allowed size.');
    }
  }
  const chunks: Buffer[] = [];
  let total = 0;

  return new Promise<Buffer>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(new WorkerHttpError(408, 'REQUEST_ABORTED', 'Request was aborted.'));
    };
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
    };
    const onData = (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        cleanup();
        req.destroy();
        reject(new WorkerHttpError(413, 'REQUEST_SIZE_LIMIT', 'Request body exceeds allowed size.'));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      cleanup();
      if (total < 1) {
        reject(new WorkerHttpError(400, 'EMPTY_REQUEST', 'Request body cannot be empty.'));
        return;
      }
      resolve(Buffer.concat(chunks, total));
    };
    const onError = () => {
      cleanup();
      reject(new WorkerHttpError(408, 'REQUEST_INTERRUPTED', 'Request stream was interrupted.'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

class WorkerHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Isolated internal HTTP document-processing worker compatible with `createHttpIsolatedConverter`.
 *
 * Security notes:
 * - Always requires Bearer token authentication (constant-time compare).
 * - Uses per-job private temp directories (0o700) with server-generated filenames and unconditional cleanup.
 * - Enforces bounded request size, bounded concurrency, and per-job AbortSignal deadline.
 * - Command-line flags alone do NOT provide OS/network isolation — deploy inside a hardened container
 *   with network disabled, read-only rootfs, non-root user, and CPU/memory cgroups.
 */
export function createDocumentWorkerServer(options: DocumentWorkerServerOptions) {
  if (!options.authToken || Buffer.byteLength(options.authToken, 'utf8') < 32) {
    throw new Error('Document worker requires a strong internal auth token (at least 32 bytes).');
  }
  const maxRequestBytes = options.maxRequestBytes ?? MAX_UPLOAD_BYTES;
  const maxConcurrentJobs = options.maxConcurrentJobs ?? 2;
  const jobTimeoutMs = options.jobTimeoutMs ?? 30_000;
  const scratchRoot = options.scratchRoot ?? tmpdir();

  let activeJobs = 0;

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'GET' && reqUrl.pathname === '/healthz') {
      sendJson(res, 200, { status: 'ok', activeJobs, maxConcurrentJobs });
      return;
    }

    if (req.method !== 'POST' || reqUrl.pathname !== '/v1/process') {
      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'Endpoint not found.' } });
      return;
    }

    if (!safeBearerMatch(req.headers.authorization, options.authToken)) {
      sendJson(res, 401, { error: { code: 'UNAUTHORIZED', message: 'Unauthorized.' } });
      return;
    }

    if (activeJobs >= maxConcurrentJobs) {
      sendJson(res, 429, { error: { code: 'WORKER_BUSY', message: 'Worker capacity reached.' } });
      return;
    }

    activeJobs++;
    const abortCtrl = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) abortCtrl.abort(new Error('client_disconnected'));
    };
    res.on('close', onClientClose);
    const timer = setTimeout(() => abortCtrl.abort(new Error('job_timeout')), jobTimeoutMs);
    let workDir: string | null = null;

    try {
      const sourceBytes = await readBoundedBody(req, maxRequestBytes, abortCtrl.signal);
      const rawHeaderName = String(req.headers['x-document-name'] ?? 'document.bin');
      let decodedName: string;
      try {
        decodedName = path.basename(decodeURIComponent(rawHeaderName));
      } catch {
        throw new WorkerHttpError(400, 'INVALID_DOCUMENT_NAME', 'Invalid document name header.');
      }

      let validation;
      try {
        validation = validateDocumentBytes(decodedName, sourceBytes, { maxBytes: maxRequestBytes });
      } catch (err) {
        throw new WorkerHttpError(
          422,
          err instanceof UnsafeDocumentError ? err.reason : 'INVALID_DOCUMENT',
          'Document failed structural validation.',
        );
      }

      workDir = await mkdtemp(path.join(scratchRoot, 'ph-job-'));
      const inputFileName = `${randomUUID()}.${validation.detectedFormat}`;
      const inputPath = path.join(workDir, inputFileName);
      const outputDir = path.join(workDir, 'out');
      await writeFile(inputPath, sourceBytes, { flag: 'wx', mode: 0o600 });

      const result = await Promise.race([
        options.executor({
          workDir,
          inputPath,
          outputDir,
          fileName: inputFileName,
          detectedFormat: validation.detectedFormat,
          sourceBytes,
          signal: abortCtrl.signal,
        }),
        new Promise<WorkerExecutionResult>((resolve) => {
          const onAbort = () =>
            resolve({
              ok: false,
              code: 'conversion_timeout',
              message: 'Conversion deadline exceeded or cancelled.',
            });
          if (abortCtrl.signal.aborted) {
            onAbort();
            return;
          }
          abortCtrl.signal.addEventListener('abort', onAbort, { once: true });
        }),
      ]);

      const cleanupWorkDir = async () => {
        if (workDir) {
          const dir = workDir;
          workDir = null;
          await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        }
      };

      if (!result.ok) {
        await cleanupWorkDir();
        const status = result.code === 'conversion_timeout' ? 504 : result.code === 'macro_blocked' ? 422 : 500;
        sendJson(res, status, { error: { code: result.code, message: result.message } });
        return;
      }

      // Validate generated outputs before returning them to the caller
      if (
        result.normalizedPdf.length > MAX_NORMALIZED_BYTES ||
        result.previewPng.length > MAX_PREVIEW_BYTES
      ) {
        await cleanupWorkDir();
        sendJson(res, 500, {
          error: { code: 'invalid_output', message: 'Normalized output exceeded size limits.' },
        });
        return;
      }

      try {
        validateDocumentBytes('normalized.pdf', result.normalizedPdf, {
          declaredContentType: 'application/pdf',
          maxBytes: MAX_NORMALIZED_BYTES,
        });
        validateDocumentBytes('preview.png', result.previewPng, {
          declaredContentType: 'image/png',
          maxBytes: MAX_PREVIEW_BYTES,
        });
      } catch {
        await cleanupWorkDir();
        sendJson(res, 500, {
          error: { code: 'invalid_output', message: 'Generated output failed safety validation.' },
        });
        return;
      }

      const pageCount = countPdfPagesFromStructure(result.normalizedPdf);
      if (!Number.isSafeInteger(pageCount) || pageCount < 1) {
        await cleanupWorkDir();
        sendJson(res, 500, {
          error: { code: 'invalid_output', message: 'Could not determine safe page count.' },
        });
        return;
      }

      const lenHeader = Buffer.alloc(8);
      lenHeader.writeBigUInt64BE(BigInt(result.previewPng.length), 0);
      const body = Buffer.concat([lenHeader, result.previewPng, result.normalizedPdf]);

      await cleanupWorkDir();
      if (!res.writableEnded && !abortCtrl.signal.aborted) {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Preview-Length': String(result.previewPng.length),
          'X-Page-Count': String(pageCount),
          'X-Normalized-SHA256': sha256Hex(result.normalizedPdf),
          'X-Preview-SHA256': sha256Hex(result.previewPng),
          'Content-Length': String(body.length),
        });
        res.end(body);
      }
    } catch (err) {
      if (err instanceof WorkerHttpError) {
        sendJson(res, err.status, { error: { code: err.code, message: err.message } });
      } else {
        sendJson(res, 500, {
          error: { code: 'INTERNAL_ERROR', message: 'Document processing failed.' },
        });
      }
    } finally {
      clearTimeout(timer);
      res.removeListener('close', onClientClose);
      if (workDir) {
        await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
      }
      activeJobs--;
    }
  });

  return server;
}
