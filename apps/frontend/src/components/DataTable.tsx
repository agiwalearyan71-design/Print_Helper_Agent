import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight, type LucideIcon } from 'lucide-react';
export function DataTable({
  columns,
  rows,
  empty = 'No records found.',
}: {
  columns: string[];
  rows: { key: string; cells: ReactNode[] }[];
  empty?: string;
}) {
  return (
    <div className="min-w-0 overflow-x-auto" role="region" aria-label="Data table" tabIndex={0}>
      <table className="w-full text-left">
        <thead className="border-y border-line bg-subtle">
          <tr>
            {columns.map((c) => (
              <th
                className="whitespace-nowrap px-3 py-3 text-[13px] font-semibold text-muted"
                key={c}
                scope="col"
              >
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((r) => (
              <tr key={r.key} className="last:[&>td]:border-b-0 hover:bg-subtle">
                {r.cells.map((c, i) => (
                  <td key={i} className="table-cell">
                    {c}
                  </td>
                ))}
              </tr>
            ))
          ) : (
            <tr>
              <td className="muted p-8 text-center" colSpan={columns.length}>
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
const tones = {
  success: 'bg-success-soft text-success',
  info: 'bg-info-soft text-info',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
  neutral: 'bg-subtle text-muted',
} as const;
export type StatusTone = keyof typeof tones;
export function getStatusTone(value: string): StatusTone {
  const normalized = value.trim().toLowerCase();
  if (['active', 'open', 'completed', 'paid', 'online', 'ready'].includes(normalized))
    return 'success';
  if (['processing', 'printing', 'in progress'].includes(normalized)) return 'info';
  if (['trial', 'pending', 'queued', 'paused', 'waiting'].includes(normalized)) return 'warning';
  if (
    ['suspended', 'expired', 'revoked', 'failed', 'rejected', 'offline', 'unpaid'].includes(
      normalized,
    )
  )
    return 'danger';
  return 'neutral';
}
export function Status({ value }: { value: string }) {
  const tone = getStatusTone(value);
  return (
    <span
      data-tone={tone}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs font-semibold capitalize ${tones[tone]}`}
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      {value}
    </span>
  );
}
export function Metric({
  label,
  value,
  icon: Icon,
  compact = false,
}: {
  label: string;
  value: string | number;
  icon?: LucideIcon;
  compact?: boolean;
}) {
  return (
    <div className={`min-w-0 p-3.5 ${compact ? 'bg-surface' : 'panel'}`}>
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted">
        {Icon && (
          <Icon aria-hidden="true" className="size-4 shrink-0 text-primary" strokeWidth={1.8} />
        )}
        <span>{label}</span>
      </div>
      <div className="metric-value mt-2">{value}</div>
    </div>
  );
}
export function LockedAction({ children }: { children: ReactNode }) {
  return (
    <button
      type="button"
      disabled
      title="Requires authenticated backend integration"
      className="button !min-h-8 !px-2 !py-1.5 !text-xs"
    >
      {children}
    </button>
  );
}
export function Pagination({
  page,
  totalPages,
  total,
  onChange,
}: {
  page: number;
  totalPages: number;
  total: number;
  onChange: (page: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line p-3.5">
      <span className="text-xs text-muted">
        {total} records · Page {page} of {totalPages}
      </span>
      <div className="flex gap-2">
        <button
          type="button"
          className="button"
          disabled={page === 1}
          onClick={() => onChange(page - 1)}
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
          Previous
        </button>
        <button
          type="button"
          className="button"
          disabled={page === totalPages}
          onClick={() => onChange(page + 1)}
        >
          Next
          <ChevronRight aria-hidden="true" className="size-4" />
        </button>
      </div>
    </div>
  );
}
