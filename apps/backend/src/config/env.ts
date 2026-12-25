import { z } from 'zod';
const emailAddress = z.email();
const sender = z.string().trim().refine(
  (value) => emailAddress.safeParse(value).success || /^.+\s<[^<>\s]+@[^<>\s]+>$/.test(value),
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
  RESEND_API_KEY: z.string().min(1).optional(),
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
  return result;
}
