// @vitest-environment node
import { SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const select = vi.fn();
vi.mock('@/lib/auth', () => ({ auth: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: { select: (...args: unknown[]) => select(...args) } }));

import { getApiUser, signApiToken } from '@/lib/api-auth';

const user = { id: 7, name: 'Test', email: null, role: 'customer', phone: null };
const withToken = (token: string) => new Request('http://localhost/api/auth/me', {
  headers: { authorization: `Bearer ${token}` },
});

beforeEach(() => {
  select.mockReset().mockReturnValue({
    from: () => ({ where: () => ({ limit: async () => [{ ...user, email: null }] }) }),
  });
});
afterEach(() => vi.unstubAllEnvs());

describe('mobile API token secret', () => {
  it('signs and verifies with AUTH_SECRET', async () => {
    vi.stubEnv('AUTH_SECRET', 'secret-for-test-at-least-32-characters');
    expect(await getApiUser(withToken(await signApiToken(user)))).toMatchObject({ id: 7 });
  });

  it('never falls back to a guessable key when AUTH_SECRET is missing', async () => {
    vi.stubEnv('AUTH_SECRET', '');
    await expect(signApiToken(user)).rejects.toThrow('AUTH_SECRET is not configured');
    const forged = await new SignJWT({ id: 1, role: 'admin' }).setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('1h').sign(new TextEncoder().encode('secret'));
    expect(await getApiUser(withToken(forged))).toBeNull();
    expect(select).not.toHaveBeenCalled();
  });
});
