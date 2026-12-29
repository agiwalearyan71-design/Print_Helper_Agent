import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, expect, it } from 'vitest';
import {
  cleanupQuarantine,
  MAX_QUARANTINE_BYTES,
  receiveToQuarantine,
  sniffDocumentFormat,
  type IncomingDocument,
} from './quarantine.js';

const roots: string[] = [];
async function root() {
  const value = await mkdtemp(join(tmpdir(), 'print-helper-quarantine-'));
  roots.push(value);
  return value;
}
const incoming = (name: string, bytes: number): IncomingDocument => ({
  transferId: 'a'.repeat(36),
  orderId: '00000000-0000-4000-8000-000000000001',
  originalName: name,
  contentType: 'client supplied and untrusted',
  bytes,
});
afterEach(async () => {
  await Promise.all(roots.splice(0).map((value) => rm(value, { recursive: true, force: true })));
});
it('streams complete content to private quarantine and persists a verified hash as pending', async () => {
  const bytes = Buffer.from('%PDF-1.7 test document');
  const chunks = [...bytes].map((value) => Buffer.from([value]));
  const result = await receiveToQuarantine(incoming('receipt.pdf', bytes.length), Readable.from(chunks), await root());
  expect(result.detectedFormat).toBe('pdf');
  expect(result.receivedBytes).toBe(bytes.length);
  expect(result.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  expect(result.securityStatus).toBe('pending');
  expect(result.securityCheckedAt).toBeNull();
  expect(await readFile(result.path)).toEqual(bytes);
  const manifest = JSON.parse(await readFile(join(result.path, '..', 'metadata.json'), 'utf8'));
  expect(manifest).toMatchObject({
    detectedFormat: 'pdf',
    receivedBytes: bytes.length,
    sha256: result.sha256,
    status: 'quarantined_security_pending',
    securityStatus: 'pending',
    securityCheckedAt: null,
  });
});

it('detects actual image signatures and rejects extension spoofing', async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x01, 0x02]);
  expect(sniffDocumentFormat(jpeg)).toBe('jpeg');
  await expect(
    receiveToQuarantine(incoming('renamed.pdf', jpeg.length), Readable.from([jpeg]), await root()),
  ).rejects.toThrow(/signature/);
});

it('accepts only the ZIP container signature for Office extensions and keeps it pending', async () => {
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
  const result = await receiveToQuarantine(incoming('spreadsheet.xlsx', zip.length), Readable.from([zip]), await root());
  expect(result.detectedFormat).toBe('zip-container');
  expect(result.securityStatus).toBe('pending');
});

it('rejects unknown signatures and deletes incomplete quarantine directories', async () => {
  const directory = await root();
  await expect(
    receiveToQuarantine(incoming('payload.png', 9), Readable.from([Buffer.from('not image')]), directory),
  ).rejects.toThrow(/signature/);
  await expect(readdir(directory)).resolves.toEqual([]);

  await expect(
    receiveToQuarantine(incoming('short.pdf', 20), Readable.from([Buffer.from('%PDF-short')]), directory),
  ).rejects.toThrow(/ended early/);
  await expect(readdir(directory)).resolves.toEqual([]);
});

it('rejects path-like names, excessive declared sizes and excessive streamed bytes', async () => {
  const directory = await root();
  await expect(
    receiveToQuarantine(incoming('../receipt.pdf', 8), Readable.from([Buffer.from('%PDF-123')]), directory),
  ).rejects.toThrow(/name/);
  await expect(
    receiveToQuarantine(incoming('receipt.pdf', MAX_QUARANTINE_BYTES + 1), Readable.from([]), directory),
  ).rejects.toThrow(/over-size/);
  await expect(
    receiveToQuarantine(incoming('receipt.pdf', 5), Readable.from([Buffer.from('%PDF-123')]), directory),
  ).rejects.toThrow(/exceeds/);
});

it('removes only expired quarantine folders and validates retention settings', async () => {
  const directory = await root();
  const expired = await receiveToQuarantine(
    { ...incoming('old.pdf', 8), transferId: 'b'.repeat(36) },
    Readable.from([Buffer.from('%PDF-123')]),
    directory,
  );
  await utimes(join(expired.path, '..'), new Date(0), new Date(0));
  await cleanupQuarantine(directory, 1000, Date.now());
  await expect(readdir(directory)).resolves.toEqual([]);
  await expect(cleanupQuarantine(directory, 0)).rejects.toThrow(/positive/);
});
