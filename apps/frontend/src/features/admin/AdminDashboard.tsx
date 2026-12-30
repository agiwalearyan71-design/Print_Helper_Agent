import { useState } from 'react';
import {
  Activity,
  CalendarClock,
  CircleCheck,
  CirclePause,
  ClipboardList,
  Database,
  IndianRupee,
  Info,
  Printer,
  Store,
  UsersRound,
  WalletCards,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import { DashboardShell, type DashboardNavigationItem } from '../../components/DashboardShell';
import { Metric } from '../../components/DataTable';
import { sections, type DashboardData, type Section } from './types';
import { formatMoney } from './model';
import { Shops } from './Shops';
import { PendingRegistrations } from './PendingRegistrations';
import { Sessions, Devices, Health, Subscriptions, Logs } from './OtherSections';
import { SuperAdminMfaSettings } from './SuperAdminMfaSettings';
const sectionIcons: Record<Section, LucideIcon> = {
  shops: Store,
  sessions: UsersRound,
  devices: Printer,
  health: Database,
  subscriptions: WalletCards,
  logs: Activity,
  security: ShieldCheck,
};
const navigation: DashboardNavigationItem<Section>[] = sections.map(({ id, label }) => ({
  id,
  label,
  icon: sectionIcons[id],
}));
export function AdminDashboard({
  data,
  username,
  preview,
  onRefresh,
  onLogout,
}: {
  data: DashboardData;
  username: string;
  preview: boolean;
  onRefresh: () => void;
  onLogout?: () => Promise<void>;
}) {
  const [section, setSection] = useState<Section>('shops');
  const selected = sections.find((s) => s.id === section)!;
  const k = data.summary;
  const metrics = [
    { label: 'Total shops', value: k.totalShops, icon: Store },
    { label: 'Active shops', value: k.activeShops, icon: CircleCheck },
    { label: 'Active trials', value: k.activeTrials, icon: CalendarClock },
    { label: 'Suspended', value: k.suspended, icon: CirclePause },
    { label: 'Orders (30d)', value: k.orders30d, icon: ClipboardList },
    { label: 'Paid revenue', value: formatMoney(k.paidRevenuePaise), icon: IndianRupee },
  ];
  return (
    <DashboardShell
      items={navigation}
      selected={section}
      onSelect={setSection}
      username={username}
      onRefresh={onRefresh}
      onLogout={onLogout}
    >
      <div
        role="status"
        className="flex items-start gap-2 rounded-control border border-line bg-info-soft px-3 py-2.5 text-xs leading-relaxed text-info"
      >
        <Info aria-hidden="true" className="mt-px size-4 shrink-0" />
        <span>
          {preview
            ? 'Development preview — fictional sample data only. Administrative changes are disabled.'
            : 'Live administrator data · Changes are recorded in the activity log.'}
        </span>
      </div>
      <div>
        <h1 className="font-heading text-[28px] font-extrabold leading-tight tracking-tight">
          {selected.label}
        </h1>
        <p className="muted mt-1">{selected.description}</p>
      </div>
      {section === 'shops' && (
        <div className="grid min-w-0 grid-cols-2 gap-px overflow-hidden rounded-panel border border-line bg-line shadow-panel sm:grid-cols-3 xl:grid-cols-6">
          {metrics.map(({ label, value, icon }) => (
            <Metric key={label} label={label} value={value} icon={icon} compact />
          ))}
        </div>
      )}
      {section === 'shops' && !preview && <PendingRegistrations onApproved={onRefresh} />}
      {section === 'shops' && (
        <Shops shops={data.shops} onRefresh={preview ? undefined : onRefresh} />
      )}
      {section === 'sessions' && (
        <Sessions data={data} onRefresh={preview ? undefined : onRefresh} />
      )}
      {section === 'devices' && <Devices data={data} onRefresh={preview ? undefined : onRefresh} />}
      {section === 'health' && <Health data={data} />}
      {section === 'subscriptions' && <Subscriptions data={data} />}
      {section === 'logs' && <Logs data={data} />}
      {section === 'security' && !preview && <SuperAdminMfaSettings />}
    </DashboardShell>
  );
}
