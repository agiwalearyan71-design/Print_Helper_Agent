import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { createApp } from '../../app.js';
import { readConfig } from '../../config/env.js';
import { hashPassword } from '../auth/password.js';
const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith('_test'))
  throw new Error('Use disposable _test database');
const db = url ? new PrismaClient({ datasourceUrl: url }) : undefined;
const prefix = randomUUID(),
  password = 'test-shop-password-123',
  origin = 'http://localhost:5173';
let one = '',
  two = '',
  userId = '',
  base = '',
  cookie = '',
  server: Server | undefined;
async function post(path: string, body: unknown) {
  return fetch(base + path, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
describe.skipIf(!db)('shop tenant isolation', () => {
  beforeAll(async () => {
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
    server = createApp(readConfig({ NODE_ENV: 'test' }), db).listen(0, '127.0.0.1');
    await new Promise<void>((r) => server!.once('listening', r));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('No server');
    base = 'http://127.0.0.1:' + addr.port + '/api/v1';
    const r = await post('/auth/login', { username: prefix, password });
    expect(r.status).toBe(200);
    cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  });
  afterAll(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    await db!.activityLog.deleteMany({ where: { actorId: userId } });
    await db!.user.deleteMany({ where: { id: userId } });
    await db!.device.deleteMany({ where: { shopId: { in: [one, two] } } });
    await db!.printOrder.deleteMany({ where: { shopId: { in: [one, two] } } });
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
