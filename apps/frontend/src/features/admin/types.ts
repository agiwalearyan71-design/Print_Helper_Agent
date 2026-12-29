export type ShopStatus = 'trial' | 'active' | 'suspended' | 'expired';
export interface Shop {
  id: string;
  name: string;
  code: string;
  owner: string;
  status: ShopStatus;
  trialDays: number;
  orders: number;
  storageBytes: number;
  accepting: boolean;
}
export interface Session {
  id: string;
  username: string;
  role: string;
  shop: string;
  device: string;
  ip: string;
  lastSeen: string;
}
export interface Device {
  id: string;
  shop: string;
  name: string;
  keyPrefix: string;
  status: 'active' | 'revoked';
  lastSeen: string | null;
  ip: string;
}
export interface StorageRow {
  shop: string;
  code: string;
  orders: number;
  activeFiles: number;
  failedFiles: number;
  bytes: number;
  sessions: number;
  devices: number;
}
export interface Subscription {
  id: string;
  shop: string;
  plan: string;
  status: string;
  starts: string;
  ends: string;
}
export interface Activity {
  id: string;
  time: string;
  actor: string;
  action: string;
  details: string;
  ip: string;
}
export interface DashboardData {
  summary: {
    totalShops: number;
    activeShops: number;
    activeTrials: number;
    suspended: number;
    orders30d: number;
    paidRevenuePaise: number;
  };
  shops: Shop[];
  sessions: Session[];
  devices: Device[];
  storage: StorageRow[];
  subscriptions: Subscription[];
  logs: Activity[];
  health: {
    databaseSize: string;
    objectStorage: string;
    uploaded: number;
    deleted: number;
    pending: number;
    failed: number;
    activeBytes: number;
  };
}
export type Section = 'shops' | 'sessions' | 'devices' | 'health' | 'subscriptions' | 'logs' | 'security';
export const sections: { id: Section; label: string; description: string }[] = [
  {
    id: 'shops',
    label: 'Shops & trials',
    description: 'Register cafes, manage access and track free trials.',
  },
  {
    id: 'sessions',
    label: 'Active sessions',
    description: 'Review signed-in users and their devices.',
  },
  { id: 'devices', label: 'Print devices', description: 'Monitor registered printing agents.' },
  {
    id: 'health',
    label: 'Storage & health',
    description: 'Monitor uploaded files, database and shop storage.',
  },
  { id: 'subscriptions', label: 'Subscriptions', description: 'Review cafe subscription history.' },
  { id: 'logs', label: 'Activity logs', description: 'Review administrative and security events.' },
  { id: 'security', label: 'Security', description: 'Manage Super Admin MFA and recovery codes.' },
];
