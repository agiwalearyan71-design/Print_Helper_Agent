import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
  it('returns structured not found', async () => {
    const r = await fetch(base + '/wrong');
    expect(r.status).toBe(404);
    expect((await r.json()).error.code).toBe('NOT_FOUND');
  });
  it('requires HTTPS production origin', () =>
    expect(() => readConfig({ NODE_ENV: 'production' })).toThrow());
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
