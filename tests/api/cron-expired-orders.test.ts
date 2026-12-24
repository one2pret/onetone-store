import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const overdue = vi.fn();
vi.mock('@/lib/db', () => ({
  db: { select: () => ({ from: () => ({ where: async () => overdue() }) }) },
}));
vi.mock('@/lib/checkout/legacy-order-settlement', () => ({ closeUnpaidLegacyOrder: vi.fn() }));

import { GET } from '@/app/api/cron/check-expired-orders/route';
import { closeUnpaidLegacyOrder } from '@/lib/checkout/legacy-order-settlement';

const run = (token = 'test_cron_secret') => GET(new Request('http://localhost/api/cron/check-expired-orders', {
  headers: { Authorization: `Bearer ${token}` },
}));

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', 'test_cron_secret');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  overdue.mockReset().mockReturnValue([]);
  vi.mocked(closeUnpaidLegacyOrder).mockReset().mockResolvedValue('closed');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Cron: Check Expired Orders', () => {
  it('returns 401 on invalid auth', async () => {
    expect((await run('wrong_secret')).status).toBe(401);
  });

  it('expires overdue orders as cron:system', async () => {
    overdue.mockReturnValue([{ id: 7, orderNumber: 'ORD7' }]);
    expect(await (await run()).json()).toEqual({ success: true, expired: 1, paid: 0, failed: 0 });
    expect(closeUnpaidLegacyOrder).toHaveBeenCalledWith({ orderId: 7, toStatus: 'expired', changedBy: 'cron:system' });
  });

  it('keeps going after a failure and counts each outcome', async () => {
    overdue.mockReturnValue([1, 2, 3, 4, 5].map(id => ({ id, orderNumber: `ORD${id}` })));
    vi.mocked(closeUnpaidLegacyOrder)
      .mockRejectedValueOnce(new Error('deadlock'))
      .mockResolvedValueOnce('paid')
      .mockResolvedValueOnce('provider_unavailable')
      .mockResolvedValueOnce('not_waiting')
      .mockResolvedValueOnce('closed');
    expect(await (await run()).json()).toEqual({ success: true, expired: 1, paid: 1, failed: 2 });
  });

  it('never touches a sandbox order even if included by a future query regression', async () => {
    overdue.mockReturnValue([{ id: 31, orderNumber: 'SBX-' + 'a'.repeat(36) }]);
    expect(await (await run()).json()).toMatchObject({ expired: 0 });
    expect(closeUnpaidLegacyOrder).not.toHaveBeenCalled();
  });
});
