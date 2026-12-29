import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const MAX_QUARANTINE_BYTES = 25 * 1024 * 1024;
export const QUARANTINE_RETENTION_MS = 24 * 60 * 60 * 1000;
const extensions = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.docx', '.xlsx', '.pptx']);

export type IncomingDocument = {
  transferId: string;
  orderId: string;
  originalName: string;
  contentType: string;
  bytes: number;
};
export type DetectedDocumentFormat = 'pdf' | 'jpeg' | 'png' | 'zip-container';
export type QuarantinedDocument = IncomingDocument & {
  path: string;
  sha256: string;
  receivedBytes: number;
  detectedFormat: DetectedDocumentFormat;
  securityStatus: 'pending';
  securityCheckedAt: null;
};

export function quarantineRoot(env = process.env) {
  const local = env.LOCALAPPDATA;
  if (process.platform === 'win32' && !local)
    throw new Error('LOCALAPPDATA is required for private quarantine.');
  return resolve(env.RN_AGENT_QUARANTINE_DIR || join(local || process.cwd(), 'RN Print Helper', 'quarantine'));
}

export function sniffDocumentFormat(prefix: Uint8Array): DetectedDocumentFormat | undefined {
  if (prefix.length >= 5 && Buffer.from(prefix.subarray(0, 5)).toString('ascii') === '%PDF-') return 'pdf';
  if (prefix.length >= 3 && prefix[0] === 0xff && prefix[1] === 0xd8 && prefix[2] === 0xff)
    return 'jpeg';
  if (
    prefix.length >= 8 &&
    Buffer.from(prefix.subarray(0, 8)).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return 'png';
  if (prefix.length >= 4 && prefix[0] === 0x50 && prefix[1] === 0x4b && prefix[2] === 0x03 && prefix[3] === 0x04)
    return 'zip-container';
  return undefined;
}

function extensionMatches(extension: string, format: DetectedDocumentFormat) {
  if (extension === '.pdf') return format === 'pdf';
  if (extension === '.jpg' || extension === '.jpeg') return format === 'jpeg';
  if (extension === '.png') return format === 'png';
  return ['.docx', '.xlsx', '.pptx'].includes(extension) && format === 'zip-container';
}

export async function receiveToQuarantine(
  meta: IncomingDocument,
  body: Readable,
  root = quarantineRoot(),
): Promise<QuarantinedDocument> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(meta.orderId) ||
    !/^[a-f0-9]{36}$/.test(meta.transferId)
  )
    throw new Error('Invalid transfer identity.');
  if (typeof meta.contentType !== 'string' || meta.contentType.length > 120 || /[\u0000-\u001f\u007f]/.test(meta.contentType))
    throw new Error('Invalid declared content type.');
  if (
    !meta.originalName ||
    meta.originalName.length > 180 ||
    /[\u0000-\u001f\u007f/\\]/.test(meta.originalName)
  )
    throw new Error('Invalid document name.');
  const extension = extname(meta.originalName).toLowerCase();
  if (
    !extensions.has(extension) ||
    !Number.isSafeInteger(meta.bytes) ||
    meta.bytes < 1 ||
    meta.bytes > MAX_QUARANTINE_BYTES
  )
    throw new Error('Unsupported or over-size document.');

  await mkdir(root, { recursive: true, mode: 0o700 });
  const safeRoot = await realpath(root);
  const folder = join(safeRoot, meta.transferId);
  await mkdir(folder, { mode: 0o700 });
  const destination = join(folder, 'original' + extension);
  const hash = createHash('sha256');
  let receivedBytes = 0;
  let prefix = Buffer.alloc(0);
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      receivedBytes += chunk.length;
      if (receivedBytes > MAX_QUARANTINE_BYTES || receivedBytes > meta.bytes)
        return callback(new Error('Document exceeds its declared size.'));
      hash.update(chunk);
      if (prefix.length < 8) prefix = Buffer.concat([prefix, chunk.subarray(0, 8 - prefix.length)]);
      callback(null, chunk);
    },
  });
  try {
    await pipeline(body, meter, createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
    if (receivedBytes !== meta.bytes) throw new Error('Document transfer ended early.');
    const detectedFormat = sniffDocumentFormat(prefix);
    if (!detectedFormat || !extensionMatches(extension, detectedFormat))
      throw new Error('Document signature does not match an allowed file format.');
    const sha256 = hash.digest('hex');
    const quarantined: QuarantinedDocument = {
      ...meta,
      path: destination,
      sha256,
      receivedBytes,
      detectedFormat,
      securityStatus: 'pending',
      securityCheckedAt: null,
    };
    await writeFile(
      join(folder, 'metadata.json'),
      JSON.stringify({
        version: 1,
        transferId: meta.transferId,
        orderId: meta.orderId,
        originalName: meta.originalName,
        declaredContentType: meta.contentType,
        detectedFormat,
        expectedBytes: meta.bytes,
        receivedBytes,
        sha256,
        status: 'quarantined_security_pending',
        securityStatus: 'pending',
        securityCheckedAt: null,
        createdAt: new Date().toISOString(),
      }) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
    return quarantined;
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

export async function cleanupQuarantine(
  root = quarantineRoot(),
  retentionMs = QUARANTINE_RETENTION_MS,
  now = Date.now(),
) {
  if (!Number.isSafeInteger(retentionMs) || retentionMs < 1)
    throw new RangeError('Quarantine retention must be a positive safe integer.');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const safeRoot = await realpath(root);
  const cutoff = now - retentionMs;
  for (const entry of await readdir(safeRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !/^[a-f0-9]{36}$/.test(entry.name)) continue;
    const folder = join(safeRoot, entry.name);
    const resolved = await realpath(folder);
    if (!resolved.startsWith(safeRoot + sep)) continue;
    const details = await stat(resolved);
    if (details.mtimeMs < cutoff) await rm(resolved, { recursive: true, force: true });
  }
}
