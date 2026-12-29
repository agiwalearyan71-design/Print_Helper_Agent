import { ApiError } from '../../services/adminApi';
export type OwnerData = {
  shop: { name: string; code: string; status: string; trialEndsAt: string; accepting: boolean };
  setup: { pricingComplete: boolean; paymentComplete: boolean; complete: boolean; acceptingOrders: boolean; missing: string[] };
  orders: {
    id: string;
    status: string;
    amountPaise: number;
    paidAt: string | null;
    createdAt: string;
    updatedAt: string;
    reviewStatus: 'pending' | 'accepted' | 'rejected';
    reviewedAt: string | null;
    reviewedById: string | null;
    reviewReason: string | null;
    expiresAt: string | null;
    expiredAt: string | null;
    cancelledAt: string | null;
    cancelledById: string | null;
    cancelReason: string | null;
    priceSnapshot: { amountPaise: number; currency: string; ruleVersion: number; options: unknown; calculation: unknown; createdAt: string } | null;
    paymentAttempts: { id: string; method: string; status: string; amountPaise: number; currency: string; customerReference: string | null; verifiedAt: string | null; failureCode: string | null; expiresAt: string | null; createdAt: string }[];
    printJobs: { id: string; status: string; isReprint: boolean; reprintReason: string | null; createdAt: string; finishedAt: string | null; outcomeReason: string | null }[];
    paymentEligibility: { eligible: boolean; reason: string };
    files: {
      id: string; originalName: string; detectedContentType: string | null; bytes: number;
      status: string; securityStatus: string; securityCheckedAt: string | null;
      sha256: string | null; normalizedKey: string | null; normalizedContentType: string | null; normalizedSha256: string | null; pageCount: number | null;
      failureCode: string | null; createdAt: string;
    }[];
    uploadSessions: { id: string; status: string; printOptions: unknown; clientFileName: string }[];
  }[];
  devices: { id: string; name: string; status: string; lastSeen: string | null }[];
  subscriptions: { id: string; plan: string; status: string; startsAt: string; endsAt: string }[];
  summary: { orders: number; paidRevenuePaise: number };
  paymentPolicy: { requireVerifiedBeforeDispatch: true; cashEnabled: boolean; upiEnabled: boolean; onlineEnabled: boolean };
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
export type SetupData = {
  setup: OwnerData['setup'];
  rules: { paperSize: 'A4' | 'A3'; colourMode: 'bw' | 'colour'; duplex: boolean; pricePerSheetPaise: number }[];
  pricingSettings: { minimumOrderPaise: number; serviceChargePaise: number };
  paymentPolicy: { upiEnabled: boolean; upiVpa: string | null; upiPayeeName: string | null; onlineEnabled: boolean; onlineProvider: string | null; onlineSetupStatus: string; cashEnabled: boolean };
};
export const getShopSetup = (signal?: AbortSignal) => request<SetupData>('/api/v1/shop/setup', { signal });
export const saveShopPricing = (data: Omit<SetupData['pricingSettings'], never> & { rules: SetupData['rules'] }) => request<{ settings: SetupData['pricingSettings']; setup: OwnerData['setup'] }>('/api/v1/shop/setup/pricing', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
export const saveShopPayment = (data: { upiEnabled: boolean; upiVpa?: string; upiPayeeName?: string; razorpayEnabled: boolean; currentPassword: string }) => request<{ setup: OwnerData['setup']; razorpay: { status: string; enabled: boolean; message: string } }>('/api/v1/shop/setup/payment', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
export const submitOrderReview = (
  orderId: string,
  action: 'accept' | 'reject' | 'cancel',
  expectedUpdatedAt: string,
  reason: string,
) => request<void>(`/api/v1/shop/orders/${encodeURIComponent(orderId)}/${action}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ expectedUpdatedAt, reason }),
});
export const setCashPaymentPolicy = (enabled: boolean, reason: string) =>
  request<void>('/api/v1/shop/payment-policy/cash', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled, reason }),
  });
export const recordCashPayment = (orderId: string, reason: string, idempotencyKey: string) =>
  request<void>(`/api/v1/shop/orders/${encodeURIComponent(orderId)}/cash-paid`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason, idempotencyKey }),
  });
export const getUpiQr = (orderId: string) => request<{ orderId: string; amountPaise: number; currency: string; upiUri: string; qrDataUrl: string; verified: false; notice: string }>(`/api/v1/shop/orders/${encodeURIComponent(orderId)}/payment/upi-qr`);
export const startBrowserPrint = (orderId: string, isReprint: boolean, reprintReason?: string) =>
  request<{ jobId: string; authorizationToken: string; expiresAt: string; updatedAt: string }>(`/api/v1/shop/orders/${encodeURIComponent(orderId)}/print-session`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestKey: crypto.randomUUID(), isReprint, ...(reprintReason ? { reprintReason } : {}) }),
  });
export async function fetchPrintDocument(orderId: string, jobId: string, token: string) {
  const response = await fetch(base + `/api/v1/shop/orders/${encodeURIComponent(orderId)}/print-jobs/${encodeURIComponent(jobId)}/document`, {
    credentials: 'include', cache: 'no-store', headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new ApiError(response.status, 'Validated print preview is unavailable.');
  return { blob: await response.blob(), contentType: response.headers.get('Content-Type') ?? '', updatedAt: response.headers.get('X-Print-Job-Updated-At') ?? '' };
}
export const confirmBrowserPrintSettings = (jobId: string, token: string, expectedUpdatedAt: string) =>
  fetch(base + `/api/v1/shop/print-jobs/${encodeURIComponent(jobId)}/settings-confirm`, {
    method: 'POST', credentials: 'include', cache: 'no-store', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedUpdatedAt }),
  }).then(async (response) => { if (!response.ok) throw new ApiError(response.status, 'Print session is stale or expired.'); return response.json() as Promise<{ status: string; updatedAt: string }>; });
export const finishBrowserPrint = (jobId: string, token: string, expectedUpdatedAt: string, outcome: 'success' | 'failure' | 'cancelled', reason?: string) =>
  fetch(base + `/api/v1/shop/print-jobs/${encodeURIComponent(jobId)}/finish`, {
    method: 'POST', credentials: 'include', cache: 'no-store', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedUpdatedAt, outcome, ...(reason ? { reason } : {}) }),
  }).then(async (response) => { if (!response.ok) throw new ApiError(response.status, 'Print session is stale or expired.'); return response.json() as Promise<{ status: string; physicalOutputVerified: false }>; });
export const cancelBrowserPrintSession = (jobId: string, token: string, expectedUpdatedAt: string, reason: string) =>
  fetch(base + `/api/v1/shop/print-jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST', credentials: 'include', cache: 'no-store', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedUpdatedAt, reason }),
  }).then(async (response) => { if (!response.ok) throw new ApiError(response.status, 'Print session is stale or expired.'); return response.json() as Promise<{ status: string }>; });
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
