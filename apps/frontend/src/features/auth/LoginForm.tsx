import { useEffect, useState, type FormEvent } from 'react';
import { resendSignInCode, signIn, verifyAdminMfa, verifySignIn, type ApiError } from '../../services/adminApi';
import { MfaChallengePanel } from '../super-admin-mfa/SuperAdminMfaPanels';
import {
  challengeSecondsLeft,
  formatDuration,
  startChallengeClock,
  type ActiveChallenge,
} from './challengeClock';

function isChallengeFinished(error: unknown): error is ApiError {
  return (
    error instanceof Error &&
    'code' in error &&
    ['CHALLENGE_EXPIRED', 'CHALLENGE_LOCKED', 'CHALLENGE_NOT_FOUND', 'CHALLENGE_INVALID'].includes(
      String(error.code),
    )
  );
}

export function LoginForm({
  onSuccess,
  emailCode = false,
}: {
  onSuccess: () => void;
  emailCode?: boolean;
}) {
  const [username, setUsername] = useState(''),
    [password, setPassword] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [challenge, setChallenge] = useState<ActiveChallenge | null>(null),
    [mfaChallenge, setMfaChallenge] = useState<{ token: string; expiresInSeconds: number } | null>(null),
    [code, setCode] = useState(''),
    [now, setNow] = useState(() => performance.now());
  const expiresIn = challenge ? challengeSecondsLeft(challenge.expiresAt, now) : 0;
  const resendIn = challenge ? challengeSecondsLeft(challenge.resendAt, now) : 0;
  const expired = Boolean(challenge && expiresIn === 0);

  useEffect(() => {
    if (!challenge) return;
    const timer = window.setInterval(() => setNow(performance.now()), 1000);
    return () => window.clearInterval(timer);
  }, [challenge?.challengeId, challenge?.expiresAt, challenge?.resendAt]);

  useEffect(() => {
    if (expired) setCode('');
  }, [expired]);

  function restartSignIn() {
    setUsername('');
    setPassword('');
    setCode('');
    setChallenge(null);
    setMfaChallenge(null);
    setError('');
    setNotice('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || expired) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (mfaChallenge) {
        await verifyAdminMfa(mfaChallenge.token, code, 'totp');
        setMfaChallenge(null);
        setCode('');
        setPassword('');
        onSuccess();
      } else if (challenge) {
        await verifySignIn(challenge.challengeId, code);
        setChallenge(null);
        setCode('');
        setPassword('');
        onSuccess();
      } else {
        const result = await signIn(username, password);
        setPassword('');
        if ('challengeToken' in result) {
          setMfaChallenge({ token: result.challengeToken, expiresInSeconds: result.expiresInSeconds });
        } else if ('challengeId' in result) {
          if (!emailCode)
            throw new Error('Email verification is only available for shop-owner sign-in.');
          const active = startChallengeClock(result);
          setChallenge(active);
          setNow(performance.now());
        } else onSuccess();
      }
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Unable to complete sign-in.';
      setError(message);
      if (isChallengeFinished(caught) && challenge) {
        setChallenge({ ...challenge, expiresAt: performance.now() });
        setCode('');
      }
    } finally {
      setBusy(false);
    }
  }

  async function completeMfa(value: string, method: 'totp' | 'recovery') {
    if (!mfaChallenge || busy) return;
    setBusy(true);
    setError('');
    try {
      await verifyAdminMfa(mfaChallenge.token, value, method);
      setMfaChallenge(null);
      setCode('');
      setPassword('');
      onSuccess();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to verify Super Admin MFA.');
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    if (!challenge || busy || expired || resendIn > 0) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const timing = await resendSignInCode(challenge.challengeId);
      setChallenge(startChallengeClock({ challengeId: challenge.challengeId, ...timing }));
      setNow(performance.now());
      setNotice('A new sign-in code was sent.');
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Unable to resend sign-in code.';
      setError(message);
      if (isChallengeFinished(caught)) {
        setChallenge({ ...challenge, expiresAt: performance.now() });
        setCode('');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    mfaChallenge ? (
      <MfaChallengePanel
        expiresInSeconds={mfaChallenge.expiresInSeconds}
        submitting={busy}
        error={error}
        onVerifyTotp={(value) => completeMfa(value, 'totp')}
        onVerifyRecovery={(value) => completeMfa(value, 'recovery')}
        onCancel={restartSignIn}
      />
    ) :
    <form className="mt-5 space-y-3" onSubmit={submit}>
      {!challenge && (
        <>
          <label className="block text-sm">
            Username
            <input
              className="field mt-1"
              autoComplete="username"
              required
              maxLength={80}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          </label>
          <label className="block text-sm">
            Password
            <input
              className="field mt-1"
              type="password"
              autoComplete="current-password"
              required
              maxLength={128}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
        </>
      )}
      {challenge && !expired && (
        <label className="block text-sm">
          Email verification code
          <input
            className="field mt-1"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            maxLength={6}
            pattern="[0-9]{6}"
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </label>
      )}
      {challenge && !expired && (
        <div className="text-sm muted space-y-1">
          <p aria-live="off">Code valid for {formatDuration(expiresIn)}.</p>
          <p aria-live="off">
            {resendIn > 0
              ? `Resend available in ${formatDuration(resendIn)}.`
              : 'You can request another code now. Server limits still apply.'}
          </p>
        </div>
      )}
      {expired && (
        <p role="status" aria-live="polite" className="text-sm">
          This sign-in code has expired. Start again to receive a new code.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" aria-live="polite" className="text-sm text-forest">
          {notice}
        </p>
      )}
      {expired ? (
        <button type="button" className="primary w-full" disabled={busy} onClick={restartSignIn}>
          Start Sign-In Again
        </button>
      ) : (
        <button className="primary w-full" disabled={busy}>
          {busy ? 'Working…' : challenge ? 'Verify code' : 'Sign in'}
        </button>
      )}
      {challenge && !expired && (
        <button
          type="button"
          className="button w-full"
          disabled={busy || resendIn > 0}
          onClick={resend}
        >
          {resendIn > 0 ? `Resend code in ${formatDuration(resendIn)}` : 'Resend code'}
        </button>
      )}
    </form>
  );
}
