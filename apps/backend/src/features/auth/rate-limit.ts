import { HttpError } from '../../middleware/errors.js';
/** Bounded single-process login limiter. Use shared persistent rate limiting before horizontal deployment. */
export function createLoginLimiter(now = Date.now) {
  const buckets = new Map<string, { count: number; until: number }>();
  return (ip: string, username: string) => {
    const time = now();
    for (const [key, bucket] of buckets) if (bucket.until <= time) buckets.delete(key);
    const keys = [
      ['ip:' + ip, 30],
      ['account:' + username, 8],
    ] as const;
    for (const [key, limit] of keys)
      if ((buckets.get(key)?.count ?? 0) >= limit || (!buckets.has(key) && buckets.size >= 10000))
        throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts. Try again later.');
    for (const [key] of keys) {
      const bucket = buckets.get(key);
      if (bucket) bucket.count++;
      else buckets.set(key, { count: 1, until: time + 15 * 60 * 1000 });
    }
  };
}
