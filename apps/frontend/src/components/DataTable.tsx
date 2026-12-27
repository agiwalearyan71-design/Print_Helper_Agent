import type { ReactNode } from 'react';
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
    <div className="overflow-x-auto">
      <table className="w-full text-left">
        <thead className="bg-slate-50">
          <tr>
            {columns.map((c) => (
              <th
                className="px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide whitespace-nowrap"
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
              <tr key={r.key}>
                {r.cells.map((c, i) => (
                  <td key={i} className="table-cell">
                    {c}
                  </td>
                ))}
              </tr>
            ))
          ) : (
            <tr>
              <td className="p-8 text-center muted" colSpan={columns.length}>
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
export function Status({ value }: { value: string }) {
  const color = ['active', 'open'].includes(value)
    ? 'bg-emerald-100 text-emerald-800'
    : ['trial', 'pending'].includes(value)
      ? 'bg-amber-100 text-amber-800'
      : ['suspended', 'expired', 'revoked', 'paused'].includes(value)
        ? 'bg-red-100 text-red-800'
        : 'bg-slate-100 text-slate-700';
  return (
    <span
      className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${color}`}
    >
      {value}
    </span>
  );
}
export function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="panel p-4">
      <div className="muted">{label}</div>
      <div className="mt-2 font-semibold text-2xl tabular-nums">{value}</div>
    </div>
  );
}
export function LockedAction({ children }: { children: ReactNode }) {
  return (
    <button
      type="button"
      disabled
      title="Requires authenticated backend integration"
      className="button text-xs"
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
    <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-t border-slate-100">
      <span className="muted">
        {total} records · Page {page} of {totalPages}
      </span>
      <div className="flex gap-2">
        <button className="button" disabled={page === 1} onClick={() => onChange(page - 1)}>
          Previous
        </button>
        <button
          className="button"
          disabled={page === totalPages}
          onClick={() => onChange(page + 1)}
        >
          Next
        </button>
      </div>
    </div>
  );
}
