import { useState } from 'react';
import { Metric } from '../../components/DataTable';
import { sections, type DashboardData, type Section } from './types';
import { formatMoney } from './model';
import { Shops } from './Shops';
import { Sessions, Devices, Health, Subscriptions, Logs } from './OtherSections';
export function AdminDashboard({
  data,
  username,
  preview,
  onRefresh,
}: {
  data: DashboardData;
  username: string;
  preview: boolean;
  onRefresh: () => void;
}) {
  const [section, setSection] = useState<Section>('shops');
  const selected = sections.find((s) => s.id === section)!;
  const k = data.summary;
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[240px_1fr]">
      <aside className="bg-navy text-white p-5 lg:min-h-screen">
        <div className="flex items-center gap-3 pb-6 border-b border-white/15">
          <span className="grid place-items-center rounded-lg bg-accent text-navy font-black w-10 h-10">
            RN
          </span>
          <div>
            <div className="font-bold">RN Automation</div>
            <div className="text-xs text-slate-300">Super Admin</div>
          </div>
        </div>
        <nav aria-label="Admin navigation" className="mt-5 flex flex-wrap lg:flex-col gap-2">
          {sections.map((s) => (
            <button
              key={s.id}
              aria-current={section === s.id ? 'page' : undefined}
              className={`text-left rounded-lg text-sm px-3 py-2.5 ${section === s.id ? 'bg-white text-navy font-bold' : 'text-slate-200 hover:bg-white/10'}`}
              onClick={() => setSection(s.id)}
            >
              {s.label}
            </button>
          ))}
        </nav>
      </aside>
      <div className="min-w-0">
        <header className="bg-white border-b border-slate-200 px-5 sm:px-8 py-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs text-slate-500">Platform management</p>
            <p className="font-semibold">Administrator workspace</p>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-slate-600">{username}</span>
            <button className="button" onClick={onRefresh}>
              Refresh
            </button>
            <button
              className="button"
              disabled
              title="Logout will connect to the authentication backend"
            >
              Logout
            </button>
          </div>
        </header>
        <main className="p-4 sm:p-8 space-y-5">
          <div
            role="status"
            className="border border-amber-200 bg-amber-50 text-amber-900 text-sm rounded-lg px-4 py-3"
          >
            {preview
              ? 'Development preview — fictional sample data only. Administrative changes are disabled.'
              : 'Read-only view — administrative changes require backend integration.'}
          </div>
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">{selected.label}</h1>
            <p className="muted mt-1">{selected.description}</p>
          </div>
          {section === 'shops' && (
            <div className="grid grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6 gap-3">
              {Object.entries({
                'Total shops': k.totalShops,
                'Active shops': k.activeShops,
                'Active trials': k.activeTrials,
                Suspended: k.suspended,
                'Orders (30d)': k.orders30d,
                'Paid revenue': formatMoney(k.paidRevenuePaise),
              }).map(([label, value]) => (
                <Metric key={label} label={label} value={value} />
              ))}
            </div>
          )}
          {section === 'shops' && <Shops shops={data.shops} />}
          {section === 'sessions' && <Sessions data={data} />}
          {section === 'devices' && <Devices data={data} />}
          {section === 'health' && <Health data={data} />}
          {section === 'subscriptions' && <Subscriptions data={data} />}
          {section === 'logs' && <Logs data={data} />}
        </main>
      </div>
    </div>
  );
}
