import { useState, type ReactNode } from 'react';
import {
  CircleUserRound,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  type LucideIcon,
} from 'lucide-react';
export interface DashboardNavigationItem<T extends string> {
  id: T;
  label: string;
  icon: LucideIcon;
}
interface DashboardShellProps<T extends string> {
  items: readonly DashboardNavigationItem<T>[];
  selected: T;
  onSelect: (id: T) => void;
  username: string;
  workspace?: 'admin' | 'shop';
  onRefresh: () => void;
  onLogout?: () => Promise<void>;
  children: ReactNode;
}
/** Shared responsive navigation shell; admin actions remain read-only in this increment. */
export function DashboardShell<T extends string>({
  items,
  selected,
  onSelect,
  username,
  workspace = 'admin',
  onRefresh,
  onLogout,
  children,
}: DashboardShellProps<T>) {
  const [collapsed, setCollapsed] = useState(false);
  const [logoutError, setLogoutError] = useState(''),
    [loggingOut, setLoggingOut] = useState(false);
  const CollapseIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const current = items.find((item) => item.id === selected);
  return (
    <div
      data-sidebar={collapsed ? 'collapsed' : 'expanded'}
      className={`min-h-screen lg:grid ${collapsed ? 'lg:grid-cols-[64px_minmax(0,1fr)]' : 'lg:grid-cols-[240px_minmax(0,1fr)]'}`}
    >
      <aside
        className={`flex flex-col gap-5 bg-forest px-3 py-4 text-sidebar-text lg:min-h-screen ${collapsed ? 'lg:px-2' : 'lg:px-4'}`}
      >
        <div
          className={`flex min-h-11 items-center gap-3 px-1 ${collapsed ? 'lg:justify-center lg:px-0' : ''}`}
        >
          <span className="grid size-10 shrink-0 place-items-center rounded-[11px] bg-mint font-heading text-lg font-extrabold text-forest">
            RN
          </span>
          <div className={collapsed ? 'lg:hidden' : ''}>
            <p className="font-heading text-base font-extrabold leading-tight text-white">
              RN Automation
            </p>
            <p className="mt-0.5 text-xs text-sidebar-muted">
              {workspace === 'admin' ? 'Super Admin' : 'Shop Owner'}
            </p>
          </div>
        </div>
        <nav
          aria-label={workspace === 'admin' ? 'Admin navigation' : 'Shop navigation'}
          className="flex flex-wrap gap-1.5 lg:flex-col"
        >
          <p
            className={`hidden px-2 pb-1 text-xs font-semibold uppercase tracking-wider text-sidebar-muted ${collapsed ? '' : 'lg:block'}`}
          >
            {workspace === 'admin' ? 'Platform' : 'Shop'}
          </p>
          {items.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-label={label}
              aria-current={selected === id ? 'page' : undefined}
              title={collapsed ? label : undefined}
              className={`sidebar-link flex min-h-10 items-center gap-2.5 rounded-control px-3 py-2.5 text-left text-sm font-medium hover:bg-sidebar-active ${collapsed ? 'lg:justify-center lg:px-1.5' : ''}`}
              onClick={() => onSelect(id)}
            >
              <Icon aria-hidden="true" className="size-[18px] shrink-0" strokeWidth={1.8} />
              <span className={collapsed ? 'lg:sr-only' : ''}>{label}</span>
            </button>
          ))}
        </nav>
        <div
          className={`mt-auto hidden items-center gap-2 border-t border-sidebar-active pt-4 lg:flex ${collapsed ? 'justify-center' : ''}`}
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-sidebar-active">
            <CircleUserRound aria-hidden="true" className="size-5 text-mint" />
          </span>
          <div className={`min-w-0 ${collapsed ? 'lg:hidden' : ''}`}>
            <p className="truncate text-xs font-semibold text-white">{username}</p>
            <p className="text-xs text-sidebar-muted">
              {workspace === 'admin' ? 'Platform administrator' : 'Shop owner'}
            </p>
          </div>
        </div>
      </aside>
      <div className="min-w-0">
        <header className="flex min-h-16 flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              className="button hidden size-10 shrink-0 !p-0 lg:inline-flex"
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((value) => !value)}
            >
              <CollapseIcon aria-hidden="true" className="size-5" strokeWidth={1.8} />
            </button>
            <div>
              <p className="text-xs text-muted">
                {workspace === 'admin' ? 'Administrator workspace' : 'Shop workspace'}
              </p>
              <p className="font-heading font-bold">{current?.label}</p>
            </div>
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-2">
            <span className="mr-1 hidden text-xs font-medium text-muted sm:block lg:hidden">
              {username}
            </span>
            <button type="button" className="button" onClick={onRefresh}>
              <RefreshCw aria-hidden="true" className="size-4" strokeWidth={1.8} />
              Refresh
            </button>
            <button
              type="button"
              className="button"
              disabled={!onLogout || loggingOut}
              onClick={async () => {
                if (!onLogout) return;
                setLoggingOut(true);
                setLogoutError('');
                try {
                  await onLogout();
                } catch {
                  setLogoutError('Logout failed. Retry.');
                } finally {
                  setLoggingOut(false);
                }
              }}
              title={!onLogout ? 'Logout disabled in preview' : 'Sign out'}
            >
              <LogOut aria-hidden="true" className="size-4" strokeWidth={1.8} />
              Logout
            </button>
            {logoutError && (
              <p role="alert" className="text-sm text-red-700">
                {logoutError}
              </p>
            )}
          </div>
        </header>
        <main className="mx-auto max-w-[1600px] space-y-4 p-4 sm:p-6">{children}</main>
      </div>
    </div>
  );
}
