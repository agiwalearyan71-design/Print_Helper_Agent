import { expect, test } from '@playwright/test';

const ownerDashboard = () => ({
  shop: {
    name: 'Demo Shop',
    code: 'CAFE-DEMO',
    status: 'active',
    trialEndsAt: '2027-01-01T00:00:00Z',
    accepting: true,
  },
  setup: {
    pricingComplete: true,
    paymentComplete: true,
    complete: true,
    acceptingOrders: true,
    missing: [],
  },
  orders: [],
  devices: [],
  subscriptions: [],
  paymentPolicy: {
    requireVerifiedBeforeDispatch: true as const,
    cashEnabled: false,
    upiEnabled: false,
    onlineEnabled: false,
  },
  summary: { orders: 0, paidRevenuePaise: 0 },
});

async function mockShopSession(page: import('@playwright/test').Page) {
  let authenticated = false;
  await page.route('**/api/v1/auth/session', (route) =>
    authenticated
      ? route.fulfill({ status: 200, json: { username: 'shopkeeper', role: 'cafe_owner' } })
      : route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } }),
  );
  await page.route('**/api/v1/shop/dashboard', (route) =>
    route.fulfill({ status: 200, json: ownerDashboard() }),
  );
  return { setAuthenticated: () => (authenticated = true) };
}

test('shopkeeper can wait for resend cooldown, resend and verify a code', async ({ page }) => {
  const session = await mockShopSession(page);
  let resendBody: unknown;
  let verifyBody: unknown;
  await page.route('**/api/v1/auth/login', (route) =>
    route.fulfill({
      status: 202,
      json: { challengeId: 'challenge-token', expiresInSeconds: 120, resendAfterSeconds: 2 },
    }),
  );
  await page.route('**/api/v1/auth/login/resend', async (route) => {
    resendBody = route.request().postDataJSON();
    await route.fulfill({ status: 200, json: { expiresInSeconds: 300, resendAfterSeconds: 5 } });
  });
  await page.route('**/api/v1/auth/login/verify', async (route) => {
    verifyBody = route.request().postDataJSON();
    session.setAuthenticated();
    await route.fulfill({ status: 200, json: { username: 'shopkeeper', role: 'cafe_owner' } });
  });

  await page.goto('http://127.0.0.1:4174/shop');
  await page.getByLabel('Username').fill('shopkeeper');
  await page.getByLabel('Password').fill('test-password');
  await page.getByRole('button', { name: 'Sign in' }).click();

  const resend = page.getByRole('button', { name: /Resend code in/ });
  await expect(resend).toBeDisabled();
  await expect(page.getByText('Code valid for 2:00.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resend code' })).toBeEnabled({ timeout: 5000 });
  await page.getByRole('button', { name: 'Resend code' }).click();
  await expect(page.getByRole('status')).toContainText('A new sign-in code was sent.');
  await expect(page.getByText('Code valid for 5:00.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Resend code in 5s/ })).toBeDisabled();
  expect(resendBody).toEqual({ challengeId: 'challenge-token' });

  await page.getByLabel('Email verification code').fill('042891');
  await page.getByRole('button', { name: 'Verify code' }).click();
  await expect(page.getByRole('heading', { name: 'Demo Shop' })).toBeVisible();
  expect(verifyBody).toEqual({ challengeId: 'challenge-token', code: '042891' });
});

test('expired code can restart sign-in and clears username, password and OTP', async ({ page }) => {
  await mockShopSession(page);
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  await page.route('**/api/v1/auth/login', (route) =>
    route.fulfill({
      status: 202,
      json: { challengeId: 'private-challenge-token', expiresInSeconds: 1, resendAfterSeconds: 30 },
    }),
  );

  await page.goto('http://127.0.0.1:4174/shop');
  await page.getByLabel('Username').fill('shopkeeper');
  await page.getByLabel('Password').fill('test-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Email verification code').fill('042891');
  await expect(page.getByRole('status')).toContainText('This sign-in code has expired', {
    timeout: 5000,
  });

  await page.getByRole('button', { name: 'Start Sign-In Again' }).click();
  await expect(page.getByLabel('Username')).toHaveValue('');
  await expect(page.getByLabel('Password')).toHaveValue('');
  await expect(page.getByLabel('Email verification code')).toHaveCount(0);
  expect(urls.every((url) => !url.includes('private-challenge-token'))).toBe(true);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
});
