import { useState } from 'react';
import { DataTable, Metric, Status, LockedAction, Pagination } from '../../components/DataTable';
import { MutationAction } from './MutationAction';
import { formatBytes, formatDate, pageOf } from './model';
import type { DashboardData } from './types';
export function Sessions({ data, onRefresh }: { data: DashboardData; onRefresh?: () => void }) {
  return (
    <section className="panel">
      <div className="px-4 py-3">
        <h2 className="section-heading">Signed-in users</h2>
      </div>
      <DataTable
        columns={['User', 'Role', 'Shop', 'Device', 'IP', 'Last seen', 'Action']}
        rows={data.sessions.map((s) => ({
          key: s.id,
          cells: [
            s.username,
            s.role,
            s.shop,
            s.device,
            s.ip,
            formatDate(s.lastSeen),
            <MutationAction
              path={`/sessions/${s.id}/revoke`}
              onRefresh={onRefresh}
              confirmText="Revoke this session?"
            >
              Revoke
            </MutationAction>,
          ],
        }))}
      />
    </section>
  );
}
export function Devices({ data, onRefresh }: { data: DashboardData; onRefresh?: () => void }) {
  return (
    <section className="panel">
      <div className="px-4 py-3">
        <h2 className="section-heading">Registered devices</h2>
      </div>
      <DataTable
        columns={['Shop', 'Device', 'Key prefix', 'Status', 'Last online', 'IP', 'Action']}
        rows={data.devices.map((d) => ({
          key: d.id,
          cells: [
            d.shop,
            d.name,
            d.keyPrefix,
            <Status value={d.status} />,
            formatDate(d.lastSeen),
            d.ip,
            <MutationAction
              path={`/devices/${d.id}/action`}
              body={{ action: d.status === 'active' ? 'revoke' : 'reactivate' }}
              onRefresh={onRefresh}
              confirmText={`Change device status for ${d.name}?`}
            >
              {d.status === 'active' ? 'Revoke' : 'Reactivate'}
            </MutationAction>,
          ],
        }))}
      />
    </section>
  );
}
export function Health({ data }: { data: DashboardData }) {
  const h = data.health;
  return (
    <div className="space-y-5">
      <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {Object.entries({
          'Database size': h.databaseSize,
          'Object storage': h.objectStorage,
          'Uploaded files': h.uploaded,
          'Deleted files': h.deleted,
          'Pending files': h.pending,
          'Failed files': h.failed,
          'Active storage': formatBytes(h.activeBytes),
        }).map(([label, value]) => (
          <Metric key={label} label={label} value={value} />
        ))}
      </div>
      <section className="panel">
        <div className="flex items-center justify-between p-4 gap-2">
          <h2 className="section-heading">Shop-wise storage usage</h2>
          <LockedAction>Run PDF cleanup</LockedAction>
        </div>
        <DataTable
          columns={[
            'Shop',
            'Code',
            'Orders',
            'Active files',
            'Failed files',
            'Storage',
            'Sessions',
            'Devices',
          ]}
          rows={data.storage.map((s) => ({
            key: s.code,
            cells: [
              s.shop,
              s.code,
              s.orders,
              s.activeFiles,
              s.failedFiles,
              formatBytes(s.bytes),
              s.sessions,
              s.devices,
            ],
          }))}
        />
      </section>
    </div>
  );
}
export function Subscriptions({ data }: { data: DashboardData }) {
  return (
    <section className="panel">
      <DataTable
        columns={['Shop', 'Plan', 'Status', 'Starts', 'Ends']}
        rows={data.subscriptions.map((s) => ({
          key: s.id,
          cells: [s.shop, s.plan, <Status value={s.status} />, s.starts, s.ends],
        }))}
      />
    </section>
  );
}
export function Logs({ data }: { data: DashboardData }) {
  const [page, setPage] = useState(1);
  const result = pageOf(data.logs, page);
  return (
    <section className="panel">
      <DataTable
        columns={['Time', 'Actor', 'Action', 'Details', 'IP']}
        rows={result.rows.map((l) => ({
          key: l.id,
          cells: [formatDate(l.time), l.actor, l.action, l.details, l.ip],
        }))}
      />
      <Pagination
        page={result.page}
        totalPages={result.totalPages}
        total={result.total}
        onChange={setPage}
      />
    </section>
  );
}
