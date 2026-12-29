import { randomBytes, scrypt } from 'node:crypto';
import { expect, it } from 'vitest';
import { hashPassword, verifyPassword, verifyPasswordAndUpgrade } from './password.js';
import { readConfig } from '../../config/env.js';
import {
  sessionCookieOptions,
  sessionInactive,
  sessionPolicyForRole,
  SHOPKEEPER_INACTIVITY_TIMEOUT_MS,
  SHOPKEEPER_SESSION_TTL_MS,
  SUPER_ADMIN_INACTIVITY_TIMEOUT_MS,
  SUPER_ADMIN_SESSION_TTL_MS,
} from './session.js';
import { enforceSuperAdminMfaBoundary } from './router.js';

function legacyHash(password: string, salt = randomBytes(16).toString('hex')): Promise<string> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, (error, key) => {
      if (error) reject(error);
      else resolve(`scrypt:${salt}:${key.toString('hex')}`);
    });
  });
}

it('creates salted Argon2id password hashes and verifies correct and incorrect passwords', async () => {
  const p = 'a-long-demo-password';
  const hash = await hashPassword(p);
  expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  expect(hash).not.toBe(await hashPassword(p));
  expect(await verifyPassword(p, hash)).toBe(true);
  expect(await verifyPassword('incorrect', hash)).toBe(false);
  expect(await verifyPassword(p, undefined)).toBe(false);
});

