import { expect, it, vi } from 'vitest';
import { readConfig } from './config.js';
import { heartbeat } from './heartbeat.js';
const key = 'rn_agent_' + 'a'.repeat(64);
it('requires HTTPS for remote endpoints and rejects malformed keys', () => {
  expect(() =>
    readConfig({
      RN_AGENT_API_URL: 'http://remote.example',
      RN_AGENT_KEY: key,
      RN_AGENT_ALLOW_HTTP_LOCAL: 'true',
    }),
  ).toThrow();
  expect(() =>
    readConfig({ RN_AGENT_API_URL: 'https://remote.example', RN_AGENT_KEY: 'bad' }),
  ).toThrow();
});
it('uses bearer header without following redirects and reads typed status', async () => {
  const config = readConfig({
    RN_AGENT_API_URL: 'http://localhost:3001',
    RN_AGENT_ALLOW_HTTP_LOCAL: 'true',
    RN_AGENT_KEY: key,
  });
  const send = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ status: 'online', deviceId: 'd', shopCode: 'CAFE-1', accepting: true }),
      ),
  ) as unknown as typeof fetch;
  expect(await heartbeat(config, send)).toEqual({ shopCode: 'CAFE-1', accepting: true });
  expect(send).toHaveBeenCalledWith(
    'http://localhost:3001/api/v1/agent/heartbeat',
    expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer ' + key }),
      redirect: 'error',
    }),
  );
});
it('does not pretend that revoked/failed heartbeat is online', async () => {
  const config = readConfig({ RN_AGENT_API_URL: 'https://api.example', RN_AGENT_KEY: key });
  await expect(heartbeat(config, async () => new Response('', { status: 403 }))).rejects.toThrow();
});
