import { ApiError } from '../../services/adminApi';
export type OwnerData = {
  shop: { name: string; code: string; status: string; trialEndsAt: string; accepting: boolean };
  orders: {
    id: string;
    status: string;
    amountPaise: number;
    paidAt: string | null;
    createdAt: string;
  }[];
  devices: { id: string; name: string; status: string; lastSeen: string | null }[];
  subscriptions: { id: string; plan: string; status: string; startsAt: string; endsAt: string }[];
  summary: { orders: number; paidRevenuePaise: number };
};
const base = import.meta.env.VITE_API_BASE_URL?.replace(/\/$/, '') || '';
async function request<T>(path: string, options: RequestInit = {}) {
  const response = await fetch(base + path, {
    ...options,
    credentials: 'include',
    cache: 'no-store',
    headers: { Accept: 'application/json', ...options.headers },
  });
  if (!response.ok)
    throw new ApiError(
      response.status,
      response.status === 401
        ? 'Please sign in.'
        : response.status === 403
          ? 'Shop-owner access required.'
          : 'Shop service unavailable.',
    );
  return response.status === 204 ? (undefined as T) : (response.json() as Promise<T>);
}
export const ownerSession = (signal: AbortSignal) =>
  request<{ username: string; role: string }>('/api/v1/auth/session', { signal });
export const ownerDashboard = (signal: AbortSignal) =>
  request<OwnerData>('/api/v1/shop/dashboard', { signal });
export const setAccepting = (accepting: boolean) =>
  request<void>('/api/v1/shop/accepting', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accepting }),
  });
export const registerDevice = (name: string) =>
  request<{ id: string; name: string; key: string }>('/api/v1/shop/devices', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
