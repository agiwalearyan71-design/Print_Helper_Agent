import { createConnection } from 'node:net';

export const MAX_CLAMAV_SCAN_BYTES = 30 * 1024 * 1024;
export const DEFAULT_CLAMAV_MAX_DEF_AGE_HOURS = 48;

export type ScanOutcome =
  | {
      clean: true;
      scanner: string;
      mode: 'real' | 'mock';
      durationMs: number;
      checkedAt: Date;
      definitionsUpdatedAt?: Date;
    }
  | {
      clean: false;
      reason: 'infected' | 'unavailable' | 'timeout' | 'error' | 'size_limit' | 'stale_definitions';
      scanner: string;
      mode: 'real' | 'mock';
      signature?: string;
      durationMs: number;
      checkedAt: Date;
    };

export interface MalwareScanner {
  readonly name: string;
  readonly mode: 'real' | 'mock';
  scan(bytes: Buffer, options?: { timeoutMs?: number }): Promise<ScanOutcome>;
}

const MAX_CLAMAV_REPLY_BYTES = 4096;
const CLAMAV_CHUNK_SIZE = 64 * 1024;

export type ClamAvConfig = {
  host: string;
  port: number;
  defaultTimeoutMs?: number;
  maxScanBytes?: number;
};

/**
 * Hard guard ensuring mock scanners can never be accidentally wired in production.
 */
export function assertScannerAllowedInEnvironment(
  scanner: MalwareScanner,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.NODE_ENV === 'production' && scanner.mode === 'mock') {
    throw new Error('Mock malware scanner is strictly forbidden in production.');
  }
}

function sendClamAvCommand(
  config: Pick<ClamAvConfig, 'host' | 'port' | 'defaultTimeoutMs'>,
  command: string,
  timeoutMs?: number,
): Promise<{ ok: true; reply: string } | { ok: false; reason: 'unavailable' | 'timeout' | 'error' }> {
  const effectiveTimeout = timeoutMs ?? config.defaultTimeoutMs ?? 5_000;
  return new Promise((resolve) => {
    const socket = createConnection({ host: config.host, port: config.port });
    const chunks: Buffer[] = [];
    let replyLength = 0;
    let done = false;

    const finish = (
      result: { ok: true; reply: string } | { ok: false; reason: 'unavailable' | 'timeout' | 'error' },
    ) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(effectiveTimeout, () => finish({ ok: false, reason: 'timeout' }));
    socket.on('error', () => finish({ ok: false, reason: 'unavailable' }));
    socket.on('close', () => {
      if (!done) finish({ ok: false, reason: 'unavailable' });
    });
    socket.on('data', (chunk: Buffer) => {
      replyLength += chunk.length;
      if (replyLength > MAX_CLAMAV_REPLY_BYTES) {
        finish({ ok: false, reason: 'error' });
        return;
      }
      chunks.push(chunk);
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.includes('\0') || text.includes('\n')) {
        finish({ ok: true, reply: text.replace(/[\0\r\n]+$/, '').trim() });
      }
    });
    socket.on('connect', () => {
      socket.write(command);
    });
  });
}

/**
 * Checks whether clamd responds with exact PONG to zPING.
 */
export async function checkClamAvReadiness(
  config: Pick<ClamAvConfig, 'host' | 'port' | 'defaultTimeoutMs'>,
): Promise<{ ready: true } | { ready: false; reason: 'unavailable' | 'timeout' | 'error' }> {
  const res = await sendClamAvCommand(config, 'zPING\0');
  if (!res.ok) return { ready: false, reason: res.reason };
  return res.reply === 'PONG' ? { ready: true } : { ready: false, reason: 'error' };
}

/**
 * Parses ClamAV `zVERSION\0` response (e.g. `ClamAV 1.3.1/27400/Sun Dec 28 08:00:00 2026`)
 * and verifies definitions are not stale. Fails closed on malformed or old definitions.
 */
export async function checkClamAvFreshness(
  config: Pick<ClamAvConfig, 'host' | 'port' | 'defaultTimeoutMs'>,
  options: { maxAgeHours?: number; now?: Date } = {},
): Promise<
  | { fresh: true; version: string; definitionsDate: Date; ageHours: number }
  | { fresh: false; reason: 'unavailable' | 'timeout' | 'error' | 'stale_definitions'; version?: string }
> {
  const maxAgeHours = options.maxAgeHours ?? DEFAULT_CLAMAV_MAX_DEF_AGE_HOURS;
  const now = options.now ?? new Date();
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0 || !Number.isFinite(now.getTime()))
    return { fresh: false, reason: 'error' };
  const res = await sendClamAvCommand(config, 'zVERSION\0');
  if (!res.ok) return { fresh: false, reason: res.reason };

  const parts = res.reply.split('/');
  if (parts.length < 3) return { fresh: false, reason: 'error', version: res.reply };
  const dateStr = parts.slice(2).join('/').trim();
  const parsedMs = Date.parse(dateStr);
  if (!Number.isFinite(parsedMs)) return { fresh: false, reason: 'error', version: res.reply };

  const definitionsDate = new Date(parsedMs);
  const ageHours = (now.getTime() - definitionsDate.getTime()) / (60 * 60 * 1000);
  if (ageHours < 0 || ageHours > maxAgeHours) {
    return { fresh: false, reason: 'stale_definitions', version: res.reply };
  }
  return { fresh: true, version: res.reply, definitionsDate, ageHours: Math.max(0, ageHours) };
}

