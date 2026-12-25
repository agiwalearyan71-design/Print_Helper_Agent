import type { DashboardData } from '../features/admin/types';
export type AuthenticatedAdmin = { username: string; role: 'super_admin' };
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const base = import.meta.env.VITE_API_BASE_URL?.replace(/\/$/, '') || '';
async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(base + path, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal,
  });
  if (!response.ok)
    throw new ApiError(
      response.status,
      response.status === 401
        ? 'Please sign in.'
        : response.status === 403
          ? 'Super administrator access required.'
          : 'Unable to load administrator data.',
    );
  return response.json() as Promise<T>;
}
export async function getAdmin(signal?: AbortSignal): Promise<AuthenticatedAdmin> {
  const user = await read<{ username?: unknown; role?: unknown }>('/api/v1/auth/session', signal);
  if (user.role !== 'super_admin' || typeof user.username !== 'string' || !user.username)
    throw new ApiError(403, 'Super administrator access required.');
  return { username: user.username, role: 'super_admin' };
}
export function getDashboard(signal?: AbortSignal) {
  return read<DashboardData>('/api/v1/admin/dashboard', signal);
}
