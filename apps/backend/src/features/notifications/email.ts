import type { Config } from '../../config/env.js';
import { z } from 'zod';

const emailAddress = z.email();

export type EmailContent = { subject: string; text: string; html: string };
export type EmailEvent =
  | { type: 'registration_admin'; shopName: string; username: string }
  | { type: 'registration_received'; shopName: string }
  | { type: 'registration_pending'; shopName: string }
  | { type: 'approval'; shopName: string; loginUrl: string }
  | { type: 'rejection'; shopName: string; note: string }
  | { type: 'subscription_activated'; shopName: string; plan: string; pricePaise: number; endsAt: string }
  | { type: 'subscription_paused' | 'subscription_reactivated' | 'subscription_cancelled' | 'subscription_expired' | 'subscription_expiry_reminder'; shopName: string; plan: string; endsAt: string }
  | { type: 'upgrade_approved' | 'upgrade_rejected'; shopName: string; plan: string; note: string }
  | { type: 'account_activated' | 'account_suspended'; shopName: string };

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const dateLabel = (value: string) => new Intl.DateTimeFormat('en-IN', { dateStyle: 'long', timeZone: 'Asia/Kolkata' }).format(new Date(value));

export function renderEmail(event: EmailEvent): EmailContent {
  let heading: string, body: string;
  switch (event.type) {
    case 'registration_admin': heading = 'New shop registration'; body = `${event.shopName} (${event.username}) submitted a registration request. Review it in the admin dashboard.`; break;
    case 'registration_received': heading = 'We received your registration'; body = `Thanks for registering ${event.shopName}. Your request is in our review queue.`; break;
    case 'registration_pending': heading = 'Approval is pending'; body = `Your request for ${event.shopName} is awaiting Super Admin approval. We will email you when it has been reviewed.`; break;
    case 'approval': heading = 'Your shop is verified'; body = `${event.shopName} has been approved. Sign in securely here: ${event.loginUrl}`; break;
    case 'rejection': heading = 'Update on your registration'; body = `The registration request for ${event.shopName} was not approved.${event.note ? ` Review note: ${event.note}` : ''}`; break;
    case 'subscription_activated': heading = 'Subscription activated'; body = `${event.plan} is active for ${event.shopName} at ₹${(event.pricePaise / 100).toFixed(2)} through ${dateLabel(event.endsAt)}.`; break;
    case 'subscription_paused': heading = 'Subscription paused'; body = `${event.plan} for ${event.shopName} is paused. Current access is scheduled through ${dateLabel(event.endsAt)}.`; break;
    case 'subscription_reactivated': heading = 'Subscription reactivated'; body = `${event.plan} for ${event.shopName} is active again through ${dateLabel(event.endsAt)}.`; break;
    case 'subscription_cancelled': heading = 'Subscription cancelled'; body = `${event.plan} for ${event.shopName} was cancelled.`; break;
    case 'subscription_expired': heading = 'Subscription expired'; body = `${event.plan} for ${event.shopName} expired on ${dateLabel(event.endsAt)}. Contact support to restore access.`; break;
    case 'subscription_expiry_reminder': heading = 'Subscription ending soon'; body = `${event.plan} for ${event.shopName} is scheduled to expire on ${dateLabel(event.endsAt)}.`; break;
    case 'upgrade_approved': heading = 'Plan request approved'; body = `Your request for ${event.plan} at ${event.shopName} was approved.${event.note ? ` Note: ${event.note}` : ''}`; break;
    case 'upgrade_rejected': heading = 'Plan request update'; body = `Your request for ${event.plan} at ${event.shopName} was not approved.${event.note ? ` Note: ${event.note}` : ''}`; break;
    case 'account_activated': heading = 'Your shop account is active'; body = `${event.shopName} has been activated by a Super Admin. Sign in to continue.`; break;
    case 'account_suspended': heading = 'Your shop account was suspended'; body = `${event.shopName} has been suspended by a Super Admin. Contact support if you need help.`; break;
  }
  const safeHeading = escapeHtml(heading), safeBody = escapeHtml(body);
  return { subject: heading, text: `${heading}\n\n${body}`, html: `<!doctype html><html><body style="margin:0;background:#f4f6f8;font-family:Arial,sans-serif;color:#18212b"><main style="max-width:560px;margin:32px auto;padding:32px;background:#fff;border-radius:12px"><h1 style="font-size:22px">${safeHeading}</h1><p style="font-size:16px;line-height:1.6">${safeBody}</p><p style="font-size:13px;color:#667085">Print Helper</p></main></body></html>` };
}

export function renderLoginOtpEmail(code: string): EmailContent {
  const safeCode = escapeHtml(code);
  const subject = 'Your Print Helper sign-in code';
  const text = `Your sign-in code is ${code}. It expires in five minutes. If you did not try to sign in, you can ignore this email.`;
  const html = `<!doctype html><html><body style="margin:0;background:#f4f6f8;font-family:Arial,sans-serif;color:#18212b"><main style="max-width:560px;margin:32px auto;padding:32px;background:#fff;border-radius:12px"><h1 style="font-size:22px">Your sign-in code</h1><p style="font-size:16px;line-height:1.6">Enter this code to finish signing in:</p><p style="font-size:30px;font-weight:700;letter-spacing:8px">${safeCode}</p><p style="font-size:14px;line-height:1.6">This code expires in five minutes. If you did not try to sign in, you can ignore this email.</p><p style="font-size:13px;color:#667085">Print Helper</p></main></body></html>`;
  return { subject, text, html };
}

export class EmailProviderError extends Error {
  constructor(public readonly status: number) {
    super(status === 429 ? 'Email provider quota exhausted' : `Resend rejected email (${status})`);
  }
}

export async function sendEmail(config: Config, to: string, content: EmailContent): Promise<{ providerId: string }> {
  if (!config.RESEND_API_KEY || !config.EMAIL_FROM) throw new Error('Email provider is not configured');
  if (!emailAddress.safeParse(to).success) throw new Error('Email recipient address is invalid');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: config.EMAIL_FROM, to, subject: content.subject, text: content.text, html: content.html }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new EmailProviderError(response.status);
  const result: unknown = await response.json();
  const providerId = typeof result === 'object' && result !== null && 'id' in result && typeof result.id === 'string' ? result.id : '';
  if (!providerId) throw new Error('Resend response did not include an email id');
  return { providerId };
}
