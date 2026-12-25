import type { Shop, ShopStatus } from './types';
export const PAGE_SIZE = 10;
export function filterShops(shops: Shop[], query: string, status: ShopStatus | ''): Shop[] {
  const q = query.trim().toLowerCase();
  return shops.filter(
    (s) =>
      (!status || s.status === status) &&
      (!q || [s.name, s.code, s.owner].some((x) => x.toLowerCase().includes(q))),
  );
}
export function pageOf<T>(rows: T[], requested: number, size = PAGE_SIZE) {
  const totalPages = Math.max(1, Math.ceil(rows.length / size));
  const page = Math.max(1, Math.min(totalPages, Math.trunc(requested) || 1));
  return { rows: rows.slice((page - 1) * size, page * size), page, totalPages, total: rows.length };
}
export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes,
    i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${Number(n.toFixed(i ? 1 : 0))} ${units[i]}`;
}
export function formatMoney(paise: number) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(paise / 100);
}
export function formatDate(value: string | null) {
  if (!value) return 'Never';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-IN');
}
