import { readConfig } from './config.js';
import { heartbeat } from './heartbeat.js';
import { setTimeout as delay } from 'node:timers/promises';
const config = readConfig();
const stop = new AbortController();
process.once('SIGINT', () => stop.abort());
process.once('SIGTERM', () => stop.abort());
console.info('RN Print Agent — connectivity mode only; no print jobs will be executed.');
while (!stop.signal.aborted) {
  try {
    const result = await heartbeat(config);
    console.info(
      new Date().toISOString(),
      'Online',
      result.shopCode,
      result.accepting ? 'accepting' : 'paused',
    );
  } catch {
    console.warn(new Date().toISOString(), 'Heartbeat unsuccessful. Retrying in 30 seconds.');
  }
  if (!stop.signal.aborted)
    await delay(config.intervalMs, undefined, { signal: stop.signal }).catch(() => {});
}
