import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
const derive = promisify(scrypt);
export const usernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(80)
  .regex(/^[a-zA-Z0-9_. -]+$/)
  .transform((s) => s.toLowerCase());
export const passwordSchema = z.string().min(12).max(128);
const dummy = 'scrypt:' + '0'.repeat(32) + ':' + '0'.repeat(128);
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  const key = (await derive(passwordSchema.parse(password), salt, 64)) as Buffer;
  return 'scrypt:' + salt + ':' + key.toString('hex');
}
export async function verifyPassword(password: string, hash: string | undefined) {
  const valid = typeof hash === 'string' && /^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(hash);
  const [, salt, value] = (valid ? hash! : dummy).split(':') as [string, string, string];
  const key = (await derive(password, salt, 64)) as Buffer;
  return timingSafeEqual(key, Buffer.from(value, 'hex')) && valid;
}
