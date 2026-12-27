import { expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password.js';
import { createLoginLimiter } from './rate-limit.js';
it('salted password verification and dummy hash', async () => {
  const p = 'a-long-demo-password';
  const hash = await hashPassword(p);
  expect(hash).not.toBe(await hashPassword(p));
  expect(await verifyPassword(p, hash)).toBe(true);
  expect(await verifyPassword('incorrect', hash)).toBe(false);
  expect(await verifyPassword(p, undefined)).toBe(false);
});
it('limits repeated account attempts and expires', () => {
  let now = 0;
  const check = createLoginLimiter(() => now);
  for (let i = 0; i < 8; i++) check('ip' + i, 'account');
  expect(() => check('new-ip', 'account')).toThrow('Too many attempts');
  now = 16 * 60 * 1000;
  expect(() => check('new-ip', 'account')).not.toThrow();
});