it('verifies legacy scrypt hashes and upgrades them only after a correct password', async () => {
  const password = 'a-long-demo-password';
  const legacy = await legacyHash(password);

  expect(await verifyPassword(password, legacy)).toBe(true);
  const upgraded = await verifyPasswordAndUpgrade(password, legacy);
  expect(upgraded.valid).toBe(true);
  expect(upgraded.upgradedHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  expect(await verifyPassword(password, upgraded.upgradedHash)).toBe(true);

  const failed = await verifyPasswordAndUpgrade('wrong-password', legacy);
  expect(failed).toEqual({ valid: false });
});

it('does not rehash current hashes and safely rejects malformed hashes', async () => {
  const password = 'a-long-demo-password';
  const current = await hashPassword(password);
  expect(await verifyPasswordAndUpgrade(password, current)).toEqual({ valid: true });

  for (const malformed of [
    undefined,
    '',
    'scrypt:bad:hash',
    'scrypt:00000000000000000000000000000000:00',
    '$argon2id$v=19$m=999999,t=99,p=9$bad$bad',
    '$argon2i$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  ]) {
    await expect(verifyPassword(password, malformed)).resolves.toBe(false);
    expect(await verifyPasswordAndUpgrade(password, malformed)).toEqual({ valid: false });
  }
});

it('uses secure production session cookie attributes', () => {
  expect(sessionCookieOptions(readConfig({ NODE_ENV: 'production', APP_ORIGIN: 'https://app.example', CONTROL_PROXY_TOKEN: 't'.repeat(32) }))).toEqual({
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
  });
});

it('keeps shopkeeper and Super Admin session policies separate', () => {
  expect(sessionPolicyForRole('cafe_owner')).toEqual({
    absoluteLifetimeMs: SHOPKEEPER_SESSION_TTL_MS,
    inactivityTimeoutMs: SHOPKEEPER_INACTIVITY_TIMEOUT_MS,
  });
  expect(sessionPolicyForRole('super_admin')).toEqual({
    absoluteLifetimeMs: SUPER_ADMIN_SESSION_TTL_MS,
    inactivityTimeoutMs: SUPER_ADMIN_INACTIVITY_TIMEOUT_MS,
  });
  expect(SHOPKEEPER_SESSION_TTL_MS).toBe(24 * 60 * 60 * 1000);
  expect(SHOPKEEPER_INACTIVITY_TIMEOUT_MS).toBe(12 * 60 * 60 * 1000);
  expect(SUPER_ADMIN_SESSION_TTL_MS).toBe(8 * 60 * 60 * 1000);
  expect(SUPER_ADMIN_INACTIVITY_TIMEOUT_MS).toBe(30 * 60 * 1000);
  const now = new Date('2026-12-29T10:00:00.000Z');
  expect(sessionInactive(new Date(now.getTime() - 12 * 60 * 60 * 1000), 'cafe_owner', now)).toBe(false);
  expect(sessionInactive(new Date(now.getTime() - 12 * 60 * 60 * 1000 - 1), 'cafe_owner', now)).toBe(true);
  expect(sessionInactive(new Date(now.getTime() - 30 * 60 * 1000), 'super_admin', now)).toBe(false);
  expect(sessionInactive(new Date(now.getTime() - 30 * 60 * 1000 - 1), 'super_admin', now)).toBe(true);
});

it('defaults session cookies to Secure and permits an explicit localhost-only development exception', () => {
  expect(sessionCookieOptions(readConfig({ NODE_ENV: 'development', APP_ORIGIN: 'https://staging.example.test' })).secure).toBe(true);
  expect(sessionCookieOptions(readConfig({ NODE_ENV: 'development', APP_ORIGIN: 'http://localhost:5173', SESSION_COOKIE_SECURE: 'false' })).secure).toBe(false);
  expect(() => readConfig({ NODE_ENV: 'production', APP_ORIGIN: 'https://staging.example.test', SESSION_COOKIE_SECURE: 'false', CONTROL_PROXY_TOKEN: 't'.repeat(32) })).toThrow(/local development/);
  expect(() => readConfig({ NODE_ENV: 'development', APP_ORIGIN: 'http://192.168.1.10:5173', SESSION_COOKIE_SECURE: 'false' })).toThrow(/local development/);
});

it('requires a separate strong OTP secret when shopkeeper email OTP is enabled', () => {
  expect(() => readConfig({ NODE_ENV: 'test', RESEND_API_KEY: 'provider-key', SHOPKEEPER_EMAIL_DELIVERY_ENABLED: 'true' })).toThrow(/OTP_SECRET/);
  expect(() => readConfig({ NODE_ENV: 'test', RESEND_API_KEY: 'provider-key', OTP_SECRET: 'short', SHOPKEEPER_EMAIL_DELIVERY_ENABLED: 'true' })).toThrow();
  expect(readConfig({ NODE_ENV: 'test', RESEND_API_KEY: 'provider-key', OTP_SECRET: 'test-otp-secret-' + 'a'.repeat(40), SHOPKEEPER_EMAIL_DELIVERY_ENABLED: 'true' }).OTP_SECRET).toHaveLength(56);
});

it('blocks password-only Super Admin sign-in in production until MFA is configured', () => {
  const production = readConfig({ NODE_ENV: 'production', APP_ORIGIN: 'https://app.example', CONTROL_PROXY_TOKEN: 't'.repeat(32) });
  let caught: unknown;
  try {
    enforceSuperAdminMfaBoundary(production, 'super_admin');
  } catch (error) {
    caught = error;
  }
  expect(caught).toMatchObject({ status: 503, code: 'SUPER_ADMIN_MFA_REQUIRED' });
  expect(() => enforceSuperAdminMfaBoundary(production, 'cafe_owner')).not.toThrow();
  expect(() => enforceSuperAdminMfaBoundary(readConfig({ NODE_ENV: 'test' }), 'super_admin')).toThrow(/multi-factor authentication/);
  expect(() => enforceSuperAdminMfaBoundary(readConfig({ NODE_ENV: 'test', SUPER_ADMIN_MFA_ENABLED: 'true', MFA_ACTIVE_KEY_VERSION: 'v1', MFA_ENCRYPTION_KEYS: JSON.stringify({ v1: '11'.repeat(32) }), MFA_RECOVERY_PEPPER: 'test-mfa-recovery-pepper-' + 'x'.repeat(32) }), 'super_admin')).not.toThrow();
});
