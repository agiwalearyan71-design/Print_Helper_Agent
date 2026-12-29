import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { Algorithm, Version, hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { z } from 'zod';
import { HttpError } from '../../middleware/errors.js';

export const usernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(80)
  .regex(/^[a-zA-Z0-9_. -]+$/)
  .transform((s) => s.toLowerCase());
export const passwordSchema = z.string().min(12).max(128);

const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19 * 1024,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
  version: Version.V0x13,
} as const;
const LEGACY_SCRYPT = /^scrypt:([a-f0-9]{32}):([a-f0-9]{128})$/;
const ARGON2ID = /^\$argon2id\$v=19\$m=(\d{1,6}),t=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{22,86})\$([A-Za-z0-9+/]{43,86})$/;
const SCRYPT_OPTIONS = { N: 2 ** 14, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };
const MAX_HASH_OPERATIONS = 4;
const MAX_QUEUED_HASH_OPERATIONS = 32;
// Four 19 MiB Argon2id operations cap active hashing memory near 76 MiB.
let activeHashOperations = 0;
const hashOperationQueue: Array<() => void> = [];

async function withHashPermit<T>(operation: () => Promise<T>): Promise<T> {
  if (activeHashOperations >= MAX_HASH_OPERATIONS) {
    if (hashOperationQueue.length >= MAX_QUEUED_HASH_OPERATIONS)
      throw new HttpError(503, 'PASSWORD_AUTH_BUSY', 'Authentication is temporarily busy. Try again shortly.');
    await new Promise<void>((resolve) => hashOperationQueue.push(resolve));
  } else {
    activeHashOperations++;
  }
  try {
    return await operation();
  } finally {
    const next = hashOperationQueue.shift();
    if (next) next();
    else activeHashOperations--;
  }
}

function deriveLegacyScrypt(password: string, salt: string): Promise<Buffer> {
  return withHashPermit(
    () =>
      new Promise((resolve, reject) => {
        scrypt(password, salt, 64, SCRYPT_OPTIONS, (error, key) => {
          if (error) reject(error);
          else resolve(key);
        });
      }),
  );
}

function parseArgon2Hash(hash: string) {
  if (hash.length > 200) return undefined;
  const match = ARGON2ID.exec(hash);
  if (!match) return undefined;
  const memoryCost = Number(match[1]);
  const timeCost = Number(match[2]);
  const parallelism = Number(match[3]);
  // Accept only bounded Argon2id settings so a corrupted database value cannot
  // request unbounded CPU or memory during login.
  if (memoryCost < 8 * 1024 || memoryCost > 64 * 1024) return undefined;
  if (timeCost < 1 || timeCost > 5 || parallelism < 1 || parallelism > 4) return undefined;
  if (match[4]!.length % 4 === 1 || match[5]!.length % 4 === 1) return undefined;
  return { memoryCost, timeCost, parallelism };
}

const dummyArgonHash = withHashPermit(() => argon2Hash(randomBytes(32), ARGON2_OPTIONS));

export async function hashPassword(password: string): Promise<string> {
  const validPassword = passwordSchema.parse(password);
  return withHashPermit(() => argon2Hash(validPassword, ARGON2_OPTIONS));
}

export async function verifyPassword(password: string, hash: string | undefined): Promise<boolean> {
  if (typeof password !== 'string' || password.length > 128) {
    await withHashPermit(async () => argon2Verify(await dummyArgonHash, randomBytes(32)));
    return false;
  }

  const legacy = typeof hash === 'string' ? LEGACY_SCRYPT.exec(hash) : null;
  if (legacy) {
    try {
      const actual = await deriveLegacyScrypt(password, legacy[1]!);
      const expected = Buffer.from(legacy[2]!, 'hex');
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      return false;
    }
  }

  const argon = typeof hash === 'string' ? parseArgon2Hash(hash) : undefined;
  if (!argon) {
    try {
      await withHashPermit(async () => argon2Verify(await dummyArgonHash, password));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      // Invalid stored hashes use the same bounded dummy work and fail closed.
    }
    return false;
  }

  try {
    return await withHashPermit(() => argon2Verify(hash!, password));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    return false;
  }
}

export function passwordHashNeedsUpgrade(hash: string | undefined): boolean {
  if (typeof hash !== 'string') return false;
  if (LEGACY_SCRYPT.test(hash)) return true;
  const argon = parseArgon2Hash(hash);
  if (!argon) return false;
  return (
    argon.memoryCost !== ARGON2_OPTIONS.memoryCost ||
    argon.timeCost !== ARGON2_OPTIONS.timeCost ||
    argon.parallelism !== ARGON2_OPTIONS.parallelism ||
    hash.split('$')[5]!.length !== 43
  );
}

export async function verifyPasswordAndUpgrade(
  password: string,
  hash: string | undefined,
): Promise<{ valid: boolean; upgradedHash?: string }> {
  const valid = await verifyPassword(password, hash);
  if (!valid || !passwordHashNeedsUpgrade(hash)) return { valid };
  return { valid: true, upgradedHash: await hashPassword(password) };
}
