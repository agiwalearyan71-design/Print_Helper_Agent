import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
import {
  MfaError,
  RECOVERY_CODE_COUNT,
  TOTP_ALLOWED_DRIFT_STEPS,
  TOTP_DIGITS,
  TOTP_PERIOD_SECONDS,
  TOTP_SECRET_BYTES,
  type MfaKeyRing,
} from './types.js';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // No O/0/I/1 ambiguity
const VERSION_PATTERN = /^v[1-9]\d{0,5}$/;

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return output;
}

export function base32Decode(encoded: string): Buffer {
  const cleaned = encoded.replace(/[\s=-]+/g, '').toUpperCase();
  if (!cleaned) throw new Error('Invalid Base32 secret.');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx < 0) throw new Error('Invalid Base32 character.');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/**
 * Loads versioned AES-256-GCM encryption keys from environment.
 * Format:
 *   MFA_ACTIVE_KEY_VERSION=v1
 *   MFA_ENCRYPTION_KEYS={"v1":"<64 hex chars>","v2":"<64 hex chars>"}
 * Fails closed on missing, invalid, or weak keys.
 */
export function loadMfaKeyRing(env: NodeJS.ProcessEnv = process.env): MfaKeyRing {
  const activeVersion = (env.MFA_ACTIVE_KEY_VERSION ?? '').trim();
  const rawKeys = (env.MFA_ENCRYPTION_KEYS ?? '').trim();
  if (!VERSION_PATTERN.test(activeVersion) || !rawKeys) {
    throw new MfaError(
      503,
      'MFA_ENCRYPTION_UNCONFIGURED',
      'MFA encryption keyring is not properly configured.',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawKeys);
  } catch {
    throw new MfaError(
      503,
      'MFA_ENCRYPTION_UNCONFIGURED',
      'MFA encryption keyring JSON is invalid.',
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new MfaError(503, 'MFA_ENCRYPTION_UNCONFIGURED', 'MFA encryption keyring must be an object.');
  }
  const keys = new Map<string, Buffer>();
  for (const [ver, hex] of Object.entries(parsed as Record<string, unknown>)) {
    if (!VERSION_PATTERN.test(ver) || typeof hex !== 'string' || !/^[a-f0-9]{64}$/i.test(hex)) {
      throw new MfaError(
        503,
        'MFA_ENCRYPTION_UNCONFIGURED',
        'Each MFA encryption key must be a 32-byte hex string under a version id like v1.',
      );
    }
    keys.set(ver, Buffer.from(hex, 'hex'));
  }
  if (!keys.has(activeVersion)) {
    throw new MfaError(
      503,
      'MFA_ENCRYPTION_UNCONFIGURED',
      'Active MFA encryption key version is missing from keyring.',
    );
  }
  return { activeVersion, keys };
}

/**
 * Encrypts a TOTP secret using AES-256-GCM with AAD bound to userId.
 * Envelope format: `<version>:<iv_b64url>:<tag_b64url>:<ciphertext_b64url>`
 */
export function encryptTotpSecret(
  plaintextSecret: string,
  userId: string,
  keyRing: MfaKeyRing,
): string {
  const key = keyRing.keys.get(keyRing.activeVersion);
  if (!key) throw new MfaError(503, 'MFA_ENCRYPTION_UNCONFIGURED', 'Active encryption key missing.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`super-admin-mfa:${userId}:${keyRing.activeVersion}`, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintextSecret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    keyRing.activeVersion,
    iv.toString('base64url'),
    tag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join(':');
}

export function decryptTotpSecret(
  envelope: string,
  userId: string,
  keyRing: MfaKeyRing,
): { secret: string; keyVersion: string } {
  const parts = envelope.split(':');
  if (parts.length !== 4) {
    throw new MfaError(500, 'MFA_SECRET_CORRUPT', 'Stored MFA secret format is invalid.');
  }
  const [version, ivB64, tagB64, dataB64] = parts as [string, string, string, string];
  const key = keyRing.keys.get(version);
  if (!key) {
    throw new MfaError(503, 'MFA_KEY_VERSION_MISSING', 'Required MFA decryption key version is missing.');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
    decipher.setAAD(Buffer.from(`super-admin-mfa:${userId}:${version}`, 'utf8'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64url')),
      decipher.final(),
    ]);
    return { secret: decrypted.toString('utf8'), keyVersion: version };
  } catch {
    throw new MfaError(500, 'MFA_SECRET_DECRYPT_FAILED', 'Could not decrypt stored MFA secret.');
  }
}

export function rotateEncryptedSecret(
  envelope: string,
  userId: string,
  keyRing: MfaKeyRing,
): { rotated: boolean; envelope: string; fromVersion: string; toVersion: string } {
  const { secret, keyVersion } = decryptTotpSecret(envelope, userId, keyRing);
  if (keyVersion === keyRing.activeVersion) {
    return { rotated: false, envelope, fromVersion: keyVersion, toVersion: keyRing.activeVersion };
  }
  return {
    rotated: true,
    envelope: encryptTotpSecret(secret, userId, keyRing),
    fromVersion: keyVersion,
    toVersion: keyRing.activeVersion,
  };
}

export function generateTotpSecret(byteLength = TOTP_SECRET_BYTES): string {
  return base32Encode(randomBytes(byteLength));
}

export function buildOtpAuthUri(input: {
  secret: string;
  accountName: string;
  issuer?: string;
}): string {
  const issuer = input.issuer ?? 'Print-Helper Admin';
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(input.accountName)}`;
  const params = new URLSearchParams({
    secret: input.secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** RFC 4226 HOTP (HMAC-SHA1 dynamic truncation). */
export function computeHotp(secretBase32: string, counter: number, digits = TOTP_DIGITS): string {
  const key = base32Decode(secretBase32);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);
  const digest = createHmac('sha1', key).update(counterBuf).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

export function timeStepForDate(now: Date, periodSeconds = TOTP_PERIOD_SECONDS): number {
  return Math.floor(now.getTime() / 1000 / periodSeconds);
}

/** RFC 6238 TOTP. */
export function computeTotp(
  secretBase32: string,
  now: Date = new Date(),
  periodSeconds = TOTP_PERIOD_SECONDS,
): string {
  return computeHotp(secretBase32, timeStepForDate(now, periodSeconds), TOTP_DIGITS);
}

function constantTimeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/**
 * Verifies a 6-digit TOTP code against a narrow clock-drift window (±allowedDriftSteps).
 * Returns the matched timeStep so callers can atomically prevent replay.
 */
export function verifyTotpCode(input: {
  secretBase32: string;
  code: string;
  now?: Date;
  allowedDriftSteps?: number;
  periodSeconds?: number;
}): { valid: true; timeStep: number } | { valid: false } {
  if (!/^\d{6}$/.test(input.code)) return { valid: false };
  const now = input.now ?? new Date();
  const drift = input.allowedDriftSteps ?? TOTP_ALLOWED_DRIFT_STEPS;
  const period = input.periodSeconds ?? TOTP_PERIOD_SECONDS;
  const currentStep = timeStepForDate(now, period);

  let matchedStep: number | null = null;
  for (let offset = -drift; offset <= drift; offset++) {
    const step = currentStep + offset;
    if (step < 0) continue;
    const expected = computeHotp(input.secretBase32, step, TOTP_DIGITS);
    if (constantTimeEqualString(input.code, expected)) {
      matchedStep = step;
    }
  }
  return matchedStep !== null ? { valid: true, timeStep: matchedStep } : { valid: false };
}

export function generateChallengeToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashChallengeToken(token: string): string {
  return createHash('sha256').update(`super-admin-mfa-challenge\0${token}`).digest('hex');
}

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = [];
  const seen = new Set<string>();
  while (codes.length < count) {
    const group = () =>
      Array.from({ length: 4 }, () => RECOVERY_ALPHABET[randomInt(0, RECOVERY_ALPHABET.length)]!).join('');
    const code = `${group()}-${group()}-${group()}`;
    if (!seen.has(code)) {
      seen.add(code);
      codes.push(code);
    }
  }
  return codes;
}

export function normalizeRecoveryCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function hashRecoveryCode(userId: string, code: string, pepper: string): string {
  const normalized = normalizeRecoveryCode(code);
  return createHmac('sha256', pepper)
    .update(`super-admin-recovery\0${userId}\0${normalized}`)
    .digest('hex');
}
