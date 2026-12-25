import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAdmin, getDashboard } from './adminApi';
afterEach(() => vi.unstubAllGlobals());
function stub(body: unknown, status = 200) {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
describe('admin API authorization boundary', () => {
  it('rejects missing sessions', async () => {
    stub({}, 401);
    await expect(getAdmin()).rejects.toMatchObject({ status: 401 });
  });
  it('rejects forbidden sessions', async () => {
    stub({}, 403);
    await expect(getAdmin()).rejects.toMatchObject({ status: 403 });
  });
  it('rejects a cafe owner even if server returns HTTP 200', async () => {
    stub({ username: 'owner', role: 'cafe_owner' });
    await expect(getAdmin()).rejects.toMatchObject({ status: 403 });
  });
  it('rejects malformed administrator sessions', async () => {
    stub({ role: 'super_admin' });
    await expect(getAdmin()).rejects.toMatchObject({ status: 403 });
  });
  it('accepts verified super-admin session through cookie credentials', async () => {
    const fetchMock = stub({ username: 'admin', role: 'super_admin' });
    await expect(getAdmin()).resolves.toEqual({ username: 'admin', role: 'super_admin' });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/session',
      expect.objectContaining({ credentials: 'include', cache: 'no-store' }),
    );
  });
  it('does not hide dashboard authorization failures', async () => {
    stub({}, 403);
    await expect(getDashboard()).rejects.toMatchObject({ status: 403 });
  });
});
