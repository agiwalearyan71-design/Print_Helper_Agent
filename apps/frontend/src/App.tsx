import { useEffect, useState } from 'react';
import { AdminDashboard } from './features/admin/AdminDashboard';
import type { DashboardData } from './features/admin/types';
import { ApiError, getAdmin, getDashboard, signOut } from './services/adminApi';
import { CustomerPortal } from './features/customer/CustomerPortal';
import { OwnerApp } from './features/shop/OwnerApp';
import { LoginForm } from './features/auth/LoginForm';
import { CreateAccountForm, ForgotPasswordPanel } from './features/auth/AccountActions';
type State =
  | { kind: 'loading' }
  | { kind: 'denied' | 'error'; message: string; status?: number }
  | { kind: 'ready'; data: DashboardData; username: string; preview: boolean };
export default function App() {
  if (window.location.pathname === '/print' || window.location.pathname === '/print/')
    return <CustomerPortal />;
  return window.location.pathname === '/shop' || window.location.pathname === '/shop/' ? (
    <OwnerApp />
  ) : (
    <AdminApp />
  );
}
function AdminApp() {
  const [state, setState] = useState<State>({ kind: 'loading' }),
    [count, setCount] = useState(0),
    [logoutError, setLogoutError] = useState(''),
    [authView, setAuthView] = useState<'login' | 'register' | 'forgot'>('login');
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
            status: error instanceof ApiError ? error.status : undefined,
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
        onLogout={
          state.preview
            ? undefined
            : async () => {
                await signOut();
                setCount((c) => c + 1);
              }
        }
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
        {state.kind === 'denied' && state.status === 401 && (
          authView === 'register' ? (
            <CreateAccountForm onBack={() => setAuthView('login')} />
          ) : authView === 'forgot' ? (
            <ForgotPasswordPanel onBack={() => setAuthView('login')} />
          ) : (
            <>
              <LoginForm onSuccess={() => setCount((c) => c + 1)} />
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="button flex-1"
                  onClick={() => setAuthView('register')}
                >
                  Create new account
                </button>
                <button
                  type="button"
                  className="button flex-1"
                  onClick={() => setAuthView('forgot')}
                >
                  Forgot password
                </button>
              </div>
            </>
          )
        )}
        {state.kind !== 'loading' && state.status !== 401 && (
          <button
            className="button mt-5 mr-2"
            onClick={async () => {
              try {
                await signOut();
                setLogoutError('');
                setCount((c) => c + 1);
              } catch {
                setLogoutError('Logout failed. Retry.');
              }
            }}
          >
            Sign out
          </button>
        )}
        {logoutError && (
          <p role="alert" className="text-red-700">
            {logoutError}
          </p>
        )}
        {state.kind !== 'loading' && (
          <button className="primary mt-5" onClick={() => setCount((c) => c + 1)}>
            Retry
          </button>
        )}
      </section>
    </main>
  );
}
