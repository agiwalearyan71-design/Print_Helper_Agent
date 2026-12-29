import { z } from 'zod';
const emailAddress = z.email();
const sender = z.string().trim().refine(
  (value) => !/[\u0000-\u001f\u007f]/.test(value) && (emailAddress.safeParse(value).success || /^.+\s<[^<>\s]+@[^<>\s]+>$/.test(value)),
  'A valid sender email address is required',
).optional();
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z
    .url()
    .refine((value) => /^postgres(?:ql)?:/.test(value), 'PostgreSQL URL required')
    .optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  APP_ORIGIN: z
    .url()
    .default('http://localhost:5173')
    .transform((value) => new URL(value).origin),
  CONTROL_PROXY_TOKEN: z.string().min(32).optional(),
  SUPER_ADMIN_MFA_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  MFA_ACTIVE_KEY_VERSION: z.string().optional(),
  MFA_ENCRYPTION_KEYS: z.string().optional(),
  MFA_RECOVERY_PEPPER: z.string().min(32).optional(),
  MFA_ISSUER: z.string().trim().min(1).max(100).default('Print-Helper Admin'),
  SESSION_COOKIE_SECURE: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  RESEND_API_KEY: z.string().min(1).optional(),
  OTP_SECRET: z.string().min(32).optional(),
  EMAIL_FROM: sender,
  ADMIN_NOTIFICATION_EMAIL: z.email().optional(),
  SHOPKEEPER_EMAIL_DELIVERY_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  TEST_EMAIL_RECIPIENT: z.email().optional(),
});
export type Config = z.infer<typeof schema>;
export function readConfig(source = process.env): Config {
  const result = schema.parse(source);
  if (result.NODE_ENV === 'production' && !result.APP_ORIGIN.startsWith('https://'))
    throw new Error('Production APP_ORIGIN must use HTTPS');
  if (result.NODE_ENV === 'production' && !result.CONTROL_PROXY_TOKEN)
    throw new Error('CONTROL_PROXY_TOKEN must be configured for production API access');
  if (result.SUPER_ADMIN_MFA_ENABLED && (!result.MFA_ACTIVE_KEY_VERSION || !result.MFA_ENCRYPTION_KEYS || !result.MFA_RECOVERY_PEPPER))
    throw new Error('Super Admin MFA key version, encryption keyring, and recovery pepper are required when MFA is enabled');
  if (result.SHOPKEEPER_EMAIL_DELIVERY_ENABLED && !result.OTP_SECRET)
    throw new Error('OTP_SECRET must be configured when shopkeeper email sign-in is enabled');
  if (!result.SESSION_COOKIE_SECURE) {
    const origin = new URL(result.APP_ORIGIN);
    if (
      result.NODE_ENV !== 'development' ||
      origin.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
    )
      throw new Error('Insecure session cookies are allowed only for explicit local development');
  }
  return result;
}
