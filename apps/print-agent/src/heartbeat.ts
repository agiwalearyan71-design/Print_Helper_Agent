import type { AgentConfig } from './config.js';
export async function heartbeat(config: AgentConfig, send: typeof fetch = fetch) {
  const r = await send(config.base + '/api/v1/agent/heartbeat', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + config.key, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error('Heartbeat rejected (HTTP ' + r.status + ')');
  const data = (await r.json()) as {
    status?: unknown;
    deviceId?: unknown;
    shopCode?: unknown;
    accepting?: unknown;
  };
  if (
    data.status !== 'online' ||
    typeof data.deviceId !== 'string' ||
    typeof data.shopCode !== 'string' ||
    typeof data.accepting !== 'boolean'
  )
    throw Error('Invalid heartbeat response');
  return { shopCode: data.shopCode, accepting: data.accepting };
}
