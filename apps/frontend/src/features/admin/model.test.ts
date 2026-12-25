import { describe, expect, it } from 'vitest';
import { filterShops, pageOf, formatBytes, formatMoney, formatDate } from './model';
import { sample } from './fixtures';
describe('admin dashboard helpers', () => {
  it('finds shops by name, code or owner regardless of case', () => {
    expect(filterShops(sample.shops, ' CENTRAL ', '')).toHaveLength(1);
    expect(filterShops(sample.shops, 'demo02', '')).toHaveLength(1);
    expect(filterShops(sample.shops, 'DEMO_OWNER_3', '')).toHaveLength(1);
  });
  it('combines status and search', () => {
    expect(filterShops(sample.shops, 'sample', 'trial').map((x) => x.id)).toEqual(['demo-2']);
    expect(filterShops(sample.shops, 'central', 'trial')).toEqual([]);
  });
  it('clamps empty, negative and out-of-range pages', () => {
    expect(pageOf([], 5)).toEqual({ rows: [], page: 1, totalPages: 1, total: 0 });
    expect(pageOf([1, 2, 3], -1, 2).rows).toEqual([1, 2]);
    expect(pageOf([1, 2, 3], 9, 2)).toEqual({ rows: [3], page: 2, totalPages: 2, total: 3 });
  });
  it('formats bytes and money without using float currency inputs', () => {
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(-1)).toBe('—');
    expect(formatMoney(12345)).toContain('123.45');
  });
  it('handles missing and invalid dates', () => {
    expect(formatDate(null)).toBe('Never');
    expect(formatDate('bad')).toBe('—');
  });
});
