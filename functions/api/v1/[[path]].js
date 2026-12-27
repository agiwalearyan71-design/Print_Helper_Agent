import { proxyApi } from '../../../deployment/pages-proxy.mjs';
export const onRequest = ({ request, env }) => proxyApi(request, env);
