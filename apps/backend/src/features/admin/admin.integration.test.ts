import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.js';
import { readConfig } from '../../config/env.js';
import { hashPassword } from '../auth/password.js';
const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith('_test'))
  throw new Error('Use a disposable _test database');
const db = url ? new PrismaClient({ datasourceUrl: url }) : undefined;
const prefix = randomUUID(),
  password = 'local-admin-test-password',
  origin = 'http://localhost:5173';
let base = '',
  server: Server | undefined,
  adminId = '',
  shopId = '',
  adminCookie = '',
  ownerCookie = '';
const get = (path: string, cookie: string) => fetch(base + path, { headers: { Cookie: cookie } });
function post(path: string, data: unknown, cookie = '') {
  return fetch(base + path, {
    method: 'POST',
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}
async function logIn(username: string) {
  const r = await post('/auth/login', { username, password });
  expect(r.status).toBe(200);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
describe.skipIf(!db)('admin control integration', () => {
  beforeAll(async () => {
    adminId = (
      await db!.user.create({
        data: {
          username: prefix + '-admin',
          role: 'super_admin',
          passwordHash: await hashPassword(password),
        },
      })
    ).id;
    server = createApp(readConfig({ NODE_ENV: 'test' }), db).listen(0, '127.0.0.1');
    await new Promise<void>((r) => server!.once('listening', r));
    const a = server.address();
    if (!a || typeof a === 'string') throw Error('No server');
    base = 'http://127.0.0.1:' + a.port + '/api/v1';
    adminCookie = await logIn(prefix + '-admin');
  });
  afterAll(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    await db!.activityLog.deleteMany({ where: { actorId: adminId } });
    await db!.device.deleteMany({ where: { shopId } });
    await db!.user.deleteMany({ where: { OR: [{ id: adminId }, { shopId }] } });
    if (shopId) await db!.shop.delete({ where: { id: shopId } });
    await db!.$disconnect();
  });
  it('registers ten-day trial and rejects duplicate username', async () => {
    const data = { name: 'Test ' + prefix, username: prefix + '-owner', password };
    expect((await post('/admin/shops', data)).status).toBe(401);
    const r = await post('/admin/shops', data, adminCookie);
    expect(r.status).toBe(201);
    shopId = (await r.json()).id;
    const s = await db!.shop.findUniqueOrThrow({ where: { id: shopId } });
    expect(s.status).toBe('trial');
    const publicResponse = await fetch(base + '/public/shops/' + s.code);
    expect(publicResponse.status).toBe(200);
    expect(await publicResponse.json()).toEqual({ name: s.name, code: s.code, accepting: true });

    expect(s.trialEndsAt.getTime() - s.createdAt.getTime()).toBeGreaterThan(9 * 86400000);
    expect((await post('/admin/shops', data, adminCookie)).status).toBe(409);
    ownerCookie = await logIn(prefix + '-owner');
    expect((await post('/admin/shops', data, ownerCookie)).status).toBe(403);
    expect(await db!.shop.count({ where: { name: data.name } })).toBe(1);
  });
  it('reads dashboard and changes orders/trial state with audit record', async () => {
    const r = await get('/admin/dashboard', adminCookie);
    expect(r.status).toBe(200);
    const d = await r.json();
    expect(d.shops.some((s: { id: string }) => s.id === shopId)).toBe(true);
    expect(JSON.stringify(d)).not.toContain('passwordHash');
    expect(JSON.stringify(d)).not.toContain('tokenHash');
    const link = '/admin/shops/' + shopId + '/action';
    const before = await db!.shop.findUniqueOrThrow({ where: { id: shopId } });
    expect((await post(link, { action: 'extend_trial' }, adminCookie)).status).toBe(204);
    const extended = await db!.shop.findUniqueOrThrow({ where: { id: shopId } });
    expect(extended.trialEndsAt.getTime() - before.trialEndsAt.getTime()).toBe(10 * 86400000);
    expect((await post(link, { action: 'pause_orders' }, adminCookie)).status).toBe(204);
    expect((await db!.shop.findUniqueOrThrow({ where: { id: shopId } })).accepting).toBe(false);
    expect((await post(link, { action: 'resume_orders' }, adminCookie)).status).toBe(204);
    expect(
      await db!.activityLog.count({ where: { actorId: adminId, action: 'pause_orders' } }),
    ).toBe(1);
  });
  it('revokes sessions, suspends shops, and handles device status', async () => {
    const s = await db!.session.findFirstOrThrow({ where: { user: { shopId }, revokedAt: null } });
    expect((await post('/admin/sessions/' + s.id + '/revoke', {}, adminCookie)).status).toBe(204);
    expect((await get('/auth/session', ownerCookie)).status).toBe(401);
    ownerCookie = await logIn(prefix + '-owner');
    const device = await db!.device.create({
      data: { shopId, name: 'Test agent', keyHash: randomUUID(), keyPrefix: 'test' },
    });
    expect(
      (await post('/admin/devices/' + device.id + '/action', { action: 'revoke' }, adminCookie))
        .status,
    ).toBe(204);
    expect((await db!.device.findUniqueOrThrow({ where: { id: device.id } })).status).toBe(
      'revoked',
    );
    expect(
      (await post('/admin/shops/' + shopId + '/action', { action: 'suspend' }, adminCookie)).status,
    ).toBe(204);
    expect((await get('/auth/session', ownerCookie)).status).toBe(401);
    expect(
      (await post('/admin/shops/' + shopId + '/action', { action: 'activate' }, adminCookie))
        .status,
    ).toBe(204);
    expect((await db!.shop.findUniqueOrThrow({ where: { id: shopId } })).status).toBe('active');
  });
});
