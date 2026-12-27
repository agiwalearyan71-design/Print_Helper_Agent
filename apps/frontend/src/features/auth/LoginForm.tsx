import { useState } from 'react';
import { resendSignInCode, signIn, verifySignIn, type LoginChallenge } from '../../services/adminApi';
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
    [challenge, setChallenge] = useState<LoginChallenge | null>(null),
    [code, setCode] = useState('');
  return (
    <form
      className="mt-5 space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          if (challenge) {
            await verifySignIn(challenge.challengeId, code);
            setChallenge(null);
            setCode('');
            onSuccess();
          } else {
            const result = await signIn(username, password);
            setPassword('');
            if ('challengeId' in result) {
              if (!emailCode) throw new Error('Email verification is only available for shop-owner sign-in.');
              setChallenge(result);
            } else onSuccess();
          }
        } catch (e) {
          setError(e instanceof Error ? e.message : 'Sign in failed');
        } finally {
          setBusy(false);
        }
      }}
    >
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
              onChange={(e) => setUsername(e.target.value)}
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
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        </>
      )}
      {challenge && (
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
            onChange={(e) => setCode(e.target.value)}
          />
        </label>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <button className="primary w-full" disabled={busy}>
        {busy ? 'Working…' : challenge ? 'Verify code' : 'Sign in'}
      </button>
      {challenge && (
        <button
          type="button"
          className="button w-full"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError('');
            try {
              await resendSignInCode(challenge.challengeId);
              setError('A new code was sent.');
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Unable to resend code.');
            } finally {
              setBusy(false);
            }
          }}
        >
          Resend code
        </button>
      )}
    </form>
  );
}
