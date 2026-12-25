import { useState, type ReactNode } from 'react';
import { LockedAction } from '../../components/DataTable';
import { adminMutation } from '../../services/adminApi';
export function MutationAction({
  children,
  path,
  body,
  onRefresh,
  confirmText,
}: {
  children: ReactNode;
  path: string;
  body?: unknown;
  onRefresh?: () => void;
  confirmText?: string;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  if (!onRefresh) return <LockedAction>{children}</LockedAction>;
  return (
    <span className="inline-flex flex-col">
      <button
        className="button !min-h-8 !px-2 !py-1.5 !text-xs"
        type="button"
        disabled={busy}
        onClick={async () => {
          if (confirmText && !window.confirm(confirmText)) return;
          setBusy(true);
          setError('');
          try {
            await adminMutation(path, body);
            onRefresh();
          } catch (e) {
            setError(e instanceof Error ? e.message : 'Change failed');
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Working…' : children}
      </button>
      {error && (
        <span role="alert" className="max-w-48 whitespace-normal text-xs text-red-700">
          {error}
        </span>
      )}
    </span>
  );
}
