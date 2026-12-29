import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { connectDatabase } from '../../db/client.js';
import { integrationDatabaseUrl } from '../../db/integration-database.js';
import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest';
import { createApp } from '../../app.js';
import { readConfig } from '../../config/env.js';
import { hashPassword } from '../auth/password.js';
const url = integrationDatabaseUrl(process.env.TEST_DATABASE_URL);
const db = connectDatabase(url);
const prefix = randomUUID(),
  password = 'test-shop-password-123',
  origin = 'http://localhost:5173';
const testIp = `10.${parseInt(prefix.slice(0, 2), 16)}.${parseInt(prefix.slice(2, 4), 16)}.${parseInt(prefix.slice(4, 6), 16)}`;
let one = '',
  two = '',
  userId = '',
  base = '',
  cookie = '',
  server: Server | undefined;
const deliveredCodes: string[] = [];
const nativeFetch = globalThis.fetch.bind(globalThis);
async function post(path: string, body: unknown) {
  return fetch(base + path, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
describe.skipIf(!db)('shop tenant isolation', () => {
  beforeAll(async () => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (target === 'https://api.resend.com/emails') {
        const payload = JSON.parse(String(init?.body)) as { text: string };
        deliveredCodes.push(payload.text.match(/\b\d{6}\b/)![0]!);
        return new Response(JSON.stringify({ id: 'email_test_shop_otp' }), { status: 200 });
      }
      if (target.startsWith('http://127.0.0.1:')) {
        const headers = new Headers(init?.headers);
        headers.set('X-Forwarded-For', testIp);
        return nativeFetch(input, { ...init, headers });
      }
      return nativeFetch(input, init);
    });
    one = (
      await db!.shop.create({
        data: {
          name: prefix + '-1',
          code: prefix + '-1',
          trialEndsAt: new Date(Date.now() + 86400000),
        },
      })
    ).id;
    two = (
      await db!.shop.create({
        data: {
          name: prefix + '-2',
          code: prefix + '-2',
          trialEndsAt: new Date(Date.now() + 86400000),
        },
      })
    ).id;
    userId = (
      await db!.user.create({
        data: {
          username: prefix,
          email: prefix + '@example.test',
          role: 'cafe_owner',
          shopId: one,
          passwordHash: await hashPassword(password),
        },
      })
    ).id;
    await db!.printOrder.createMany({
      data: [
        { shopId: one, amountPaise: 100 },
        { shopId: two, amountPaise: 9000 },
      ],
    });
    const app = createApp(readConfig({
      NODE_ENV: 'test',
      RESEND_API_KEY: 'mock_resend_shop_' + prefix,
      OTP_SECRET: 'test-otp-secret-' + 'a'.repeat(40),
      EMAIL_FROM: 'Print Helper <otp@example.test>',
      SHOPKEEPER_EMAIL_DELIVERY_ENABLED: 'true',
    }), db);
    app.set('trust proxy', 'loopback');
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server!.once('listening', r));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('No server');
    base = 'http://127.0.0.1:' + addr.port + '/api/v1';
    const login = await fetch(base + '/auth/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: prefix, password }),
    });
    expect(login.status).toBe(202);
    const challenge = (await login.json()) as { challengeId: string };
    const verified = await fetch(base + '/auth/login/verify', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId: challenge.challengeId, code: deliveredCodes.at(-1) }),
    });
    expect(verified.status).toBe(200);
    cookie = verified.headers.get('set-cookie')!.split(';')[0]!;
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    await db!.printOrder.deleteMany({ where: { shopId: { in: [one, two] } } });
    await db!.session.deleteMany({ where: { userId } });
    await db!.loginChallenge.deleteMany({ where: { userId } });
    await db!.authAuditEvent.deleteMany({ where: { userId } });
    await db!.activityLog.deleteMany({ where: { actorId: userId } });
    await db!.user.deleteMany({ where: { id: userId } });
    await db!.device.deleteMany({ where: { shopId: { in: [one, two] } } });
    await db!.shop.deleteMany({ where: { id: { in: [one, two] } } });
    await db!.$disconnect();
  });
  it('returns only own shop even if a different shop ID is requested', async () => {
    const r = await fetch(base + '/shop/dashboard?shopId=' + two, { headers: { Cookie: cookie } });
    expect(r.status).toBe(200);
    const d = await r.json();
    expect(d.shop.code).toBe(prefix + '-1');
    expect(d.summary.orders).toBe(1);
    expect(d.orders[0].amountPaise).toBe(100);
    expect(JSON.stringify(d)).not.toContain(prefix + '-2');
  });
  it('prevents altering another shop and audits own changes', async () => {
    expect((await post('/shop/accepting', { accepting: false, shopId: two })).status).toBe(400);
    expect((await post('/shop/accepting', { accepting: false })).status).toBe(204);
    expect((await db!.shop.findUniqueOrThrow({ where: { id: one } })).accepting).toBe(false);
    expect((await db!.shop.findUniqueOrThrow({ where: { id: two } })).accepting).toBe(true);
    expect(
      await db!.activityLog.count({ where: { actorId: userId, action: 'shop_pause_orders' } }),
    ).toBe(1);
  });
  it('hides foreign orders and allows only one fresh atomic review transition', async () => {
    const foreign = await db!.printOrder.findFirstOrThrow({ where: { shopId: two } });
    const foreignResponse = await post(`/shop/orders/${foreign.id}/accept`, {
      expectedUpdatedAt: foreign.updatedAt.toISOString(), reason: 'cross tenant attempt',
    });
    expect(foreignResponse.status).toBe(404);

    const own = await db!.printOrder.create({ data: { shopId: one, amountPaise: 125 } });
    const version = own.updatedAt.toISOString();
    const decisions = await Promise.all([
      post(`/shop/orders/${own.id}/reject`, { expectedUpdatedAt: version, reason: 'File unreadable' }),
      post(`/shop/orders/${own.id}/reject`, { expectedUpdatedAt: version, reason: 'Duplicate request' }),
    ]);
    expect(decisions.map((r) => r.status).sort()).toEqual([200, 409]);
    const reviewed = await db!.printOrder.findUniqueOrThrow({ where: { id: own.id } });
    expect(reviewed.reviewStatus).toBe('rejected');
    expect(reviewed.reviewedById).toBe(userId);
    expect(reviewed.reviewedAt).not.toBeNull();
    expect(['File unreadable', 'Duplicate request']).toContain(reviewed.reviewReason);
    expect(reviewed.status).toBe('pending');
    expect(await db!.activityLog.count({ where: { actorId: userId, action: 'order_review_rejected', details: { startsWith: own.id } } })).toBe(1);
  });
  it('keeps shop profile updates tied to the authenticated shop', async () => {
    const profile = await fetch(base + '/shop/profile', { headers: { Cookie: cookie } });
    expect(profile.status).toBe(200);
    expect((await profile.json()).shopName).toBe(prefix + '-1');
    expect(
      (
        await fetch(base + '/shop/profile', {
          method: 'PATCH',
          headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: two, contactPhone: '0000000000' }),
        })
      ).status,
    ).toBe(400);
    const changed = await fetch(base + '/shop/profile', {
      method: 'PATCH',
      headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopName: 'Updated ' + prefix,
        contactEmail: prefix + '@example.test',
        currentPassword: password,
      }),
    });
    expect(changed.status).toBe(200);
    expect((await changed.json()).shopName).toBe('Updated ' + prefix);
    expect((await db!.shop.findUniqueOrThrow({ where: { id: two } })).name).toBe(prefix + '-2');
  });
  it('enrolls agent with one-time key and rejects revoked or browser credential heartbeats', async () => {
    const e = await post('/shop/devices', { name: 'Local test agent' });
    expect(e.status).toBe(201);
    const device = await e.json();
    const d = await db!.device.findUniqueOrThrow({ where: { id: device.id } });
    expect(d.shopId).toBe(one);
    expect(d.keyHash).not.toBe(device.key);
    const call = () =>
      fetch(base + '/agent/heartbeat', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + device.key },
      });
    expect((await fetch(base + '/agent/heartbeat', { method: 'POST' })).status).toBe(401);
    expect(
      (
        await fetch(base + '/agent/heartbeat', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + device.key, Origin: origin },
        })
      ).status,
    ).toBe(403);
    const r = await call();
    expect(r.status).toBe(200);
    expect((await r.json()).status).toBe('online');
    expect(
      (await db!.device.findUniqueOrThrow({ where: { id: device.id } })).lastSeen,
    ).not.toBeNull();
    await db!.device.update({ where: { id: device.id }, data: { status: 'revoked' } });
    expect((await call()).status).toBe(403);
  });
});
