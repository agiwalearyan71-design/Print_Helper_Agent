import { useState } from 'react';
import { DataTable, Status, LockedAction, Pagination } from '../../components/DataTable';
import { formatBytes, filterShops, pageOf } from './model';
import type { Shop, ShopStatus } from './types';
export function Shops({ shops }: { shops: Shop[] }) {
  const [query, setQuery] = useState(''),
    [status, setStatus] = useState<ShopStatus | ''>(''),
    [page, setPage] = useState(1);
  const result = pageOf(filterShops(shops, query, status), page);
  return (
    <div className="space-y-5">
      <section className="panel p-5">
        <h2 className="font-semibold text-lg">Register new shop</h2>
        <p className="muted mt-1">
          10-day free trial · Registration will be available after backend integration.
        </p>
        <div className="mt-4 grid sm:grid-cols-[1fr_1fr_auto] gap-3 items-end">
          <label className="text-sm">
            Shop name
            <input className="field mt-1" placeholder="Shop name" disabled />
          </label>
          <label className="text-sm">
            Owner username
            <input className="field mt-1" placeholder="Owner username" disabled />
          </label>
          <LockedAction>Create shop</LockedAction>
        </div>
      </section>
      <section className="panel">
        <div className="flex flex-wrap gap-3 p-4 items-center">
          <label className="flex-1 min-w-[160px]">
            <span className="sr-only">Search shops</span>
            <input
              className="field"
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
                <LockedAction>Activate</LockedAction>
                <LockedAction>+10d trial</LockedAction>
                <LockedAction>Renew</LockedAction>
                <LockedAction>{s.accepting ? 'Pause' : 'Resume'}</LockedAction>
                <LockedAction>Reset password</LockedAction>
                <LockedAction>Suspend</LockedAction>
                <LockedAction>Logout all</LockedAction>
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
