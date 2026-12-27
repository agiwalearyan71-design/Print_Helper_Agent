import { useState } from 'react';
import { registerDevice } from './service';
export function DeviceEnrollment({ onRefresh }: { onRefresh: () => void }) {
  const [name, setName] = useState(''),
    [key, setKey] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  return (
    <section className="panel p-4">
      <h2 className="section-heading">Register printing agent</h2>
      <p className="muted mt-1">
        Register a device to test connectivity. Physical printing is not enabled.
      </p>
      {key ? (
        <div className="mt-3">
          <p className="font-bold">Copy this agent key now. It will not be shown again.</p>
          <input
            aria-label="Agent key"
            className="field mt-2 font-mono"
            readOnly
            value={key}
            onFocus={(e) => e.target.select()}
          />
          <p className="muted mt-2">Keep this private, like a password.</p>
          <button
            className="button mt-3"
            onClick={() => {
              setKey('');
              onRefresh();
            }}
          >
            Done — refresh devices
          </button>
        </div>
      ) : (
        <form
          className="mt-3 flex items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            try {
              const d = await registerDevice(name);
              setKey(d.key);
              setName('');
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Registration failed.');
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="flex-1">
            Device name
            <input
              className="field mt-1"
              required
              minLength={2}
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <button className="primary" disabled={busy}>
            Register device
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
    </section>
  );
}
