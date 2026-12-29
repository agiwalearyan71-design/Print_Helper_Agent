import { afterEach, describe, expect, it, vi } from 'vitest';
import { resendSignInCode, signIn, verifySignIn } from './adminApi';

afterEach(() => vi.unstubAllGlobals());

function stub(response: Response | Promise<Response>) {
  const fetchMock = vi.fn().mockImplementation(() => response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function error(status: number, code: string) {
  return new Response(JSON.stringify({ error: { code, message: 'Sensitive backend detail' } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('shopkeeper email OTP API', () => {
  it('handles the HTTP 202 challenge response and keeps credentials in request bodies', async () => {
    const fetchMock = stub(
      Promise.resolve(
        Response.json(
          { challengeId: 'challenge-test', expiresInSeconds: 300, resendAfterSeconds: 30 },
          { status: 202 },
        ),
      ),
    );

    await expect(signIn('shopkeeper', 'test-password')).resolves.toEqual({
      challengeId: 'challenge-test',
      expiresInSeconds: 300,
      resendAfterSeconds: 30,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/login',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({ username: 'shopkeeper', password: 'test-password' }),
      }),
    );
  });

  it('verifies a code and receives the authenticated shopkeeper identity', async () => {
    const fetchMock = stub(
      Promise.resolve(Response.json({ username: 'shopkeeper', role: 'cafe_owner' })),
    );
    await expect(verifySignIn('challenge-test', '042891')).resolves.toEqual({
      username: 'shopkeeper',
      role: 'cafe_owner',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/login/verify',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ challengeId: 'challenge-test', code: '042891' }),
      }),
    );
  });

  it('reports an incorrect code without exposing backend details', async () => {
    stub(Promise.resolve(error(401, 'INVALID_CODE')));
    await expect(verifySignIn('challenge-test', '111111')).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_CODE',
      message: 'That code is incorrect or no longer valid.',
    });
  });

  it('identifies an expired challenge so the form can offer a restart', async () => {
    stub(Promise.resolve(error(401, 'CHALLENGE_EXPIRED')));
    await expect(verifySignIn('challenge-test', '042891')).rejects.toMatchObject({
      code: 'CHALLENGE_EXPIRED',
      message: 'This code expired. Start sign-in again.',
    });
  });

  it('shows a useful response to verification rate limiting', async () => {
    stub(Promise.resolve(error(429, 'TOO_MANY_ATTEMPTS')));
    await expect(verifySignIn('challenge-test', '042891')).rejects.toMatchObject({
      status: 429,
      message: 'Too many verification attempts. Wait a while and try again.',
    });
  });

  it('returns updated expiry and cooldown timing after resend succeeds', async () => {
    const fetchMock = stub(
      Promise.resolve(Response.json({ expiresInSeconds: 300, resendAfterSeconds: 30 })),
    );
    await expect(resendSignInCode('challenge-test')).resolves.toEqual({
      expiresInSeconds: 300,
      resendAfterSeconds: 30,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/login/resend',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ challengeId: 'challenge-test' }),
      }),
    );
  });

  it('uses a safe message when the backend rejects resend during cooldown', async () => {
    stub(Promise.resolve(error(429, 'OTP_RESEND_COOLDOWN')));
    await expect(resendSignInCode('challenge-test')).rejects.toMatchObject({
      status: 429,
      message: 'Please wait before requesting another code.',
    });
  });

  it('handles network and provider failures without leaking backend details', async () => {
    const network = vi.fn().mockRejectedValue(new TypeError('socket details'));
    vi.stubGlobal('fetch', network);
    await expect(signIn('shopkeeper', 'test-password')).rejects.toMatchObject({
      message: 'Network error. Check your connection and try again.',
    });

    stub(Promise.resolve(error(503, 'OTP_DELIVERY_LIMIT')));
    await expect(signIn('shopkeeper', 'test-password')).rejects.toMatchObject({
      status: 503,
      message: 'Email sign-in is temporarily unavailable. Try again later.',
    });
  });

  it('does not persist credentials, OTPs or challenge tokens or put them in request URLs', async () => {
    const localSet = vi.fn();
    const sessionSet = vi.fn();
    vi.stubGlobal('localStorage', { setItem: localSet });
    vi.stubGlobal('sessionStorage', { setItem: sessionSet });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { challengeId: 'challenge-secret', expiresInSeconds: 10, resendAfterSeconds: 2 },
          { status: 202 },
        ),
      )
      .mockResolvedValueOnce(Response.json({ username: 'shopkeeper', role: 'cafe_owner' }))
      .mockResolvedValueOnce(Response.json({ expiresInSeconds: 300, resendAfterSeconds: 30 }));
    vi.stubGlobal('fetch', fetchMock);
    await signIn('shopkeeper', 'password-secret');
    await verifySignIn('challenge-secret', '123456');
    await resendSignInCode('challenge-secret');

    expect(localSet).not.toHaveBeenCalled();
    expect(sessionSet).not.toHaveBeenCalled();
    for (const [url] of fetchMock.mock.calls) {
      expect(String(url)).not.toContain('challenge-secret');
      expect(String(url)).not.toContain('123456');
      expect(String(url)).not.toContain('password-secret');
    }
  });
});
