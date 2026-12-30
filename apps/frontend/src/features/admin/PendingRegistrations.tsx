import { useEffect, useState } from 'react';
import { DataTable } from '../../components/DataTable';
import {
  adminMutation,
  getPendingRegistrations,
  type PendingRegistration,
} from '../../services/adminApi';
import { formatDate } from './model';

export function PendingRegistrations({ onApproved }: { onApproved: () => void }) {
  const [items, setItems] = useState<PendingRegistration[]>([]),
    [loading, setLoading] = useState(true),
    [busyId, setBusyId] = useState(''),
    [error, setError] = useState(''),
    [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    getPendingRegistrations(controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) setItems(rows);
      })
      .catch((caught) => {
        if (!controller.signal.aborted)
          setError(
            caught instanceof Error ? caught.message : 'Unable to load pending account requests.',
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reloadKey]);

  async function act(id: string, action: 'approve' | 'reject') {
    setBusyId(id);
    setError('');
    try {
      await adminMutation(
        `/registrations/${encodeURIComponent(id)}/${action}`,
        action === 'reject' ? { reviewNote: '' } : undefined,
      );
      setReloadKey((k) => k + 1);
      if (action === 'approve') onApproved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : `Unable to ${action} request.`);
    } finally {
      setBusyId('');
    }
  }

  return (
    <section className="panel">
      <div className="flex items-center justify-between gap-2 p-4">
        <div>
          <h2 className="section-heading">Pending account requests</h2>
          <p className="muted text-xs mt-0.5">
            {loading
              ? 'Loading…'
              : `${items.length} pending ${items.length === 1 ? 'request' : 'requests'}`}
          </p>
        </div>
        <button
          type="button"
          className="button"
          disabled={loading || Boolean(busyId)}
          onClick={() => setReloadKey((k) => k + 1)}
        >
          Refresh requests
        </button>
      </div>
      {error && (
        <p role="alert" className="px-4 pb-3 text-sm text-red-700">
          {error}
        </p>
      )}
      <DataTable
        columns={['Shop', 'Username', 'Email', 'Phone', 'Requested', 'Actions']}
        rows={items.map((item) => ({
          key: item.id,
          cells: [
            item.shopName,
            item.username,
            item.email,
            item.contactPhone,
            formatDate(item.createdAt),
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="primary"
                disabled={Boolean(busyId)}
                onClick={() => void act(item.id, 'approve')}
              >
                {busyId === item.id ? 'Working…' : 'Approve'}
              </button>
              <button
                type="button"
                className="button"
                disabled={Boolean(busyId)}
                onClick={() => void act(item.id, 'reject')}
              >
                Reject
              </button>
            </div>,
          ],
        }))}
      />
    </section>
  );
}
