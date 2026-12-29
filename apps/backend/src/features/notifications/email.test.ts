import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../../config/env.js';
import { EmailProviderError, renderEmail, renderLoginOtpEmail, sendEmail, type EmailEvent } from './email.js';
import { enqueueEmail, processEmailOutbox } from './outbox.js';

const config: Config = {
  NODE_ENV: 'test', APP_ORIGIN: 'https://app.example.test', PORT: 3001,
  SUPER_ADMIN_MFA_ENABLED: false, MFA_ISSUER: 'Print-Helper Admin',
  SESSION_COOKIE_SECURE: true, OTP_SECRET: 'test-otp-secret-' + 'a'.repeat(40),
  RESEND_API_KEY: 'test-key', EMAIL_FROM: 'Print Helper <test@example.test>',
  ADMIN_NOTIFICATION_EMAIL: 'admin@example.test', DATABASE_URL: undefined,
  SHOPKEEPER_EMAIL_DELIVERY_ENABLED: true, TEST_EMAIL_RECIPIENT: 'test@example.test',
};
const event: EmailEvent = { type: 'approval', shopName: 'A <Shop>', loginUrl: 'https://app.example.test/login' };

afterEach(() => vi.unstubAllGlobals());

describe('email notifications', () => {
  it('renders HTML and plain text for all required notification events', () => {
    const events: EmailEvent[] = [
      { type: 'registration_admin', shopName: 'Shop', username: 'owner' },
      { type: 'registration_received', shopName: 'Shop' }, { type: 'registration_pending', shopName: 'Shop' },
      event, { type: 'rejection', shopName: 'Shop', note: 'Review note' },
      { type: 'subscription_activated', shopName: 'Shop', plan: 'Pro', pricePaise: 10000, endsAt: '2027-01-10T00:00:00Z' },
      ...(['subscription_paused', 'subscription_reactivated', 'subscription_cancelled', 'subscription_expired', 'subscription_expiry_reminder'] as const).map((type) => ({ type, shopName: 'Shop', plan: 'Pro', endsAt: '2027-01-10T00:00:00Z' })),
      { type: 'upgrade_approved', shopName: 'Shop', plan: 'Pro', note: '' },
      { type: 'upgrade_rejected', shopName: 'Shop', plan: 'Pro', note: '' },
      { type: 'account_activated', shopName: 'Shop' }, { type: 'account_suspended', shopName: 'Shop' },
    ];
    for (const item of events) {
      const rendered = renderEmail(item);
      expect(rendered.subject).toBeTruthy();
      expect(rendered.text).toContain(rendered.subject);
      expect(rendered.html).toContain('<!doctype html>');
    }
    expect(renderEmail(event).html).toContain('&lt;Shop&gt;');
    expect(renderEmail(event).html).not.toContain('<Shop>');
  });

  it('records provider acceptance separately from delivery confirmation', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'email_123' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await sendEmail(config, 'owner@example.test', renderEmail(event));
    expect(result.providerId).toBe('email_123');
    const payload = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string) as Record<string, unknown>;
    expect(payload.html).toContain('Your shop is verified');
    expect(payload.text).toContain('Your shop is verified');
  });

  it('does not pass malformed recipient values to the structured provider API', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(sendEmail(config, 'owner@example.test\r\nBcc:other@example.test', renderEmail(event))).rejects.toThrow(/recipient/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renders the login code in both email alternatives and reports quota rejection', async () => {
    const rendered = renderLoginOtpEmail('042891');
    expect(rendered.text).toContain('042891');
    expect(rendered.html).toContain('042891');
    const fetchMock = vi.fn().mockResolvedValue(new Response('quota exceeded', { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(sendEmail(config, 'owner@example.test', rendered)).rejects.toMatchObject<Partial<EmailProviderError>>({ status: 429 });
  });

  it('creates idempotent outbox rows using a unique dedupe key', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = { emailNotification: { createMany } } as never;
    await enqueueEmail(tx, 'registration:req:approved', 'owner@example.test', event);
    await enqueueEmail(tx, 'registration:req:approved', 'owner@example.test', event);
    expect(createMany).toHaveBeenCalledTimes(2);
    expect(createMany.mock.calls[0]![0]).toMatchObject({ skipDuplicates: true });
  });

  it('retries provider failures without changing the business transaction', async () => {
    const update = vi.fn().mockResolvedValue({});
    const db = {
      emailNotification: {
        findMany: vi.fn().mockResolvedValue([{ id: 'row-1', dedupeKey: 'x', recipient: 'owner@example.test', event, status: 'pending', attempts: 0, createdAt: new Date() }]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }), update,
      },
    } as never;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('provider unavailable', { status: 503 })));
    await processEmailOutbox(db, config, new Date('2026-12-27T00:00:00Z'));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'pending', lockedAt: null }) }));
    expect(update.mock.calls[0]![0].data.lastError).toContain('503');
    expect(update.mock.calls[0]![0].data.nextAttemptAt).toBeInstanceOf(Date);
  });
});
