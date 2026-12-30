import { useState, type FormEvent } from 'react';
import { registerAccount } from '../../services/adminApi';

export function CreateAccountForm({ onBack }: { onBack: () => void }) {
  const [shopName, setShopName] = useState(''),
    [username, setUsername] = useState(''),
    [email, setEmail] = useState(''),
    [password, setPassword] = useState(''),
    [contactPhone, setContactPhone] = useState(''),
    [address, setAddress] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [submitted, setSubmitted] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await registerAccount({
        shopName,
        username,
        email,
        password,
        contactPhone,
        address,
      });
      setPassword('');
      setSubmitted(true);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Unable to submit registration request.',
      );
    } finally {
      setBusy(false);
    }
  }

  if (submitted) {
    return (
      <div className="mt-5 space-y-4">
        <p role="status" className="text-sm text-forest">
          Your account request has been submitted and is pending administrator approval. Once
          approved, sign in through the shop-owner workspace.
        </p>
        <button type="button" className="primary w-full" onClick={onBack}>
          Back to sign in
        </button>
      </div>
    );
  }

  return (
    <form className="mt-5 space-y-3" onSubmit={submit}>
      <label className="block text-sm">
        Shop name
        <input
          className="field mt-1"
          required
          minLength={2}
          maxLength={100}
          value={shopName}
          onChange={(e) => setShopName(e.target.value)}
        />
      </label>
      <label className="block text-sm">
        Username
        <input
          className="field mt-1"
          autoComplete="username"
          required
          minLength={3}
          maxLength={80}
          pattern="[a-zA-Z0-9_. -]+"
          title="Letters, numbers, spaces, dots, underscores, and hyphens only"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
      </label>
      <label className="block text-sm">
        Email
        <input
          className="field mt-1"
          type="email"
          autoComplete="email"
          required
          maxLength={254}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <label className="block text-sm">
        Password (min 12 characters)
        <input
          className="field mt-1"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          maxLength={128}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <label className="block text-sm">
        Contact phone
        <input
          className="field mt-1"
          type="tel"
          autoComplete="tel"
          required
          minLength={7}
          maxLength={30}
          value={contactPhone}
          onChange={(e) => setContactPhone(e.target.value)}
        />
      </label>
      <label className="block text-sm">
        Shop address
        <textarea
          className="field mt-1"
          required
          minLength={5}
          maxLength={300}
          rows={2}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <button className="primary w-full" disabled={busy}>
        {busy ? 'Submitting…' : 'Create account'}
      </button>
      <button type="button" className="button w-full" disabled={busy} onClick={onBack}>
        Back to sign in
      </button>
    </form>
  );
}

export function ForgotPasswordPanel({ onBack }: { onBack: () => void }) {
  return (
    <div className="mt-5 space-y-4">
      <p className="text-sm muted" role="status">
        Automated email password reset is not enabled on this private staging environment yet.
      </p>
      <p className="text-sm muted">
        Shop owners: contact your Super Admin or staging operator to reset access. Super Admins:
        use the trusted operator recovery procedure.
      </p>
      <button type="button" className="primary w-full" onClick={onBack}>
        Back to sign in
      </button>
    </div>
  );
}
