import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const spec = JSON.parse(read('docs/openapi.json'));
assert.equal(spec.openapi, '3.1.0');
assert.equal(Object.keys(spec.paths).length, 15);
function walk(value) {
  if (!value || typeof value !== 'object') return;
  if (typeof value.$ref === 'string') {
    assert(value.$ref.startsWith('#/'));
    let found = spec;
    for (const key of value.$ref.slice(2).split('/')) {
      assert(Object.hasOwn(found, key));
      found = found[key];
    }
  }
  for (const item of Object.values(value)) walk(item);
}
walk(spec);
for (const [path, methods] of Object.entries(spec.paths)) {
  for (const operation of Object.values(methods)) {
    assert(operation.responses);
    if (path.startsWith('/admin/') || path.startsWith('/shop/'))
      assert.deepEqual(operation.security, [{ SessionCookie: [] }]);
    if (path.startsWith('/agent/')) assert.deepEqual(operation.security, [{ AgentKey: [] }]);
  }
}
const routes = JSON.parse(read('apps/frontend/public/_routes.json'));
assert.deepEqual(routes, { version: 1, include: ['/api/v1/*'], exclude: [] });
assert.match(read('functions/api/v1/[[path]].js'), /proxyApi/);
const manifest = JSON.parse(read('package.json'));
assert.equal(manifest.scripts['build:pages'], 'npm run build -w @rn/frontend');
const workflow = read('.github/workflows/verify.yml');
assert.match(workflow, /workflow_dispatch:/);
assert(!/^\s*(push|pull_request|schedule):/m.test(workflow));
assert(!/\b(aws deploy|vercel deploy|git push)\b/.test(workflow));
console.info('OpenAPI references, feature security declarations and release config checks passed.');
