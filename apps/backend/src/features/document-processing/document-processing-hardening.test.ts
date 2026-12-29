import { mkdtemp, readdir, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertScannerAllowedInEnvironment,
  checkClamAvFreshness,
  checkClamAvReadiness,
  createClamAvScanner,
  createDocumentWorkerServer,
  createMockScanner,
  validateDocumentBytes,
} from './index.js';

function makeMinimalPdf(pages = 1, extra = ''): Buffer {
  const pageObjs = Array.from(
    { length: pages },
    (_, i) => `${i + 2} 0 obj << /Type /Page >> endobj\n`,
  ).join('');
  return Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n${pageObjs}${extra}%%EOF\n`, 'latin1');
}

function makeValidPng(width = 8, height = 8): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdr = Buffer.concat([ihdrLen, Buffer.from('IHDR'), ihdrData, Buffer.alloc(4)]);
  const iend = Buffer.concat([Buffer.alloc(4), Buffer.from('IEND'), Buffer.alloc(4)]);
  return Buffer.concat([sig, ihdr, iend]);
}

function makeZip(entries: { name: string; content: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const data = deflateRawSync(e.content);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(e.content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(e.content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += 30 + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

const serversToClose: Array<{ close: (cb: () => void) => void }> = [];
const tempDirs: string[] = [];

async function listen(server: {
  listen: (port: number, host: string, cb: () => void) => void;
  address: () => unknown;
  close: (cb: () => void) => void;
}) {
  serversToClose.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as net.AddressInfo;
  return addr.port;
}

afterEach(async () => {
  await Promise.all(
    serversToClose.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  );
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const TOKEN = 'worker-internal-test-token-123456';

describe('Document processing worker server', () => {
  it('rejects missing or invalid Bearer tokens and exposes healthz', async () => {
    const scratchRoot = await mkdtemp(path.join(tmpdir(), 'ph-worker-'));
    tempDirs.push(scratchRoot);
    const server = createDocumentWorkerServer({
      authToken: TOKEN,
      scratchRoot,
      executor: async () => ({
        ok: true,
        normalizedPdf: makeMinimalPdf(1),
        previewPng: makeValidPng(),
        pageCount: 1,
      }),
    });
    const port = await listen(server);

    const health = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(health.status).toBe(200);

    const unauth = await fetch(`http://127.0.0.1:${port}/v1/process`, {
      method: 'POST',
      body: new Uint8Array(makeMinimalPdf(1)),
    });
    expect(unauth.status).toBe(401);

    const wrong = await fetch(`http://127.0.0.1:${port}/v1/process`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token-value-1234' },
      body: new Uint8Array(makeMinimalPdf(1)),
    });
    expect(wrong.status).toBe(401);
  });

  it('enforces request size limits, timeouts, and cleans up temp directories', async () => {
    const scratchRoot = await mkdtemp(path.join(tmpdir(), 'ph-worker-'));
    tempDirs.push(scratchRoot);
    const server = createDocumentWorkerServer({
      authToken: TOKEN,
      scratchRoot,
      maxRequestBytes: 512,
      jobTimeoutMs: 120,
      executor: async ({ signal }) => {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 1_000);
          signal.addEventListener('abort', () => {
            clearTimeout(t);
            resolve(undefined);
          });
        });
        return { ok: false, code: 'conversion_timeout', message: 'Timed out.' };
      },
    });
    const port = await listen(server);

    const oversized = await fetch(`http://127.0.0.1:${port}/v1/process`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'X-Document-Name': 'big.pdf',
      },
      body: new Uint8Array(Buffer.alloc(1024, 'A')),
    });
    expect(oversized.status).toBe(413);

    const timedOut = await fetch(`http://127.0.0.1:${port}/v1/process`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'X-Document-Name': 'slow.pdf',
      },
      body: new Uint8Array(makeMinimalPdf(1)),
    });
    expect(timedOut.status).toBe(504);

    // Per-job working directory must be cleaned up on failure/timeout
    const leftovers = await readdir(scratchRoot);
    expect(leftovers).toHaveLength(0);
  });

  it('validates output and returns integrity headers on success, rejecting corrupt output', async () => {
    const scratchRoot = await mkdtemp(path.join(tmpdir(), 'ph-worker-'));
    tempDirs.push(scratchRoot);
    let returnCorrupt = false;
    const server = createDocumentWorkerServer({
      authToken: TOKEN,
      scratchRoot,
      executor: async () =>
        returnCorrupt
          ? {
              ok: true,
              normalizedPdf: Buffer.from('not-a-pdf'),
              previewPng: makeValidPng(),
              pageCount: 1,
            }
          : {
              ok: true,
              normalizedPdf: makeMinimalPdf(3),
              previewPng: makeValidPng(16, 16),
              pageCount: 3,
            },
    });
    const port = await listen(server);

    const okRes = await fetch(`http://127.0.0.1:${port}/v1/process`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'X-Document-Name': 'sample.pdf',
      },
      body: new Uint8Array(makeMinimalPdf(3)),
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('x-page-count')).toBe('3');
    expect(okRes.headers.get('x-normalized-sha256')).toMatch(/^[a-f0-9]{64}$/);
    expect(okRes.headers.get('x-preview-sha256')).toMatch(/^[a-f0-9]{64}$/);
    expect(await readdir(scratchRoot)).toHaveLength(0);

    returnCorrupt = true;
    const badRes = await fetch(`http://127.0.0.1:${port}/v1/process`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'X-Document-Name': 'sample.pdf',
      },
      body: new Uint8Array(makeMinimalPdf(1)),
    });
    expect(badRes.status).toBe(500);
    expect(await readdir(scratchRoot)).toHaveLength(0);
  });
});

