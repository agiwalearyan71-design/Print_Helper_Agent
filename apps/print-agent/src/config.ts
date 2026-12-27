export interface AgentConfig {
  base: string;
  key: string;
  intervalMs: number;
}
export function readConfig(env = process.env): AgentConfig {
  const url = new URL(env.RN_AGENT_API_URL ?? 'http://localhost:3001');
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw Error('Enter an API origin only');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && local && env.RN_AGENT_ALLOW_HTTP_LOCAL === 'true')
  )
    throw Error('HTTPS required outside local testing');
  const key = env.RN_AGENT_KEY ?? '';
  if (!/^rn_agent_[a-f0-9]{64}$/.test(key)) throw Error('A valid registered agent key is required');
  return { base: url.origin, key, intervalMs: 30_000 };
}
