import { timingSafeEqual } from 'node:crypto';

/**
 * Bearer check for cron routes. Fails closed when CRON_SECRET is not set, so a
 * missing env var never turns "Bearer undefined" into a valid credential.
 */
export function isAuthorizedCronRequest(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const header = request.headers.get('Authorization');
  if (!secret || !header) return false;
  const received = Buffer.from(header, 'utf8');
  const expected = Buffer.from(`Bearer ${secret}`, 'utf8');
  return received.length === expected.length && timingSafeEqual(received, expected);
}