/** Readiness gate suitable for PipelineProcessorDeps.verifyScannerReadiness. */
export async function verifyClamAvReadyForProcessing(
  config: Pick<ClamAvConfig, 'host' | 'port' | 'defaultTimeoutMs'>,
  options: { maxAgeHours?: number; now?: Date } = {},
): Promise<boolean> {
  const [ready, fresh] = await Promise.all([
    checkClamAvReadiness(config),
    checkClamAvFreshness(config, options),
  ]);
  return ready.ready && fresh.fresh;
}

/**
 * ClamAV TCP INSTREAM scanner.
 * Fail-closed: any timeout, socket error, oversized input/reply, malformed response, or ERROR blocks release.
 */
export function createClamAvScanner(config: ClamAvConfig): MalwareScanner {
  const name = 'clamav-instream';
  const defaultTimeoutMs = config.defaultTimeoutMs ?? 10_000;
  const maxScanBytes = config.maxScanBytes ?? MAX_CLAMAV_SCAN_BYTES;

  return {
    name,
    mode: 'real',
    async scan(bytes: Buffer, options?: { timeoutMs?: number }): Promise<ScanOutcome> {
      const started = Date.now();
      const timeoutMs = options?.timeoutMs ?? defaultTimeoutMs;

      if (bytes.length > maxScanBytes) {
        return {
          clean: false,
          reason: 'size_limit',
          scanner: name,
          mode: 'real',
          durationMs: 0,
          checkedAt: new Date(),
        };
      }

      const freshness = await checkClamAvFreshness(config);
      if (!freshness.fresh) return {
        clean: false,
        reason: freshness.reason,
        scanner: name,
        mode: 'real',
        durationMs: Math.max(0, Date.now() - started),
        checkedAt: new Date(),
      };

      return new Promise((resolve) => {
        const socket = createConnection({ host: config.host, port: config.port });
        const chunks: Buffer[] = [];
        let replyLength = 0;
        let done = false;

        const finish = (
          outcome:
            | { clean: true; definitionsUpdatedAt: Date }
            | {
                clean: false;
                reason: 'infected' | 'unavailable' | 'timeout' | 'error';
                signature?: string;
              },
        ) => {
          if (done) return;
          done = true;
          socket.destroy();
          resolve({
            ...outcome,
            scanner: name,
            mode: 'real',
            durationMs: Math.max(0, Date.now() - started),
            checkedAt: new Date(),
          });
        };

        socket.setTimeout(timeoutMs, () => finish({ clean: false, reason: 'timeout' }));
        socket.on('error', () => finish({ clean: false, reason: 'unavailable' }));
        socket.on('close', () => {
          if (!done) finish({ clean: false, reason: 'unavailable' });
        });
        socket.on('data', (chunk: Buffer) => {
          replyLength += chunk.length;
          if (replyLength > MAX_CLAMAV_REPLY_BYTES) {
            finish({ clean: false, reason: 'error' });
            return;
          }
          chunks.push(chunk);
          const raw = Buffer.concat(chunks).toString('utf8');
          const response = raw.replace(/[\0\r\n]+$/, '').trim();
          if (response === 'stream: OK') {
            finish({ clean: true, definitionsUpdatedAt: freshness.definitionsDate });
          } else if (/^stream:\s+[^\s:]+\s+FOUND$/.test(response)) {
            const match = response.match(/^stream:\s+([^\s:]+)\s+FOUND$/);
            finish({
              clean: false,
              reason: 'infected',
              signature: match?.[1]?.slice(0, 64),
            });
          } else if (response.endsWith(' ERROR')) {
            finish({ clean: false, reason: 'error' });
          } else if (raw.includes('\0') || raw.includes('\n')) {
            // Complete terminated line that is neither OK, FOUND, nor ERROR fails closed
            finish({ clean: false, reason: 'error' });
          }
        });
        socket.on('connect', () => {
          socket.write('zINSTREAM\0');
          for (let offset = 0; offset < bytes.length; offset += CLAMAV_CHUNK_SIZE) {
            const chunk = bytes.subarray(
              offset,
              Math.min(bytes.length, offset + CLAMAV_CHUNK_SIZE),
            );
            const size = Buffer.alloc(4);
            size.writeUInt32BE(chunk.length);
            socket.write(size);
            socket.write(chunk);
          }
          socket.write(Buffer.alloc(4));
        });
      });
    },
  };
}

/**
 * Explicit test double. ALWAYS tagged mode: 'mock' so it can never be mistaken for real scanning.
 */
export function createMockScanner(
  handler: (
    bytes: Buffer,
    options?: { timeoutMs?: number },
  ) =>
    | Promise<
        | { clean: true }
        | {
            clean: false;
            reason: 'infected' | 'unavailable' | 'timeout' | 'error' | 'stale_definitions';
            signature?: string;
          }
      >
    | { clean: true }
    | {
        clean: false;
        reason: 'infected' | 'unavailable' | 'timeout' | 'error' | 'stale_definitions';
        signature?: string;
      },
  name = 'mock-scanner',
): MalwareScanner {
  return {
    name,
    mode: 'mock',
    async scan(bytes: Buffer, options?: { timeoutMs?: number }): Promise<ScanOutcome> {
      const started = Date.now();
      try {
        const result = await handler(bytes, options);
        return {
          ...result,
          scanner: name,
          mode: 'mock',
          durationMs: Math.max(0, Date.now() - started),
          checkedAt: new Date(),
        };
      } catch {
        return {
          clean: false,
          reason: 'error',
          scanner: name,
          mode: 'mock',
          durationMs: Math.max(0, Date.now() - started),
          checkedAt: new Date(),
        };
      }
    },
  };
}
