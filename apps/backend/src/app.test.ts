import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from './app.js';
import { readConfig } from './config/env.js';
let server: Server, base: string;
beforeAll(async () => {
  server = createApp(readConfig({ NODE_ENV: 'test' })).listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  base = 'http://127.0.0.1:' + address.port;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});
describe('API foundation', () => {
  it('liveness and headers', async () => {
    const r = await fetch(base + '/api/v1/health/live');
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: 'ok' });
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('x-powered-by')).toBeNull();
  });
  it('readiness is false until database exists', async () =>
    expect((await fetch(base + '/api/v1/health/ready')).status).toBe(503));
  it.each(['/auth/session', '/admin/dashboard'])('fails closed %s', async (path) =>
    expect((await fetch(base + '/api/v1' + path)).status).toBe(401),
  );
  it('rejects other origins', async () =>
    expect(
      (await fetch(base + '/api/v1/health/live', { headers: { Origin: 'https://evil.example' } }))
        .status,
    ).toBe(403));
  it('rejects state-changing requests without the exact application origin', async () => {
    for (const origin of [undefined, 'https://evil.example']) {
      const response = await fetch(base + '/api/v1/auth/logout', {
        method: 'POST',
        ...(origin ? { headers: { Origin: origin } } : {}),
      });
      expect(response.status).toBe(403);
    }
    const sameOrigin = await fetch(base + '/api/v1/auth/logout', {
      method: 'POST',
      headers: { Origin: 'http://localhost:5173' },
    });
    expect(sameOrigin.status).toBe(503);
  });
  it('returns structured not found', async () => {
    const r = await fetch(base + '/wrong');
    expect(r.status).toBe(404);
    expect((await r.json()).error.code).toBe('NOT_FOUND');
  });
  it('logs a request id and route template without request secrets', async () => {
    const challengeId = 'sensitive-challenge-value';
    const otp = '654321';
    const sessionToken = 'sensitive-session-value';
    const password = 'sensitive-password-value';
    const agentKey = 'rn_agent_' + 'a'.repeat(64);
    const log = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      const response = await fetch(
        `${base}/api/v1/auth/login/challenge/${challengeId}?otp=${otp}&session=${sessionToken}`,
        { headers: { 'x-test-password': password } },
      );
      const requestId = response.headers.get('x-request-id');
      expect(requestId).toMatch(/^[0-9a-f-]{36}$/i);
      const verifyResponse = await fetch(
        `${base}/api/v1/auth/login/verify?token=${sessionToken}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' },
          body: JSON.stringify({ challengeId, otp, password, sessionToken }),
        },
      );
      expect(verifyResponse.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/i);
      const agentResponse = await fetch(`${base}/api/v1/agent/heartbeat?credential=${agentKey}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentKey}` },
      });
      expect(agentResponse.status).toBe(503);
      expect(agentResponse.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/i);
      expect(log).toHaveBeenCalledTimes(3);
      const loggedOutput = JSON.stringify(log.mock.calls);
      expect(loggedOutput).toContain(requestId);
      expect(loggedOutput).toContain('/login/challenge/:challengeId');
      expect(loggedOutput).toContain('/login/verify');
      expect(loggedOutput).toContain('/heartbeat');
      for (const secret of [challengeId, otp, sessionToken, password, agentKey])
        expect(loggedOutput).not.toContain(secret);
    } finally {
      log.mockRestore();
    }
  });
  it('requires HTTPS production origin', () =>
    expect(() => readConfig({ NODE_ENV: 'production' })).toThrow());
  it('requires production control API requests to carry the Vercel-only proxy credential', async () => {
    const token = 'staging-proxy-token-' + 'a'.repeat(40);
    const protectedBase = createApp(readConfig({
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://staging.example.test',
      CONTROL_PROXY_TOKEN: token,
    })).listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => protectedBase.once('listening', resolve));
    const address = protectedBase.address();
    if (!address || typeof address === 'string') throw new Error('No address');
    const protectedOrigin = 'http://127.0.0.1:' + address.port;
    try {
      expect((await fetch(protectedOrigin + '/api/v1/auth/session')).status).toBe(403);
      expect((await fetch(protectedOrigin + '/api/v1/auth/session', {
        headers: { 'x-control-proxy-token': 'wrong-token' },
      })).status).toBe(403);
      expect((await fetch(protectedOrigin + '/api/v1/auth/session', {
        headers: { 'x-control-proxy-token': token },
      })).status).toBe(401);
      expect((await fetch(protectedOrigin + '/api/v1/health/live')).status).toBe(200);
    } finally {
      await new Promise<void>((resolve, reject) => protectedBase.close((error) => error ? reject(error) : resolve()));
    }
  });
  it('rejects malformed JSON', async () =>
    expect(
      (
        await fetch(base + '/api/v1/health/live', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' },
          body: '{',
        })
      ).status,
    ).toBe(400));
});
