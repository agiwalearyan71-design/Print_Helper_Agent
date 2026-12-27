import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app.js';
import { readConfig } from '../../config/env.js';
import { hashPassword } from './password.js';
const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith('_test'))
  throw new Error('Use disposable _test database');
const db = url ? new PrismaClient({ datasourceUrl: url }) : undefined;
const prefix = randomUUID();
const password = 'local-test-password';
let base = '',
  server: Server | undefined,
  adminId = '',
  ownerId = '',
  shopId = '';
let providerFailure = false;
const deliveredCodes: string[] = [];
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
    server = createApp(readConfig({ NODE_ENV: 'test', RESEND_API_KEY: 'mock_resend_key', EMAIL_FROM: 'Print Helper <otp@example.test>', SHOPKEEPER_EMAIL_DELIVERY_ENABLED: 'true' }), db).listen(0, '127.0.0.1');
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
    const r = await login(prefix + '-admin');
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
  it('rejects revoked sessions', async () => {
    const r = await login(prefix + '-admin');
    const c = cookie(r);
    await db!.session.updateMany({ where: { userId: adminId }, data: { revokedAt: new Date() } });
    expect((await fetch(base + '/auth/session', { headers: { Cookie: c } })).status).toBe(401);
  });
});
