import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { connectDatabase } from '../../db/client.js';
import { integrationDatabaseUrl } from '../../db/integration-database.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app.js';
import { readConfig } from '../../config/env.js';
import { hashPassword } from '../auth/password.js';
import { tokenHash } from '../auth/session.js';
import {
  computeTotp,
  createInMemoryMfaRepository,
  createSuperAdminMfaService,
  loadMfaKeyRing,
} from '../super-admin-mfa/index.js';
const url = integrationDatabaseUrl(process.env.TEST_DATABASE_URL);
const db = connectDatabase(url);
const prefix = randomUUID(),
  password = 'local-admin-test-password',
  origin = 'http://localhost:5173';
const testIp = `10.${parseInt(prefix.slice(0, 2), 16)}.${parseInt(prefix.slice(2, 4), 16)}.${parseInt(prefix.slice(4, 6), 16)}`;
let base = '',
  server: Server | undefined,
  adminId = '',
  shopId = '',
  adminCookie = '',
  ownerCookie = '',
  registeredShopId = '',
  registrationIds: string[] = [];
const deliveredCodes: string[] = [];
const adminRecoveryCodes: string[] = [];
const mfaPepper = 'local-admin-integration-mfa-pepper-' + 'x'.repeat(32);
const mfaService = createSuperAdminMfaService({
  repo: createInMemoryMfaRepository(),
  keyRing: loadMfaKeyRing({
    MFA_ACTIVE_KEY_VERSION: 'v1',
    MFA_ENCRYPTION_KEYS: JSON.stringify({ v1: '22'.repeat(32) }),
  }),
  recoveryCodePepper: mfaPepper,
});
const nativeFetch = globalThis.fetch.bind(globalThis);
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
  if (r.status === 202) {
    const challenge = (await r.json()) as { challengeId?: string; challengeToken?: string };
    if (challenge.challengeToken) {
      const recoveryCode = adminRecoveryCodes.shift();
      if (!recoveryCode) throw new Error('Synthetic admin fixture has no unused MFA recovery code.');
      const verified = await post('/auth/login/mfa/recovery', {
        challengeToken: challenge.challengeToken,
        recoveryCode,
      });
      expect(verified.status).toBe(200);
      return verified.headers.get('set-cookie')!.split(';')[0]!;
    }
    if (!challenge.challengeId) throw new Error('Shopkeeper sign-in did not return an OTP challenge.');
    const verified = await post('/auth/login/verify', {
      challengeId: challenge.challengeId,
      code: deliveredCodes.at(-1),
    });
    expect(verified.status).toBe(200);
    return verified.headers.get('set-cookie')!.split(';')[0]!;
  }
  expect(r.status).toBe(200);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
