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

export type LoginChallenge = {
  challengeId: string;
  expiresInSeconds: number;
  resendAfterSeconds: number;
};

export async function signIn(username: string, password: string) {
  const response = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!response.ok)
    throw new ApiError(
      response.status,
      response.status === 429
        ? 'Too many login attempts. Try again later.'
        : response.status === 401
          ? 'Invalid username or password.'
          : 'Unable to sign in.',
    );
  return response.json() as Promise<{ username: string; role: string } | LoginChallenge>;
}
export async function verifySignIn(challengeId: string, code: string) {
  const response = await fetch(base + '/api/v1/auth/login/verify', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ challengeId, code }),
  });
  if (!response.ok)
    throw new ApiError(
      response.status,
      response.status === 401 ? 'That code is invalid or expired.' : 'Unable to verify sign-in code.',
    );
  return response.json() as Promise<{ username: string; role: string }>;
}
export async function resendSignInCode(challengeId: string) {
  const response = await fetch(base + '/api/v1/auth/login/resend', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ challengeId }),
  });
  if (!response.ok)
    throw new ApiError(
      response.status,
      response.status === 429
        ? 'Please wait before requesting another code.'
        : 'Unable to resend sign-in code.',
    );
}
export async function signOut() {
  const response = await fetch(base + '/api/v1/auth/logout', {
    method: 'POST',
    credentials: 'include',
  });
  if (!response.ok) throw new ApiError(response.status, 'Unable to sign out. Please retry.');
}

export async function adminMutation(path: string, data?: unknown) {
  const response = await fetch(base + '/api/v1/admin' + path, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  if (!response.ok) {
    let message = 'Administrative change failed.';
    try {
      const value = await response.json();
      if (typeof value?.error?.message === 'string') message = value.error.message;
    } catch {
      /* generic error */
    }
    throw new ApiError(response.status, message);
  }
}
