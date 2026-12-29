import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createHandler } from '../api/v1/[...path].mjs';

const origin = 'https://rn-test.vercel.app';
const apiOrigin = 'https://rn-test.onrender.com';

test('Vercel Web handler preserves the API request and applies the shared proxy policy', async () => {
  let receivedUrl;
  let receivedInit;
  const handler = createHandler({
    getApiOrigin: () => apiOrigin,
    getControlProxyToken: () => 't'.repeat(48),
    fetchUpstream: async (url, init) => {
      receivedUrl = url.href;
      receivedInit = init;
      return Response.json({ ok: true });
    },
  });
  const response = await handler.fetch(
    new Request(`${origin}/api/v1/auth/login?source=staging`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: '{"username":"tester"}',
    }),
  );
  assert.equal(receivedUrl, `${apiOrigin}/api/v1/auth/login?source=staging`);
  assert.equal(receivedInit.headers.get('origin'), origin);
  assert.equal(receivedInit.headers.get('x-control-proxy-token'), 't'.repeat(48));
  assert.equal(new TextDecoder().decode(receivedInit.body), '{"username":"tester"}');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { ok: true });
});

test('Vercel Web handler does not proxy canonical, encoded, case-variant or malformed agent routes', async () => {
  const handler = createHandler({
    getApiOrigin: () => apiOrigin,
    fetchUpstream: () => assert.fail('agent route reached upstream'),
  });
  for (const path of [
    '/api/v1/agent',
    '/api/v1/agent/heartbeat',
    '/api/v1/agent;heartbeat',
    '/api/v1/agent.heartbeat',
    '/api/v1/AGENT/heartbeat',
    '/api/v1/%61gent/heartbeat',
    '/api/v1/%2561gent/heartbeat',
    '/api/v1/agent%2Fheartbeat',
    '/api/v1/agent%3Bheartbeat',
    '/api/v1//agent/heartbeat',
    '/api/v1/%ZZ/heartbeat',
  ]) {
    const response = await handler.fetch(new Request(`${origin}${path}`));
    assert.equal(response.status, 404, path);
  }
});

test('Vercel configuration routes API requests before the asset-safe SPA fallback', async () => {
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.equal(config.buildCommand, 'npm run build:pages');
  assert.equal(config.installCommand, 'npm ci');
  assert.equal(config.outputDirectory, 'apps/frontend/dist');
  assert.equal(
    config.devCommand,
    'npm run build:pages && npm exec --workspace=@rn/frontend -- vite preview --host 0.0.0.0 --port $PORT',
  );
  assert.deepEqual(config.rewrites, [
    { source: '/api/v1/:path*', destination: '/api/v1/[...path]' },
    { source: '/((?!assets/).*)', destination: '/index.html' },
  ]);
});