async function enrollAdmin() {
  const start = await mfaService.beginEnrollment({
    userId: adminId,
    accountName: prefix + '-admin',
    ip: testIp,
    authorizedByBootstrap: true,
  });
  const enrollment = await mfaService.confirmEnrollment({
    userId: adminId,
    code: computeTotp(start.secret, new Date(Date.now() - 30_000)),
    ip: testIp,
  });
  adminRecoveryCodes.push(...enrollment.recoveryCodes);
}
describe.skipIf(!db)('admin control integration', () => {
  beforeAll(async () => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (target === 'https://api.resend.com/emails') {
        const payload = JSON.parse(String(init?.body)) as { text: string };
        deliveredCodes.push(payload.text.match(/\b\d{6}\b/)![0]!);
        return new Response(JSON.stringify({ id: 'email_test_admin_otp' }), { status: 200 });
      }
      if (target.startsWith('http://127.0.0.1:')) {
        const headers = new Headers(init?.headers);
        headers.set('X-Forwarded-For', testIp);
        return nativeFetch(input, { ...init, headers });
      }
      return nativeFetch(input, init);
    });
    adminId = (
      await db!.user.create({
        data: {
          username: prefix + '-admin',
          role: 'super_admin',
          passwordHash: await hashPassword(password),
        },
      })
    ).id;
    await enrollAdmin();
    const app = createApp(readConfig({
      NODE_ENV: 'test',
      RESEND_API_KEY: 'mock_resend_admin_' + prefix,
      OTP_SECRET: 'test-otp-secret-' + 'a'.repeat(40),
      EMAIL_FROM: 'Print Helper <otp@example.test>',
      SHOPKEEPER_EMAIL_DELIVERY_ENABLED: 'true',
      SUPER_ADMIN_MFA_ENABLED: 'true',
      MFA_ACTIVE_KEY_VERSION: 'v1',
      MFA_ENCRYPTION_KEYS: JSON.stringify({ v1: '22'.repeat(32) }),
      MFA_RECOVERY_PEPPER: mfaPepper,
    }), db, undefined, mfaService);
    app.set('trust proxy', 'loopback');
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server!.once('listening', r));
    const a = server.address();
    if (!a || typeof a === 'string') throw Error('No server');
    base = 'http://127.0.0.1:' + a.port + '/api/v1';
    adminCookie = await logIn(prefix + '-admin');
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    if (registrationIds.length)
      await db!.registrationRequest.deleteMany({ where: { id: { in: registrationIds } } });
    await db!.activityLog.deleteMany({ where: { actorId: adminId } });
    await db!.upgradeRequest.deleteMany({ where: { shopId: { in: [shopId, registeredShopId] } } });
    await db!.subscription.deleteMany({ where: { shopId } });
    await db!.subscriptionPlan.deleteMany({ where: { code: prefix + '-plan' } });
    await db!.device.deleteMany({ where: { shopId } });
    await db!.user.deleteMany({
      where: { OR: [{ id: adminId }, { shopId }, { shopId: registeredShopId }] },
    });
    if (registeredShopId) await db!.shop.delete({ where: { id: registeredShopId } });
    if (shopId) await db!.shop.delete({ where: { id: shopId } });
    await db!.$disconnect();
  });
  it('registers ten-day trial and rejects duplicate username', async () => {
    const data = {
      name: 'Test ' + prefix,
      username: prefix + '-owner',
      email: prefix + '-requested@example.test',
      password,
    };
    expect((await post('/admin/shops', data)).status).toBe(401);
    const r = await post('/admin/shops', data, adminCookie);
    expect(r.status).toBe(201);
    shopId = (await r.json()).id;
    const s = await db!.shop.findUniqueOrThrow({ where: { id: shopId } });
    expect(s.status).toBe('trial');
    const publicResponse = await fetch(base + '/public/shops/' + s.code);
    expect(publicResponse.status).toBe(200);
    expect(await publicResponse.json()).toEqual({ name: s.name, code: s.code, accepting: false });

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
    if (!shopId) {
      const created = await post('/admin/shops', {
        name: 'Revocation ' + prefix,
        username: prefix + '-owner',
        email: prefix + '-owner@example.test',
        password,
      }, adminCookie);
      expect(created.status).toBe(201);
      shopId = (await created.json()).id;
    }
    ownerCookie = await logIn(prefix + '-owner');
    const ownerToken = ownerCookie.slice('rn_session='.length);
    const s = await db!.session.findUniqueOrThrow({ where: { tokenHash: tokenHash(ownerToken) } });
    expect(s.revokedAt).toBeNull();
    expect((await post('/admin/sessions/' + s.id + '/revoke', {}, adminCookie)).status).toBe(204);
    expect((await db!.session.findUniqueOrThrow({ where: { id: s.id } })).revokedAt).toBeInstanceOf(Date);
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
    ownerCookie = await logIn(prefix + '-owner');
  });
  it('approves pending registrations and scopes the resulting profile and QR identity', async () => {
    ownerCookie = await logIn(prefix + '-owner');
    const registration = {
      shopName: 'Request ' + prefix,
      username: prefix + '-requested-owner',
      email: prefix + '@example.test',
      password,
      contactPhone: '+91 9876543210',
      address: '123 Test Street',
    };
    const submitted = await post('/auth/register', registration);
    expect(submitted.status).toBe(202);
    const pending = await submitted.json();
    registrationIds.push(pending.id);
    expect(pending.status).toBe('pending');
    expect(await db!.user.findUnique({ where: { username: registration.username } })).toBeNull();
    const pendingLogin = await post('/auth/login', {
      username: registration.username,
      password: registration.password,
    });
    expect(pendingLogin.status).toBe(401);
    expect(pendingLogin.headers.get('set-cookie')).toBeNull();
    expect((await get('/admin/registrations', ownerCookie)).status).toBe(403);
    const listed = await get('/admin/registrations', adminCookie);
    expect((await listed.json()).some((item: { id: string }) => item.id === pending.id)).toBe(true);
    const approved = await post('/admin/registrations/' + pending.id + '/approve', {}, adminCookie);
    expect(approved.status).toBe(201);
    registeredShopId = (await approved.json()).id;
    const shop = await db!.shop.findUniqueOrThrow({
      where: { id: registeredShopId },
      include: { profile: true },
    });
    expect(shop.profile?.contactEmail).toBe(registration.email);
    expect(shop.profile?.contactPhone).toBe(registration.contactPhone);
    const approvedPasswordLogin = await post('/auth/login', {
      username: registration.username,
      password: registration.password,
    });
    expect(approvedPasswordLogin.status).toBe(202);
    expect(approvedPasswordLogin.headers.get('set-cookie')).toBeNull();
    const qrResponse = await fetch(base + '/public/shops/' + shop.code + '/qr');
    expect(qrResponse.status).toBe(200);
    const qr = await qrResponse.json();
    expect(qr.qrPayload).toBe('http://localhost:5173/print?shop=' + shop.code);
    expect(qr.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    const registrationRow = await db!.registrationRequest.findUniqueOrThrow({
      where: { id: pending.id },
    });
    expect(registrationRow.passwordHash).toMatch(/^retired:/);
    expect(
      (await post('/admin/registrations/' + pending.id + '/approve', {}, adminCookie)).status,
    ).toBe(409);

    const rejectedData = {
      ...registration,
      username: prefix + '-rejected',
      email: prefix + '-rejected@example.test',
    };
    const rejectedSubmission = await post('/auth/register', rejectedData);
    expect(rejectedSubmission.status).toBe(202);
    const rejectedRequest = await rejectedSubmission.json();
    registrationIds.push(rejectedRequest.id);
    expect(
      (
        await post(
          '/admin/registrations/' + rejectedRequest.id + '/reject',
          { reviewNote: 'Please contact support.' },
          ownerCookie,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await post(
          '/admin/registrations/' + rejectedRequest.id + '/reject',
          { reviewNote: 'Please contact support.' },
          adminCookie,
        )
      ).status,
    ).toBe(204);
    const rejectedRow = await db!.registrationRequest.findUniqueOrThrow({
      where: { id: rejectedRequest.id },
    });
    expect(rejectedRow.status).toBe('rejected');
    expect(rejectedRow.reviewNote).toBe('Please contact support.');
    expect(rejectedRow.passwordHash).toMatch(/^retired:/);
  });
  it('assigns, pauses, reactivates and cancels a subscription with access checks', async () => {
    const planResponse = await post(
      '/admin/plans',
      {
        code: prefix.slice(0, 34) + '-plan',
        name: 'Test plan',
        description: 'Integration plan',
        pricePaise: 12500,
        durationDays: 30,
        features: ['dashboard', 'printing'],
        active: true,
      },
      adminCookie,
    );
    expect(planResponse.status).toBe(201);
    const plan = await planResponse.json();
    const assigned = await post(
      '/admin/shops/' + shopId + '/subscription',
      { planId: plan.id },
      adminCookie,
    );
    expect(assigned.status).toBe(201);
    const subscription = await assigned.json();
    expect(subscription.pricePaise).toBe(12500);
    expect(subscription.features).toEqual(['dashboard', 'printing']);
    ownerCookie = await logIn(prefix + '-owner');
    const dashboardResponse = await get('/shop/dashboard', ownerCookie);
    const dashboardData = await dashboardResponse.json();
    expect(dashboardData.currentPlan.plan).toBe(plan.code);
    expect(dashboardData.currentPlan.assignedAt).toBeTruthy();
    expect(
      (
        await post(
          '/admin/subscriptions/' + subscription.id + '/action',
          { action: 'pause' },
          adminCookie,
        )
      ).status,
    ).toBe(204);
    expect((await get('/auth/session', ownerCookie)).status).toBe(403);
    expect(
      (
        await post(
          '/admin/subscriptions/' + subscription.id + '/action',
          { action: 'reactivate' },
          adminCookie,
        )
      ).status,
    ).toBe(204);
    ownerCookie = await logIn(prefix + '-owner');
    expect((await get('/auth/session', ownerCookie)).status).toBe(200);
    expect(
      (
        await post(
          '/admin/subscriptions/' + subscription.id + '/action',
          { action: 'cancel' },
          adminCookie,
        )
      ).status,
    ).toBe(204);
    expect((await get('/auth/session', ownerCookie)).status).toBe(401);
  });
});
