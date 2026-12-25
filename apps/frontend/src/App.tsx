import { useEffect, useState } from 'react';
import { AdminDashboard } from './features/admin/AdminDashboard';
import type { DashboardData } from './features/admin/types';
import { ApiError, getAdmin, getDashboard } from './services/adminApi';
type State =
  | { kind: 'loading' }
  | { kind: 'denied' | 'error'; message: string }
  | { kind: 'ready'; data: DashboardData; username: string; preview: boolean };
export default function App() {
  const [state, setState] = useState<State>({ kind: 'loading' }),
    [count, setCount] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let live = true;
    setState({ kind: 'loading' });
    async function load() {
      try {
        if (import.meta.env.DEV && import.meta.env.VITE_ADMIN_PREVIEW === 'true') {
          const { sample } = await import('./features/admin/fixtures');
          if (live)
            setState({
              kind: 'ready',
              data: sample,
              username: 'Preview administrator',
              preview: true,
            });
          return;
        }
        const admin = await getAdmin(controller.signal);
        const data = await getDashboard(controller.signal);
        if (live) setState({ kind: 'ready', data, username: admin.username, preview: false });
      } catch (error) {
        if (live)
          setState({
            kind:
              error instanceof ApiError && [401, 403].includes(error.status) ? 'denied' : 'error',
            message:
              error instanceof ApiError
                ? error.message
                : 'Administrator API unavailable. No data has been loaded.',
          });
      }
    }
    void load();
    return () => {
      live = false;
      controller.abort();
    };
  }, [count]);
  if (state.kind === 'ready')
    return (
      <AdminDashboard
        data={state.data}
        username={state.username}
        preview={state.preview}
        onRefresh={() => setCount((c) => c + 1)}
      />
    );
  return (
    <main className="min-h-screen grid place-items-center p-4">
      <section className="panel max-w-md w-full p-8">
        <div className="flex items-center gap-2 font-heading font-extrabold text-forest">
          <span className="grid size-9 place-items-center rounded-control bg-mint">RN</span>RN
          Automation
        </div>
        <h1 className="mt-4 text-2xl font-extrabold">
          {state.kind === 'loading'
            ? 'Checking access'
            : state.kind === 'denied'
              ? 'Access restricted'
              : 'Admin service unavailable'}
        </h1>
        <p className="muted mt-3" role="status">
          {state.kind === 'loading' ? 'Verifying the server session…' : state.message}
        </p>
        {state.kind !== 'loading' && (
          <button className="primary mt-5" onClick={() => setCount((c) => c + 1)}>
            Retry
          </button>
        )}
      </section>
    </main>
  );
}
