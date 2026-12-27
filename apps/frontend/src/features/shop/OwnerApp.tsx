import { useEffect, useState } from 'react';
import { Store, ClipboardList, Printer, WalletCards } from 'lucide-react';
import { DashboardShell } from '../../components/DashboardShell';
import { DataTable, Metric, Status } from '../../components/DataTable';
import { formatDate, formatMoney } from '../admin/model';
import { ApiError, signOut } from '../../services/adminApi';
import { DeviceEnrollment } from './DeviceEnrollment';
import { LoginForm } from '../auth/LoginForm';
import { ownerDashboard, ownerSession, setAccepting, type OwnerData } from './service';
type Section = 'overview' | 'orders' | 'printers' | 'subscriptions';
const nav = [
  { id: 'overview', label: 'Overview', icon: Store },
  { id: 'orders', label: 'Orders', icon: ClipboardList },
  { id: 'printers', label: 'Printers', icon: Printer },
  { id: 'subscriptions', label: 'Subscription', icon: WalletCards },
] as const;
type State =
  | { kind: 'loading' }
  | { kind: 'error'; status?: number; message: string }
  | { kind: 'ready'; username: string; data: OwnerData };
export function OwnerApp() {
  const [state, setState] = useState<State>({ kind: 'loading' }),
    [refresh, setRefresh] = useState(0),
    [section, setSection] = useState<Section>('overview'),
    [actionError, setActionError] = useState(''),
    [busy, setBusy] = useState(false);
  const reload = () => setRefresh((n) => n + 1);
  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: 'loading' });
    async function load() {
      try {
        const user = await ownerSession(controller.signal);
        if (user.role !== 'cafe_owner') throw new ApiError(403, 'Shop-owner access required.');
        const data = await ownerDashboard(controller.signal);
        if (!controller.signal.aborted) setState({ kind: 'ready', data, username: user.username });
      } catch (e) {
        if (!controller.signal.aborted)
          setState({
            kind: 'error',
            status: e instanceof ApiError ? e.status : undefined,
            message: e instanceof Error ? e.message : 'Shop service unavailable.',
          });
      }
    }
    void load();
    return () => controller.abort();
  }, [refresh]);
  if (state.kind !== 'ready')
    return (
      <main className="min-h-screen grid place-items-center p-4">
        <section className="panel max-w-md w-full p-8">
          <p className="text-sm font-bold text-forest">RN Automation · Shop owner</p>
          <h1 className="mt-3 text-2xl">
            {state.kind === 'loading' ? 'Checking access' : 'Shop sign-in'}
          </h1>
          <p className="muted mt-2">{state.kind === 'loading' ? 'Loading…' : state.message}</p>
          {state.kind === 'error' && state.status === 401 && <LoginForm onSuccess={reload} emailCode />}
          {state.kind === 'error' && (
            <div className="flex gap-2 mt-4">
              <button onClick={reload} className="button">
                Retry
              </button>
              <a href="/" className="button">
                Admin workspace
              </a>
              <button
                className="button"
                onClick={async () => {
                  try {
                    await signOut();
                    reload();
                  } catch {
                    setActionError('Sign out failed.');
                  }
                }}
              >
                Sign out
              </button>
            </div>
          )}
          {actionError && (
            <p role="alert" className="text-red-700">
              {actionError}
            </p>
          )}
        </section>
      </main>
    );
  const d = state.data;
  return (
    <DashboardShell
      workspace="shop"
      items={nav}
      selected={section}
      onSelect={setSection}
      username={state.username}
      onRefresh={reload}
      onLogout={async () => {
        await signOut();
        reload();
      }}
    >
      <div>
        <h1 className="text-2xl">{d.shop.name}</h1>
        <p className="muted">
          {d.shop.code} · {nav.find((n) => n.id === section)?.label}
        </p>
      </div>
      {section === 'overview' && (
        <>
          <div className="grid sm:grid-cols-3 gap-3">
            <Metric label="Total orders" value={d.summary.orders} />
            <Metric
              label="Paid revenue (all time)"
              value={formatMoney(d.summary.paidRevenuePaise)}
            />
            <Metric label="Registered printers" value={d.devices.length} />
          </div>
          <section className="panel p-4">
            <h2 className="section-heading">Customer print page</h2>
            <p className="muted mt-1">
              Customers can prepare a local PDF preview. Submission and payment are not enabled yet.
            </p>
            <a
              className="button mt-3"
              href={`/print?shop=${encodeURIComponent(d.shop.code)}`}
              target="_blank"
              rel="noreferrer"
            >
              Open customer page
            </a>
          </section>
          <section className="panel p-4">
            <h2 className="section-heading">Shop availability</h2>
            <div className="flex gap-3 items-center mt-3">
              <Status value={d.shop.status} />
              <Status value={d.shop.accepting ? 'open' : 'paused'} />
              <button
                className="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setActionError('');
                  try {
                    await setAccepting(!d.shop.accepting);
                    reload();
                  } catch (e) {
                    setActionError(e instanceof Error ? e.message : 'Update failed.');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {d.shop.accepting ? 'Pause orders' : 'Resume orders'}
              </button>
            </div>
            {actionError && (
              <p role="alert" className="text-red-700 mt-2">
                {actionError}
              </p>
            )}
            {d.shop.status === 'trial' && (
              <p className="muted mt-3">Trial ends {formatDate(d.shop.trialEndsAt)}</p>
            )}
          </section>
        </>
      )}
      {section === 'orders' && (
        <section className="panel">
          <h2 className="section-heading p-4">Recent orders</h2>
          <DataTable
            columns={['Order ID', 'Created', 'Amount', 'Payment', 'Status']}
            rows={d.orders.map((o) => ({
              key: o.id,
              cells: [
                o.id,
                formatDate(o.createdAt),
                formatMoney(o.amountPaise),
                <Status value={o.paidAt ? 'paid' : 'pending'} />,
                <Status value={o.status} />,
              ],
            }))}
          />
        </section>
      )}
      {section === 'printers' && (
        <div className="space-y-4">
          <DeviceEnrollment onRefresh={reload} />
          <section className="panel">
            <h2 className="section-heading p-4">Registered printing agents</h2>
            <p className="muted px-4 pb-3">
              Hardware installation and print routing are not connected yet.
            </p>
            <DataTable
              columns={['Name', 'Access', 'Connection', 'Last seen']}
              rows={d.devices.map((p) => ({
                key: p.id,
                cells: [
                  p.name,
                  <Status value={p.status} />,
                  p.status === 'active' &&
                  p.lastSeen &&
                  Date.now() - new Date(p.lastSeen).getTime() < 90_000
                    ? 'Online'
                    : 'Offline',
                  formatDate(p.lastSeen),
                ],
              }))}
            />
          </section>
        </div>
      )}
      {section === 'subscriptions' && (
        <section className="panel">
          <h2 className="section-heading p-4">Subscription history</h2>
          <DataTable
            columns={['Plan', 'Status', 'Starts', 'Ends']}
            rows={d.subscriptions.map((s) => ({
              key: s.id,
              cells: [
                s.plan,
                <Status value={s.status} />,
                formatDate(s.startsAt),
                formatDate(s.endsAt),
              ],
            }))}
          />
        </section>
      )}
    </DashboardShell>
  );
}
