import { proxyApi } from '../../deployment/pages-proxy.mjs';

/** Vercel's Node.js Web handler keeps the original /api/v1 path for policy checks. */
export function createHandler({
  getApiOrigin = () => process.env.API_ORIGIN,
  getControlProxyToken = () => process.env.CONTROL_PROXY_TOKEN,
  fetchUpstream = fetch,
} = {}) {
  return {
    fetch(request) {
      return proxyApi(request, { API_ORIGIN: getApiOrigin(), CONTROL_PROXY_TOKEN: getControlProxyToken() }, fetchUpstream);
    },
  };
}

export default createHandler();
