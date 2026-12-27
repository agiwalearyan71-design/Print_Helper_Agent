import { useState } from 'react';
import { Search } from 'lucide-react';
import { DataTable, Status, LockedAction, Pagination } from '../../components/DataTable';
import { formatBytes, filterShops, pageOf } from './model';
import { adminMutation } from '../../services/adminApi';
import { MutationAction } from './MutationAction';
import type { Shop, ShopStatus } from './types';
export function Shops({ shops, onRefresh }: { shops: Shop[]; onRefresh?: () => void }) {
  const [query, setQuery] = useState(''),
    [status, setStatus] = useState<ShopStatus | ''>(''),
    [page, setPage] = useState(1);
  const [name, setName] = useState(''),
    [username, setUsername] = useState(''),
    [password, setPassword] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const result = pageOf(filterShops(shops, query, status), page);
  return (
    <div className="space-y-4">
      <section className="panel p-4">
        <h2 className="section-heading">Register new shop</h2>
        <p className="muted mt-1">
          10-day free trial{!onRefresh && ' · Registration disabled in preview.'}
        </p>
        <form
          className="mt-3 grid gap-3 items-end sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_auto]"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!onRefresh) return;
            setBusy(true);
            setError('');
            try {
              await adminMutation('/shops', { name, username, password });
              setPassword('');
              onRefresh();
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Registration failed');
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="text-sm">
            Shop name
            <input
              className="field mt-1"
              placeholder="Shop name"
              required
              minLength={2}
              maxLength={100}
              disabled={!onRefresh || busy}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="text-sm">
            Owner username
            <input
              className="field mt-1"
              placeholder="Owner username"
              required
              minLength={3}
              maxLength={80}
              disabled={!onRefresh || busy}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>
          {onRefresh && (
            <label className="text-sm">
              Initial owner password
              <input
                className="field mt-1"
                type="password"
                autoComplete="new-password"
                required
                minLength={12}
                maxLength={128}
                disabled={busy}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
          )}
          {onRefresh ? (
            <button className="primary" disabled={busy}>
              {busy ? 'Creating…' : 'Create shop'}
            </button>
          ) : (
            <LockedAction>Create shop</LockedAction>
          )}
          {error && (
            <p role="alert" className="text-red-700 sm:col-span-2">
              {error}
            </p>
          )}
        </form>
      </section>
      <section className="panel">
        <div className="flex items-center justify-between gap-2 px-4 py-3">
          <h2 className="section-heading">Registered shops</h2>
          <span className="text-xs text-muted">{result.total} shops</span>
        </div>
        <div className="flex flex-wrap gap-3 px-4 pb-3 items-center">
          <label className="relative flex-1 min-w-[160px]">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-3.5 size-4 text-muted"
            />
            <span className="sr-only">Search shops</span>
            <input
              className="field pl-9"
              placeholder="Search shop, code or owner"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <label>
            <span className="sr-only">Filter status</span>
            <select
              className="field"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as ShopStatus | '');
                setPage(1);
              }}
            >
              {['', 'active', 'trial', 'suspended', 'expired'].map((s) => (
                <option value={s} key={s}>
                  {s || 'All statuses'}
                </option>
              ))}
            </select>
          </label>
        </div>
        <DataTable
          columns={[
            'Shop',
            'Code',
            'Owner',
            'Status / trial',
            'Orders',
            'Storage',
            'Accepting',
            'Actions',
          ]}
          rows={result.rows.map((s) => ({
            key: s.id,
            cells: [
              <strong>{s.name}</strong>,
              <code>{s.code}</code>,
              s.owner,
              <div>
                <Status value={s.status} />
                {s.status === 'trial' && <p className="muted">{s.trialDays} days left</p>}
              </div>,
              s.orders,
              formatBytes(s.storageBytes),
              <Status value={s.accepting ? 'open' : 'paused'} />,
              <div className="flex flex-wrap gap-1.5 max-w-[340px]">
                <MutationAction
                  path={`/shops/${s.id}/action`}
                  body={{ action: 'activate' }}
                  onRefresh={onRefresh}
                  confirmText={`Apply this change to ${s.name}?`}
                >
                  Activate
                </MutationAction>
                <MutationAction
                  path={`/shops/${s.id}/action`}
                  body={{ action: 'extend_trial' }}
                  onRefresh={onRefresh}
                  confirmText={`Apply this change to ${s.name}?`}
                >
                  +10d trial
                </MutationAction>
                <LockedAction>Renew</LockedAction>
                <MutationAction
                  path={`/shops/${s.id}/action`}
                  body={{ action: s.accepting ? 'pause_orders' : 'resume_orders' }}
                  onRefresh={onRefresh}
                  confirmText={`Apply this change to ${s.name}?`}
                >
                  {s.accepting ? 'Pause' : 'Resume'}
                </MutationAction>
                <LockedAction>Reset password</LockedAction>
                <MutationAction
                  path={`/shops/${s.id}/action`}
                  body={{ action: 'suspend' }}
                  onRefresh={onRefresh}
                  confirmText={`Apply this change to ${s.name}?`}
                >
                  Suspend
                </MutationAction>
                <MutationAction
                  path={`/shops/${s.id}/action`}
                  body={{ action: 'logout_all' }}
                  onRefresh={onRefresh}
                  confirmText={`Apply this change to ${s.name}?`}
                >
                  Logout all
                </MutationAction>
              </div>,
            ],
          }))}
        />
        <Pagination
          page={result.page}
          totalPages={result.totalPages}
          total={result.total}
          onChange={setPage}
        />
      </section>
    </div>
  );
}
