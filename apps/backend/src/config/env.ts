import { z } from 'zod';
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
});
export type Config = z.infer<typeof schema>;
export function readConfig(source = process.env): Config {
  const result = schema.parse(source);
  if (result.NODE_ENV === 'production' && !result.APP_ORIGIN.startsWith('https://'))
    throw new Error('Production APP_ORIGIN must use HTTPS');
  return result;
}
