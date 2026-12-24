import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAuthorizedCronRequest } from '@/lib/cron-auth';

const request = (authorization?: string) => new Request('http://localhost/api/cron/x', {
  headers: authorization ? { Authorization: authorization } : {},
});

afterEach(() => vi.unstubAllEnvs());

describe('isAuthorizedCronRequest', () => {
  it('accepts only the configured bearer secret', () => {
    vi.stubEnv('CRON_SECRET', 'rahasia');
    expect(isAuthorizedCronRequest(request('Bearer rahasia'))).toBe(true);
    expect(isAuthorizedCronRequest(request('Bearer salah'))).toBe(false);
    expect(isAuthorizedCronRequest(request('rahasia'))).toBe(false);
    expect(isAuthorizedCronRequest(request())).toBe(false);
  });

  it.each([undefined, ''])('fails closed when CRON_SECRET is %j', secret => {
    vi.stubEnv('CRON_SECRET', secret);
    expect(isAuthorizedCronRequest(request('Bearer undefined'))).toBe(false);
    expect(isAuthorizedCronRequest(request('Bearer '))).toBe(false);
  });
});
