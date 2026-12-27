import { useState } from 'react';
import { signIn } from '../../services/adminApi';
export function LoginForm({ onSuccess }: { onSuccess: () => void }) {
  const [username, setUsername] = useState(''),
    [password, setPassword] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <form
      className="mt-5 space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          await signIn(username, password);
          setPassword('');
          onSuccess();
        } catch (e) {
          setError(e instanceof Error ? e.message : 'Sign in failed');
        } finally {
          setBusy(false);
        }
      }}
    >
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
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <button className="primary w-full" disabled={busy}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
