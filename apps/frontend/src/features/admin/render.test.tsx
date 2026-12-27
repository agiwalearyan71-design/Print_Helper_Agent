import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { sample } from './fixtures';
import { AdminDashboard } from './AdminDashboard';
import { Sessions, Devices, Health, Subscriptions, Logs } from './OtherSections';
describe('admin screen rendering', () => {
  it('renders shop workflow and labels preview data', () => {
    const html = renderToStaticMarkup(
      <AdminDashboard
        data={sample}
        username="Preview administrator"
        preview
        onRefresh={() => {}}
      />,
    );
    for (const text of [
      'Development preview',
      'Sample Central Cafe',
      'Create shop',
      'Reset password',
      'Logout all',
      'Paid revenue',
    ])
      expect(html).toContain(text);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Create shop/);
  });
  it('renders sessions without exposing enabled revoke', () => {
    const html = renderToStaticMarkup(<Sessions data={sample} />);
    expect(html).toContain('demo_owner_1');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Revoke/);
  });
  it('renders print devices and storage details', () => {
    expect(renderToStaticMarkup(<Devices data={sample} />)).toContain('Print Helper 01');
    const html = renderToStaticMarkup(<Health data={sample} />);
    expect(html).toContain('Shop-wise storage usage');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Run PDF cleanup/);
  });
  it('renders subscriptions and activity', () => {
    expect(renderToStaticMarkup(<Subscriptions data={sample} />)).toContain('Monthly');
    expect(renderToStaticMarkup(<Logs data={sample} />)).toContain('shop_created');
  });
});
