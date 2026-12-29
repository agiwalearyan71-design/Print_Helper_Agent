import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proxyApi } from './pages-proxy.mjs';
const origin = 'https://rn-test.pages.dev';
const env = { API_ORIGIN: 'https://rn-test.onrender.com', CONTROL_PROXY_TOKEN: 't'.repeat(48) };
const req = (path, options) => new Request(origin + path, options);
test('forwards JSON, same-origin session cookie and response cookie without caching', async () => {
  const result = await proxyApi(
    req('/api/v1/auth/login?x=1', {
      method: 'POST',
      headers: {
        origin,
        cookie: 'rn_session=old',
        'content-type': 'application/json',
        'x-forwarded-for': 'untrusted',
        authorization: 'not forwarded',
      },
      body: '{"username":"test"}',
    }),
    env,
    async (url, init) => {
      assert.equal(url.href, env.API_ORIGIN + '/api/v1/auth/login?x=1');
      assert.equal(init.headers.get('cookie'), 'rn_session=old');
      assert.equal(init.headers.get('origin'), origin);
      assert.equal(init.headers.get('x-forwarded-for'), null);
      assert.equal(init.headers.get('authorization'), null);
      assert.equal(init.headers.get('x-control-proxy-token'), env.CONTROL_PROXY_TOKEN);
      assert.equal(new TextDecoder().decode(init.body), '{"username":"test"}');
      return Response.json(
        { role: 'super_admin' },
        { headers: { 'Set-Cookie': 'rn_session=new; Secure; HttpOnly; SameSite=Strict; Path=/' } },
      );
    },
  );
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.match(result.headers.get('set-cookie'), /SameSite=Strict/);
  assert.deepEqual(await result.json(), { role: 'super_admin' });
});
test('rejects foreign origins, absent origin mutations, non-API, agent and oversized payload', async () => {
  const never = () => assert.fail('no upstream call expected');
  assert.equal(
    (
      await proxyApi(
        req('/api/v1/auth/login', { method: 'POST', headers: { origin: 'https://other.test' } }),
        env,
        never,
      )
    ).status,
    403,
  );
  assert.equal(
    (await proxyApi(req('/api/v1/auth/login', { method: 'POST' }), env, never)).status,
    403,
  );
  assert.equal((await proxyApi(req('/index.html'), env, never)).status, 404);
  assert.equal((await proxyApi(req('/api/v1/agent/heartbeat'), env, never)).status, 404);
  assert.equal(
    (
      await proxyApi(
        req('/api/v1/auth/login', { method: 'POST', headers: { origin }, body: 'x'.repeat(65537) }),
        env,
        never,
      )
    ).status,
    413,
  );
});
test('excludes every encoded or case-variant agent route before proxying', async () => {
  const never = () => assert.fail('reserved or malformed route reached upstream');
  for (const path of [
    '/api/v1/agent',
    '/api/v1/agent/',
    '/api/v1/agent/heartbeat',
    '/api/v1/agent;heartbeat',
    '/api/v1/agent.heartbeat',
    '/api/v1/AGENT/heartbeat',
    '/api/v1/%61gent/heartbeat',
    '/api/v1/%2561gent/heartbeat',
    '/api/v1/agent%2Fheartbeat',
    '/api/v1/agent%252Fheartbeat',
    '/api/v1/agent%3Bheartbeat',
    '/api/v1//agent/heartbeat',
    '/api/v1/%ZZ/heartbeat',
  ]) {
    assert.equal((await proxyApi(req(path), env, never)).status, 404, path);
  }
});
test('keeps adjacent non-agent API route names available', async () => {
  const result = await proxyApi(req('/api/v1/agents/lookup'), env, async (url) => {
    assert.equal(url.pathname, '/api/v1/agents/lookup');
    return Response.json({ ok: true });
  });
  assert.equal(result.status, 200);
});
test('rejects unsupported methods without contacting the upstream', async () => {
  const result = await proxyApi(
    req('/api/v1/auth/login', { method: 'PUT' }),
    env,
    () => assert.fail('unsupported method reached upstream'),
  );
  assert.equal(result.status, 405);
  assert.equal(result.headers.get('cache-control'), 'no-store');
});
test('rejects missing, insecure and looping upstream configuration', async () => {
  for (const API_ORIGIN of [
    undefined,
    'http://bad.test',
    origin,
    'https://a.test/path',
    'https://user:secret@a.test',
  ]) {
    assert.equal(
      (await proxyApi(req('/api/v1/health/live'), { API_ORIGIN }, () => assert.fail())).status,
      503,
    );
  }
  assert.equal((await proxyApi(req('/api/v1/health/live'), { API_ORIGIN: env.API_ORIGIN }, () => assert.fail())).status, 503);
  assert.equal((await proxyApi(req('/api/v1/health/live'), { ...env, CONTROL_PROXY_TOKEN: 'short' }, () => assert.fail())).status, 503);
});
test('handles Render start page, redirects, failures and 204 without exposing upstream', async () => {
  for (const [upstream, status] of [
    [
      () => new Response('<html>Starting</html>', { headers: { 'content-type': 'text/html' } }),
      503,
    ],
    [() => Response.redirect('https://third-party.test'), 502],
    [
      () => {
        throw new Error('secret upstream detail');
      },
      503,
    ],
    [() => new Response(null, { status: 204 }), 204],
  ]) {
    const result = await proxyApi(req('/api/v1/health/live'), env, upstream);
    assert.equal(result.status, status);
    assert.equal(result.headers.get('location'), null);
    assert.equal(result.headers.get('cache-control'), 'no-store');
  }
});
test('converts upstream timeout into a generic no-store failure', async () => {
  const result = await proxyApi(
    req('/api/v1/health/live'),
    env,
    (_url, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      }),
    1,
  );
  assert.equal(result.status, 503);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), {
    error: { code: 'API_UNAVAILABLE', message: 'Service temporarily unavailable. Please retry.' },
  });
});
