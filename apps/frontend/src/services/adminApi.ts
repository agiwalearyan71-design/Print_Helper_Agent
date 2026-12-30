import type { DashboardData } from '../features/admin/types';
import { safeMfaErrorMessage, type MfaChallengeResponse, type MfaEnrollmentStartResponse, type MfaStatusResponse } from '../features/super-admin-mfa/mfaClient';
export type AuthenticatedAdmin = { username: string; role: 'super_admin' };
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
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
export type LoginMfaChallenge = MfaChallengeResponse;

async function authError(
  response: Response,
  fallback: string,
  statusMessage: (code: string) => string,
) {
  let code = '';
  try {
    const body = (await response.json()) as { error?: { code?: unknown } };
    if (typeof body.error?.code === 'string') code = body.error.code;
  } catch {
    // Fall back to a generic message for non-JSON proxy or network responses.
  }
  return new ApiError(response.status, statusMessage(code) || fallback, code || undefined);
}

async function authFetch(path: string, init: RequestInit) {
  try {
    return await fetch(base + path, init);
  } catch {
    throw new ApiError(0, 'Network error. Check your connection and try again.');
  }
}

export async function signIn(username: string, password: string) {
  const response = await authFetch('/api/v1/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!response.ok)
    throw await authError(response, 'Unable to sign in.', (code) => {
      if (response.status === 429) return 'Too many sign-in attempts. Try again later.';
      if (response.status === 401) return 'Invalid username or password.';
      if (['OTP_UNAVAILABLE', 'OTP_DELIVERY_LIMIT'].includes(code))
        return 'Email sign-in is temporarily unavailable. Try again later.';
      if (['SUPER_ADMIN_MFA_REQUIRED', 'MFA_NOT_ENROLLED'].includes(code))
        return 'Super Admin MFA enrollment is required before sign-in. Contact the staging operator.';
      if (['MFA_UNAVAILABLE', 'MFA_ENCRYPTION_UNCONFIGURED'].includes(code))
        return 'Super Admin verification is temporarily unavailable.';
      return '';
    });
  return response.json() as Promise<{ username: string; role: string } | LoginChallenge | LoginMfaChallenge>;
}
export async function verifySignIn(challengeId: string, code: string) {
  const response = await authFetch('/api/v1/auth/login/verify', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ challengeId, code }),
  });
  if (!response.ok)
    throw await authError(response, 'Unable to verify sign-in code.', (errorCode) => {
      if (errorCode === 'CHALLENGE_EXPIRED') return 'This code expired. Start sign-in again.';
      if (errorCode === 'CHALLENGE_LOCKED') return 'Too many incorrect codes. Start sign-in again.';
      if (response.status === 401) return 'That code is incorrect or no longer valid.';
      if (response.status === 429)
        return 'Too many verification attempts. Wait a while and try again.';
      return '';
    });
  return response.json() as Promise<{ username: string; role: string }>;
}
export async function verifyAdminMfa(challengeToken: string, value: string, method: 'totp' | 'recovery') {
  const response = await authFetch(`/api/v1/auth/login/mfa/${method}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(method === 'totp' ? { challengeToken, code: value } : { challengeToken, recoveryCode: value }),
  });
  if (!response.ok) throw await authError(response, 'Unable to verify Super Admin MFA.', (code) => safeMfaErrorMessage(code));
  return response.json() as Promise<{ username: string; role: 'super_admin'; remainingRecoveryCodes?: number }>;
}

async function mfaRequest<T>(path: string, method: 'GET' | 'POST', body?: unknown): Promise<T> {
  const response = await authFetch('/api/v1/admin/mfa' + path, {
    method,
    credentials: 'include',
    headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw await authError(response, 'Unable to update MFA settings.', (code) => safeMfaErrorMessage(code));
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export const getMfaStatus = () => mfaRequest<MfaStatusResponse>('/status', 'GET');
export const reauthenticateMfaSettings = (password: string) => mfaRequest<{ expiresInSeconds: number }>('/reauthenticate', 'POST', { password });
export const startMfaEnrollment = () => mfaRequest<MfaEnrollmentStartResponse>('/enrollment', 'POST');
export const confirmMfaEnrollment = (code: string) => mfaRequest<{ enrolled: true; recoveryCodes: string[] }>('/enrollment/confirm', 'POST', { code });
export const regenerateMfaRecoveryCodes = () => mfaRequest<{ recoveryCodes: string[] }>('/recovery-codes', 'POST');
export const disableMfa = () => mfaRequest<void>('/disable', 'POST');
export async function resendSignInCode(challengeId: string) {
  const response = await authFetch('/api/v1/auth/login/resend', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ challengeId }),
  });
  if (!response.ok)
    throw await authError(response, 'Unable to resend sign-in code.', (code) => {
      if (code === 'OTP_RESEND_COOLDOWN') return 'Please wait before requesting another code.';
      if (code === 'OTP_DAILY_LIMIT')
        return 'The daily code limit was reached. Try again tomorrow.';
      if (response.status === 429) return 'Too many resend attempts. Try again later.';
      if (code === 'CHALLENGE_NOT_FOUND')
        return 'This sign-in challenge expired. Start sign-in again.';
      return '';
    });
  return response.json() as Promise<
    Pick<LoginChallenge, 'expiresInSeconds' | 'resendAfterSeconds'>
  >;
}
export type RegistrationPayload = {
  shopName: string;
  username: string;
  email: string;
  password: string;
  contactPhone: string;
  address: string;
};

export async function registerAccount(payload: RegistrationPayload) {
  const response = await authFetch('/api/v1/auth/register', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok)
    throw await authError(response, 'Unable to submit registration request.', (code) => {
      if (response.status === 409 || code === 'CONFLICT')
        return 'Username or email is already registered.';
      if (response.status === 429) return 'Too many registration attempts. Try again later.';
      if (response.status === 400 || code === 'INVALID_INPUT')
        return 'Check your details (password must be at least 12 characters).';
      return '';
    });
  return response.json() as Promise<{ id: string; status: string; createdAt: string }>;
}

export async function signOut() {
  const response = await fetch(base + '/api/v1/auth/logout', {
    method: 'POST',
    credentials: 'include',
  });
  if (!response.ok) throw new ApiError(response.status, 'Unable to sign out. Please retry.');
}

export type PendingRegistration = {
  id: string;
  shopName: string;
  username: string;
  email: string;
  contactPhone: string;
  address: string;
  status: string;
  reviewNote: string | null;
  createdAt: string;
};

export function getPendingRegistrations(signal?: AbortSignal) {
  return read<PendingRegistration[]>('/api/v1/admin/registrations?status=pending', signal);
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