describe('ClamAV readiness, freshness, malformed reply & production guard', () => {
  it('blocks mock scanner in production', () => {
    const mock = createMockScanner(() => ({ clean: true }));
    expect(() => assertScannerAllowedInEnvironment(mock, { NODE_ENV: 'production' })).toThrow(
      /forbidden in production/,
    );
    expect(() => assertScannerAllowedInEnvironment(mock, { NODE_ENV: 'test' })).not.toThrow();
  });

  it('verifies readiness PONG and rejects stale definitions and malformed replies', async () => {
    let mode: 'pong' | 'bad_pong' | 'fresh' | 'stale' | 'malformed_scan' = 'pong';
    const mockClamd = net.createServer((socket) => {
      socket.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        if (text.startsWith('zPING')) {
          socket.write(mode === 'pong' ? 'PONG\0' : 'NOPE\0');
        } else if (text.startsWith('zVERSION')) {
          const date = mode === 'malformed_scan'
            ? new Date().toUTCString()
            : mode === 'fresh'
              ? 'Sun Dec 28 10:00:00 2026'
              : 'Sun Dec 20 10:00:00 2026';
          socket.write(`ClamAV 1.3.1/27400/${date}\0`);
        } else if (text.startsWith('zINSTREAM')) {
          socket.write('unexpected garbage line\n');
        }
      });
    });
    const port = await listen(mockClamd);
    const now = new Date('2026-12-28T12:00:00Z');

    expect(await checkClamAvReadiness({ host: '127.0.0.1', port })).toEqual({ ready: true });
    mode = 'bad_pong';
    expect(await checkClamAvReadiness({ host: '127.0.0.1', port })).toEqual({
      ready: false,
      reason: 'error',
    });

    mode = 'fresh';
    const fresh = await checkClamAvFreshness({ host: '127.0.0.1', port }, { maxAgeHours: 48, now });
    expect(fresh.fresh).toBe(true);

    mode = 'stale';
    const stale = await checkClamAvFreshness({ host: '127.0.0.1', port }, { maxAgeHours: 48, now });
    expect(stale).toMatchObject({ fresh: false, reason: 'stale_definitions' });

    mode = 'malformed_scan';
    const scanner = createClamAvScanner({ host: '127.0.0.1', port, maxScanBytes: 100 });
    const scanRes = await scanner.scan(Buffer.from('hello'));
    expect(scanRes).toMatchObject({ clean: false, reason: 'error' });

    const oversized = await scanner.scan(Buffer.alloc(200, 'x'));
    expect(oversized).toMatchObject({ clean: false, reason: 'size_limit' });
  });

  it('fails closed on an unavailable scanner and a scanner timeout', async () => {
    const unavailableServer = net.createServer();
    const unavailablePort = await listen(unavailableServer);
    serversToClose.splice(serversToClose.indexOf(unavailableServer), 1);
    await new Promise<void>((resolve, reject) => unavailableServer.close((error) => error ? reject(error) : resolve()));
    expect(await createClamAvScanner({ host: '127.0.0.1', port: unavailablePort }).scan(Buffer.from('synthetic'))).toMatchObject({ clean: false, reason: 'unavailable' });

    const silentServer = net.createServer();
    const acceptedSockets: net.Socket[] = [];
    silentServer.on('connection', (socket) => acceptedSockets.push(socket));
    const silentPort = await listen(silentServer);
    const timedOut = await createClamAvScanner({ host: '127.0.0.1', port: silentPort, defaultTimeoutMs: 25 }).scan(Buffer.from('synthetic'));
    expect(timedOut).toMatchObject({ clean: false, reason: 'timeout' });
    for (const socket of acceptedSockets) socket.destroy();
  });
});

describe('Adversarial document validation regressions', () => {
  it('rejects PDF hex-escaped active names, object streams, and trailing polyglots', () => {
    expect(() => validateDocumentBytes('hex.pdf', makeMinimalPdf(1, '/#4a#53 (alert(1))\n'))).toThrow(
      /active_pdf_content/,
    );
    expect(() => validateDocumentBytes('objstm.pdf', makeMinimalPdf(1, '/Type /ObjStm\n'))).toThrow(
      /unsupported_pdf_object_stream/,
    );
    const polyglot = Buffer.concat([makeMinimalPdf(1), Buffer.from('PK\x03\x04trailing-zip-payload')]);
    expect(() => validateDocumentBytes('poly.pdf', polyglot)).toThrow(/trailing data/i);
  });

  it('rejects PNG trailing polyglot bytes and truncated chunks', () => {
    const trailing = Buffer.concat([makeValidPng(), Buffer.from('extra')]);
    expect(() => validateDocumentBytes('poly.png', trailing)).toThrow(/malformed_image/);
  });

  it('rejects OOXML URL-encoded traversal and drive-letter paths', () => {
    const urlTrav = makeZip([
      { name: '%2e%2e/evil.xml', content: Buffer.from('<x/>') },
    ]);
    expect(() => validateDocumentBytes('trav.docx', urlTrav)).toThrow(/unsafe_office_path/);

    const driveTrav = makeZip([
      { name: 'C:/Windows/evil.xml', content: Buffer.from('<x/>') },
    ]);
    expect(() => validateDocumentBytes('drive.docx', driveTrav)).toThrow(/unsafe_office_path/);
  });
});
