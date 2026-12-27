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

test('Emerald tokens, local fonts and sidebar collapse work on desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('http://127.0.0.1:4173');
  await expect(page.getByRole('heading', { name: 'Shops & trials' })).toBeVisible();
  const shell = page.locator('[data-sidebar]');
  await expect(shell).toHaveAttribute('data-sidebar', 'expanded');
  await expect(page.locator('aside')).toHaveCSS('background-color', 'rgb(16, 60, 53)');
  await expect(page.locator('h1')).toHaveCSS('font-family', /Manrope Variable/);
  await expect(page.locator('body')).toHaveCSS('font-family', /Inter Variable/);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check('800 28px "Manrope Variable"'))).toBe(true);
  expect(await page.evaluate(() => document.fonts.check('500 14px "Inter Variable"'))).toBe(true);
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(shell).toHaveAttribute('data-sidebar', 'collapsed');
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await page.getByRole('navigation').getByRole('button', { name: 'Print devices' }).click();
  await expect(page.getByRole('heading', { name: 'Print devices', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(shell).toHaveAttribute('data-sidebar', 'expanded');
});

test('mobile admin stays inside viewport and actions remain disabled', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:4173');
  await expect(page.getByRole('heading', { name: 'Shops & trials' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await expect(page.getByRole('button', { name: 'Create shop' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Logout', exact: true })).toBeDisabled();
  for (const name of [
    'Active sessions',
    'Print devices',
    'Storage & health',
    'Subscriptions',
    'Activity logs',
  ]) {
    await page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
});

test('authenticated admin can submit shop registration, then reload data', async ({ page }) => {
  const { sample } = await import('../src/features/admin/fixtures');
  let submitted = false;
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill({ status: 200, json: { role: 'super_admin', username: 'test_admin' } }),
  );
  await page.route('**/api/v1/admin/dashboard', (r) => r.fulfill({ status: 200, json: sample }));
  await page.route('**/api/v1/admin/shops', async (r) => {
    expect(r.request().method()).toBe('POST');
    expect(r.request().postDataJSON()).toEqual({
      name: 'Test Print',
      username: 'test_owner',
      password: 'not-a-real-password',
    });
    submitted = true;
    await r.fulfill({ status: 201, json: { id: 'test', code: 'CAFE-TEST' } });
  });
  await page.goto('http://127.0.0.1:4174');
  await expect(page.getByRole('heading', { name: 'Shops & trials' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Shop name' }).fill('Test Print');
  await page.getByRole('textbox', { name: 'Owner username' }).fill('test_owner');
  await page.getByLabel('Initial owner password').fill('not-a-real-password');
  await page.getByRole('button', { name: 'Create shop' }).click();
  await expect.poll(() => submitted).toBe(true);
  await expect(page.getByRole('heading', { name: 'Shops & trials' })).toBeVisible();
  await expect(page.getByLabel('Initial owner password')).toHaveValue('');
});

test('shop workspace displays own shop data and accepting control', async ({ page }) => {
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill({ status: 200, json: { username: 'demo_shop', role: 'cafe_owner' } }),
  );
  let accepting = true;
  await page.route('**/api/v1/shop/dashboard', (r) =>
    r.fulfill({
      status: 200,
      json: {
        shop: {
          name: 'Demo Shop',
          code: 'CAFE-DEMO',
          status: 'active',
          trialEndsAt: '2027-01-01T00:00:00Z',
          accepting,
        },
        orders: [],
        devices: [],
        subscriptions: [],
        summary: { orders: 0, paidRevenuePaise: 0 },
      },
    }),
  );
  await page.route('**/api/v1/shop/accepting', (r) => {
    expect(r.request().postDataJSON()).toEqual({ accepting: false });
    accepting = false;
    return r.fulfill({ status: 204 });
  });
  await page.goto('http://127.0.0.1:4174/shop');
  await expect(page.getByRole('heading', { name: 'Demo Shop' })).toBeVisible();
  await page.getByRole('button', { name: 'Pause orders' }).click();
  await expect(page.getByRole('button', { name: 'Resume orders' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Shop navigation' })
    .getByRole('button', { name: 'Orders' })
    .click();
  await expect(page.getByRole('heading', { name: 'Recent orders' })).toBeVisible();
});

test('customer portal counts local PDF and never submits order', async ({ page }) => {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.addPage();
  doc.addPage();
  const buffer = Buffer.from(await doc.save());
  await page.route('**/api/v1/public/shops/**', (r) =>
    r.fulfill({
      status: 200,
      json: { name: 'Demo Shop', code: 'CAFE-0000000000000001', accepting: true },
    }),
  );
  await page.goto('http://127.0.0.1:4174/print?shop=CAFE-0000000000000001');
  await expect(page.getByRole('heading', { name: 'Demo Shop' })).toBeVisible();
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'test.pdf', mimeType: 'application/pdf', buffer });
  await expect(page.getByText('test.pdf · 3 pages')).toBeVisible();
  await page.getByLabel('Sides').selectOption('double');
  await page.getByLabel('Copies').fill('2');
  await expect(page.getByText('Paper sheets')).toBeVisible();
  await expect(page.getByText('4', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Submit print order (not available)' }),
  ).toBeDisabled();
});

test('shop owner can enroll an agent and see a one-time key', async ({ page }) => {
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill({ status: 200, json: { username: 'demo_shop', role: 'cafe_owner' } }),
  );
  await page.route('**/api/v1/shop/dashboard', (r) =>
    r.fulfill({
      status: 200,
      json: {
        shop: {
          name: 'Demo Shop',
          code: 'CAFE-DEMO',
          status: 'active',
          trialEndsAt: '2027-01-01T00:00:00Z',
          accepting: true,
        },
        orders: [],
        devices: [],
        subscriptions: [],
        summary: { orders: 0, paidRevenuePaise: 0 },
      },
    }),
  );
  await page.route('**/api/v1/shop/devices', (r) => {
    expect(r.request().postDataJSON()).toEqual({ name: 'Test Printer PC' });
    return r.fulfill({
      status: 201,
      json: { id: 'demo', name: 'Test Printer PC', key: 'rn_agent_' + '0'.repeat(64) },
    });
  });
  await page.goto('http://127.0.0.1:4174/shop');
  await page
    .getByRole('navigation', { name: 'Shop navigation' })
    .getByRole('button', { name: 'Printers' })
    .click();
  await page.getByRole('textbox', { name: 'Device name' }).fill('Test Printer PC');
  await page.getByRole('button', { name: 'Register device' }).click();
  await expect(page.getByLabel('Agent key')).toHaveValue('rn_agent_' + '0'.repeat(64));
  await page.getByRole('button', { name: 'Done — refresh devices' }).click();
  await expect(page.getByLabel('Agent key')).toHaveCount(0);
});
