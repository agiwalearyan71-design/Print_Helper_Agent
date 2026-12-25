import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { getStatusTone, Status } from './DataTable';
describe('Emerald status system', () => {
  it('assigns explicit tones to operational states', () => {
    expect(getStatusTone('active')).toBe('success');
    expect(getStatusTone('Paid')).toBe('success');
    expect(getStatusTone('Printing')).toBe('info');
    expect(getStatusTone('paused')).toBe('warning');
    expect(getStatusTone('Pending')).toBe('warning');
    expect(getStatusTone('offline')).toBe('danger');
    expect(getStatusTone('Revoked')).toBe('danger');
    expect(getStatusTone('unknown')).toBe('neutral');
  });
  it('renders visible status text alongside a non-semantic dot', () => {
    const html = renderToStaticMarkup(<Status value="Printing" />);
    expect(html).toContain('data-tone="info"');
    expect(html).toContain('Printing');
    expect(html).toContain('aria-hidden="true"');
  });
});
