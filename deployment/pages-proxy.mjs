const MAX_BODY = 64 * 1024;
const allowedMethods = new Set(['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS']);
const AGENT_ROUTE = /^\/api\/v1\/agent(?:[/.;]|$)/i;

function validatedApiPath(pathname) {
  let decoded = pathname;
  try {
    for (let pass = 0; pass < 8; pass += 1) {
      // Reject escapes that change URL path structure. Different routers can
      // otherwise disagree about whether these are separators or data.
      const next = decodeURIComponent(decoded);
      if (next.includes('\\') || (next.match(/\//g)?.length ?? 0) > (decoded.match(/\//g)?.length ?? 0))
        return undefined;
      if (next === decoded) break;
      decoded = next;
      if (pass === 7) return undefined;
    }
  } catch {
    return undefined;
  }
  if (
    !decoded.startsWith('/api/v1/') ||
    decoded.includes('//') ||
    /[\u0000-\u001f\u007f]/.test(decoded)
  )
    return undefined;
  return { decoded, reservedAgent: AGENT_ROUTE.test(decoded) };
}

function error(status, code, message) {
  return Response.json(
    { error: { code, message } },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

async function readBody(request) {
  if (Number(request.headers.get('content-length')) > MAX_BODY) throw new Error('too_large');
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel();
        throw new Error('too_large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Small JSON API proxy, not a file upload proxy. No cache or cross-origin redirects. */
export async function proxyApi(request, env, fetchUpstream = fetch, timeoutMs = 25_000) {
  const incoming = new URL(request.url);
  const route = validatedApiPath(incoming.pathname);
  if (!route || route.reservedAgent)
    return error(404, 'NOT_FOUND', 'API route not found');
  if (!allowedMethods.has(request.method))
    return error(405, 'METHOD_NOT_ALLOWED', 'Method not supported');
  let target;
  try {
    if (typeof env.CONTROL_PROXY_TOKEN !== 'string' || env.CONTROL_PROXY_TOKEN.length < 32)
      throw new Error('invalid');
    target = new URL(env.API_ORIGIN);
    if (
      target.protocol !== 'https:' ||
      target.username ||
      target.password ||
      target.pathname !== '/' ||
      target.search ||
      target.hash ||
      target.origin === incoming.origin
    )
      throw new Error('invalid');
    target.pathname = incoming.pathname;
    target.search = incoming.search;
  } catch {
    return error(503, 'API_NOT_CONFIGURED', 'Service not configured yet');
  }
  const headers = new Headers();
  for (const name of ['accept', 'content-type', 'cookie', 'origin', 'user-agent']) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set('x-control-proxy-token', env.CONTROL_PROXY_TOKEN);
  const origin = request.headers.get('origin');
  if (
    (origin && origin !== incoming.origin) ||
    (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && origin !== incoming.origin)
  )
    return error(403, 'ORIGIN_DENIED', 'Origin not allowed');
  let body;
  try {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) body = await readBody(request);
  } catch {
    return error(413, 'PAYLOAD_TOO_LARGE', 'API accepts small JSON requests only');
  }
  try {
    const upstream = await fetchUpstream(target, {
      method: request.method,
      headers,
      body,
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (upstream.status >= 300 && upstream.status < 400)
      return error(502, 'API_REDIRECT_DENIED', 'Service temporarily unavailable');
    const contentType = upstream.headers.get('content-type');
    if (
      upstream.status !== 204 &&
      request.method !== 'HEAD' &&
      !contentType?.startsWith('application/json')
    )
      return error(503, 'API_STARTING', 'Service is starting. Please retry shortly.');
    const responseHeaders = new Headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (contentType) responseHeaders.set('Content-Type', contentType);
    // The existing API emits exactly one host-only session cookie per response.
    const cookie = upstream.headers.get('set-cookie');
    if (cookie) responseHeaders.append('Set-Cookie', cookie);
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch {
    return error(503, 'API_UNAVAILABLE', 'Service temporarily unavailable. Please retry.');
  }
}
