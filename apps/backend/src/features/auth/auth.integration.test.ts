import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import type { Server } from 'node:http';
import { connectDatabase } from '../../db/client.js';
import { integrationDatabaseUrl } from '../../db/integration-database.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app.js';
import { readConfig } from '../../config/env.js';
import { hashPassword, verifyPassword } from './password.js';
import { cleanupExpiredRateLimits, registrationRateLimits } from './email-otp.js';
import { computeTotp, createInMemoryMfaRepository, createSuperAdminMfaService, loadMfaKeyRing } from '../super-admin-mfa/index.js';
const url = integrationDatabaseUrl(process.env.TEST_DATABASE_URL);
const db = connectDatabase(url);
const prefix = randomUUID();
const testIp = `10.${parseInt(prefix.slice(0, 2), 16)}.${parseInt(prefix.slice(2, 4), 16)}.${parseInt(prefix.slice(4, 6), 16)}`;
const password = 'local-test-password';
let base = '',
  server: Server | undefined,
  adminId = '',
  ownerId = '',
  shopId = '';
let providerFailure = false;
const deliveredCodes: string[] = [];
const mfaService = createSuperAdminMfaService({
  repo: createInMemoryMfaRepository(),
  keyRing: loadMfaKeyRing({ MFA_ACTIVE_KEY_VERSION: 'v1', MFA_ENCRYPTION_KEYS: JSON.stringify({ v1: '11'.repeat(32) }) }),
  recoveryCodePepper: 'local-integration-mfa-pepper-' + 'x'.repeat(32),
});
const adminRecoveryCodes = new Map<string, string[]>();
const nativeFetch = globalThis.fetch.bind(globalThis);
const origin = 'http://localhost:5173';
async function login(username: string, originHeader = origin, pass = password) {
  return fetch(base + '/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: originHeader },
    body: JSON.stringify({ username, password: pass }),
  });
}
const cookie = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]!;
async function enrollAdmin(userId: string, username: string) {
  const start = await mfaService.beginEnrollment({ userId, accountName: username, ip: testIp, authorizedByBootstrap: true });
  const previousStep = new Date(Date.now() - 30_000);
  const enrollment = await mfaService.confirmEnrollment({ userId, code: computeTotp(start.secret, previousStep), ip: testIp });
  adminRecoveryCodes.set(userId, enrollment.recoveryCodes);
}
async function loginAdmin(username: string, pass = password) {
  const started = await login(username, origin, pass);
  if (started.status !== 202) return started;
  const payload = await started.json() as { challengeToken: string };
  const user = await db!.user.findUniqueOrThrow({ where: { username }, select: { id: true } });
  const recoveryCode = adminRecoveryCodes.get(user.id)?.shift();
  if (!recoveryCode) throw new Error('Synthetic admin fixture has no unused MFA recovery code.');
  return fetch(base + '/auth/login/mfa/recovery', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ challengeToken: payload.challengeToken, recoveryCode }),
  });
}
function legacyPasswordHash(value: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    scrypt(value, salt, 64, (error, key) => {
      if (error) reject(error);
      else resolve(`scrypt:${salt}:${key.toString('hex')}`);
    });
  });
}
describe.skipIf(!db)('persisted authentication', () => {
  beforeAll(async () => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (target === 'https://api.resend.com/emails') {
        if (providerFailure) return new Response('quota exceeded', { status: 429 });
        const payload = JSON.parse(String(init?.body)) as { text: string };
        deliveredCodes.push(payload.text.match(/\b\d{6}\b/)![0]!);
        return new Response(JSON.stringify({ id: 'email_test_otp' }), { status: 200 });
      }
      if (target.startsWith('http://127.0.0.1:')) {
        const headers = new Headers(init?.headers);
        headers.set('X-Forwarded-For', testIp);
        return nativeFetch(input, { ...init, headers });
      }
      return nativeFetch(input, init);
    });
    const passwordHash = await hashPassword(password);
    const shop = await db!.shop.create({
      data: { name: prefix, code: prefix, trialEndsAt: new Date(Date.now() + 86400000) },
    });
    shopId = shop.id;
    adminId = (
      await db!.user.create({
        data: { username: prefix + '-admin', role: 'super_admin', passwordHash },
      })
    ).id;
    ownerId = (
      await db!.user.create({
        data: { username: prefix + '-owner', email: prefix + '@example.test', role: 'cafe_owner', shopId, passwordHash },
      })
    ).id;
    await enrollAdmin(adminId, prefix + '-admin');
    const app = createApp(readConfig({ NODE_ENV: 'test', RESEND_API_KEY: 'mock_resend_auth_' + prefix, OTP_SECRET: 'test-otp-secret-' + 'a'.repeat(40), EMAIL_FROM: 'Print Helper <otp@example.test>', SHOPKEEPER_EMAIL_DELIVERY_ENABLED: 'true', SUPER_ADMIN_MFA_ENABLED: 'true', MFA_ACTIVE_KEY_VERSION: 'v1', MFA_ENCRYPTION_KEYS: JSON.stringify({ v1: '11'.repeat(32) }), MFA_RECOVERY_PEPPER: 'local-integration-mfa-pepper-' + 'x'.repeat(32) }), db, undefined, mfaService);
    app.set('trust proxy', 'loopback');
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server!.once('listening', r));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('missing server');
    base = 'http://127.0.0.1:' + addr.port + '/api/v1';
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    await db!.user.deleteMany({ where: { id: { in: [adminId, ownerId] } } });
    if (shopId) await db!.shop.delete({ where: { id: shopId } });
    await db!.$disconnect();
  });
  it('rejects bad credentials and foreign/missing origin', async () => {
    expect((await login(prefix + '-admin', origin, 'wrong')).status).toBe(401);
    expect((await login(prefix + '-admin', 'https://other.example')).status).toBe(403);
    expect((await fetch(base + '/auth/logout', { method: 'POST' })).status).toBe(403);
  });
  it('signs in admin and stores only token digest; logout revokes it', async () => {
    const r = await loginAdmin(prefix + '-admin');
    expect(r.status).toBe(200);
    expect(r.headers.get('set-cookie')).toContain('HttpOnly');
    expect(r.headers.get('set-cookie')).toContain('SameSite=Strict');
    const c = cookie(r);
    const saved = await db!.session.findFirstOrThrow({ where: { userId: adminId } });
    expect(saved.tokenHash).not.toBe(c.split('=')[1]);
    const me = await fetch(base + '/auth/session', { headers: { Cookie: c } });
    expect((await me.json()).role).toBe('super_admin');
    expect((await fetch(base + '/admin/dashboard', { headers: { Cookie: c } })).status).toBe(200);
    expect(
      (
        await fetch(base + '/auth/logout', {
          method: 'POST',
          headers: { Cookie: c, Origin: origin },
        })
      ).status,
    ).toBe(204);
    expect((await fetch(base + '/auth/session', { headers: { Cookie: c } })).status).toBe(401);
  });
  it('upgrades a legacy scrypt hash only after successful password authentication', async () => {
    const legacyPassword = 'legacy-auth-test-password';
    const username = prefix + '-legacy';
    const initialHash = await legacyPasswordHash(legacyPassword);
    const user = await db!.user.create({
      data: { username, role: 'super_admin', passwordHash: initialHash },
      select: { id: true },
    });
    try {
      await enrollAdmin(user.id, username);
      expect((await login(username, origin, 'incorrect-password')).status).toBe(401);
      expect((await db!.user.findUniqueOrThrow({ where: { id: user.id } })).passwordHash).toBe(
        initialHash,
      );

      expect((await loginAdmin(username, legacyPassword)).status).toBe(200);
      const upgradedHash = (await db!.user.findUniqueOrThrow({ where: { id: user.id } })).passwordHash;
      expect(upgradedHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
      expect(await verifyPassword(legacyPassword, upgradedHash)).toBe(true);
    } finally {
      await db!.user.delete({ where: { id: user.id } });
    }
  });
  it('denies cafe owner admin access and suspended shops', async () => {
    const r = await login(prefix + '-owner');
    expect(r.status).toBe(202);
    expect(r.headers.get('set-cookie')).toBeNull();
    const challengeId = (await r.json()).challengeId as string;
    const cResponse = await fetch(base + '/auth/login/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ challengeId, code: deliveredCodes.at(-1) }),
    });
    expect(cResponse.status).toBe(200);
    const c = cookie(cResponse);
    expect((await fetch(base + '/admin/dashboard', { headers: { Cookie: c } })).status).toBe(403);
    await db!.shop.update({ where: { id: shopId }, data: { status: 'suspended' } });
    expect((await fetch(base + '/auth/session', { headers: { Cookie: c } })).status).toBe(403);
    await db!.shop.update({ where: { id: shopId }, data: { status: 'trial' } });
  });
  it('verifies a one-time OTP, denies replay and wrong codes, and enforces resend cooldown', async () => {
    const started = await login(prefix + '-owner');
    expect(started.status).toBe(202);
    const challengeId = (await started.json()).challengeId as string;
    const correctCode = deliveredCodes.at(-1)!;
    const wrongCode = correctCode === '999999' ? '000000' : '999999';
    const wrong = await fetch(base + '/auth/login/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ challengeId, code: wrongCode }) });
    expect(wrong.status).toBe(401);
    const cooldown = await fetch(base + '/auth/login/resend', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ challengeId }) });
    expect(cooldown.status).toBe(429);
    const code = correctCode;
    const [first, second] = await Promise.all([1, 2].map(() => fetch(base + '/auth/login/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ challengeId, code }) })));
    expect([first!.status, second!.status].sort()).toEqual([200, 401]);
    const successful = first!.status === 200 ? first! : second!;
    expect(successful.headers.get('set-cookie')).toContain('HttpOnly');
    const replay = await fetch(base + '/auth/login/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ challengeId, code }) });
    expect(replay.status).toBe(401);
  });
  it('expires challenges and fails closed when Resend is unavailable', async () => {
    const started = await login(prefix + '-owner');
    const challengeId = (await started.json()).challengeId as string;
    const challenge = await db!.loginChallenge.findFirstOrThrow({ where: { userId: ownerId, consumedAt: null }, orderBy: { createdAt: 'desc' } });
    await db!.loginChallenge.update({ where: { id: challenge.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const expired = await fetch(base + '/auth/login/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ challengeId, code: deliveredCodes.at(-1) }) });
    expect(expired.status).toBe(401);
    providerFailure = true;
    const failedDelivery = await login(prefix + '-owner');
    expect(failedDelivery.status).toBe(503);
    providerFailure = false;
  });
  it('locks after five wrong OTPs and rechecks suspended or expired shop access', async () => {
    const started = await login(prefix + '-owner');
    const challengeId = (await started.json()).challengeId as string;
    const correctCode = deliveredCodes.at(-1)!;
    const wrongCode = correctCode === '999999' ? '000000' : '999999';
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await fetch(base + '/auth/login/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ challengeId, code: wrongCode }) });
      expect(response.status).toBe(attempt === 4 ? 429 : 401);
    }
    const suspended = await login(prefix + '-owner');
    const suspendedChallenge = (await suspended.json()).challengeId as string;
    await db!.shop.update({ where: { id: shopId }, data: { status: 'suspended' } });
    const denied = await fetch(base + '/auth/login/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ challengeId: suspendedChallenge, code: deliveredCodes.at(-1) }) });
    expect(denied.status).toBe(403);
    await db!.shop.update({ where: { id: shopId }, data: { status: 'active', accessEndsAt: new Date(Date.now() - 1000) } });
    expect((await login(prefix + '-owner')).status).toBe(401);
    await db!.shop.update({ where: { id: shopId }, data: { status: 'trial', accessEndsAt: null, trialEndsAt: new Date(Date.now() + 86400000) } });
  });
  it('rate limits password attempts by account', async () => {
    for (let attempt = 0; attempt < 8; attempt++) expect((await login(prefix + '-unknown')).status).toBe(401);
    expect((await login(prefix + '-unknown')).status).toBe(429);
  });
  it('atomically rate limits concurrent registration attempts', async () => {
    const config = readConfig({ NODE_ENV: 'test' });
    const outcomes = await Promise.allSettled(
      Array.from({ length: 9 }, () =>
        registrationRateLimits(db!, config, prefix + '-register', 'integration-' + prefix),
      ),
    );
    const allowed = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const limited = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
    );
    expect(allowed).toHaveLength(8);
    expect(limited).toHaveLength(1);
    expect(limited[0]!.reason).toMatchObject({ status: 429, code: 'TOO_MANY_ATTEMPTS' });
  });
  it('cleans expired rate-limit buckets while preserving active buckets', async () => {
    const expiredKey = `expired-test-${prefix}`;
    const activeKey = `active-test-${prefix}`;
    const now = new Date();
    await db!.authRateLimit.createMany({
      data: [
        { keyHash: expiredKey, count: 99, windowExpiresAt: new Date(now.getTime() - 1) },
        { keyHash: activeKey, count: 2, windowExpiresAt: new Date(now.getTime() + 60_000) },
      ],
    });
    try {
      expect(await db!.authRateLimit.findUnique({ where: { keyHash: activeKey } })).toMatchObject({
        count: 2,
        windowExpiresAt: new Date(now.getTime() + 60_000),
      });
      await cleanupExpiredRateLimits(db!, now, 1000);
      expect(await db!.authRateLimit.findUnique({ where: { keyHash: expiredKey } })).toBeNull();
      expect(await db!.authRateLimit.findUnique({ where: { keyHash: activeKey } })).toMatchObject({ count: 2 });
    } finally {
      await db!.authRateLimit.deleteMany({ where: { keyHash: { in: [expiredKey, activeKey] } } });
    }
  });
  it('rejects revoked sessions', async () => {
    const r = await loginAdmin(prefix + '-admin');
    const c = cookie(r);
    await db!.session.updateMany({ where: { userId: adminId }, data: { revokedAt: new Date() } });
    expect((await fetch(base + '/auth/session', { headers: { Cookie: c } })).status).toBe(401);
  });
});
