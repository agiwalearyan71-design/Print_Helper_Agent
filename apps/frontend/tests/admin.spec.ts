import { test, expect } from '@playwright/test';
test('preview navigation, filtering and disabled mutations', async ({ page }) => {
  await page.goto('http://127.0.0.1:4173');
  await expect(page.getByRole('status')).toContainText('Development preview');
  await expect(page.getByRole('heading', { name: 'Shops & trials' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Search shops' }).fill('station');
  await expect(page.getByText('Sample Station Print')).toBeVisible();
  await expect(page.getByText('Sample Central Cafe')).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Filter status' }).selectOption('active');
  await expect(page.getByText('No records found.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create shop' })).toBeDisabled();
  for (const [label, content] of [
    ['Active sessions', 'demo_owner_1'],
    ['Print devices', 'Print Helper 01'],
    ['Storage & health', 'Shop-wise storage usage'],
    ['Subscriptions', 'Monthly'],
    ['Activity logs', 'shop_created'],
  ] as const) {
    await page.getByRole('navigation').getByRole('button', { name: label }).click();
    await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible();
    await expect(page.getByText(content, { exact: true })).toBeVisible();
  }
});
test('unauthorized admin does not request dashboard data', async ({ page }) => {
  let dashboardRequests = 0;
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill({ status: 200, json: { role: 'cafe_owner', username: 'owner' } }),
  );
  await page.route('**/api/v1/admin/dashboard', (r) => {
    dashboardRequests++;
    return r.fulfill({ status: 500 });
  });
  await page.goto('http://127.0.0.1:4174');
  await expect(page.getByRole('heading', { name: 'Access restricted' })).toBeVisible();
  expect(dashboardRequests).toBe(0);
});
test('missing session is denied', async ({ page }) => {
  await page.route('**/api/v1/auth/session', (r) => r.fulfill({ status: 401, json: {} }));
  await page.goto('http://127.0.0.1:4174');
  await expect(page.getByRole('heading', { name: 'Access restricted' })).toBeVisible();
});
