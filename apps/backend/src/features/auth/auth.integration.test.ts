import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
        data: { username: prefix + '-owner', role: 'cafe_owner', shopId, passwordHash },
      })
    ).id;
    server = createApp(readConfig({ NODE_ENV: 'test' }), db).listen(0, '127.0.0.1');
    await new Promise<void>((r) => server!.once('listening', r));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('missing server');
    base = 'http://127.0.0.1:' + addr.port + '/api/v1';
  });
  afterAll(async () => {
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
    expect(r.status).toBe(200);
    const c = cookie(r);
    expect((await fetch(base + '/admin/dashboard', { headers: { Cookie: c } })).status).toBe(403);
    await db!.shop.update({ where: { id: shopId }, data: { status: 'suspended' } });
    expect((await fetch(base + '/auth/session', { headers: { Cookie: c } })).status).toBe(403);
    await db!.shop.update({ where: { id: shopId }, data: { status: 'trial' } });
  });
  it('rejects revoked sessions', async () => {
    const r = await login(prefix + '-admin');
    const c = cookie(r);
    await db!.session.updateMany({ where: { userId: adminId }, data: { revokedAt: new Date() } });
    expect((await fetch(base + '/auth/session', { headers: { Cookie: c } })).status).toBe(401);
  });
});
