import { describe, it, expect, vi, beforeEach } from 'vitest';
import { sampleOrder, sampleShipping } from '../helpers/fixtures';

const mockSelectReturn = vi.fn();

vi.mock('@/lib/db', () => ({
  db: {
    select: vi.fn(() => {
      const chain = {
        from: vi.fn(), where: vi.fn(), orderBy: vi.fn(), limit: vi.fn(),
        then: (resolve: (value: unknown) => unknown) => resolve(mockSelectReturn()),
        catch: () => chain,
      };
      chain.from.mockReturnValue(chain);
      chain.where.mockReturnValue(chain);
      chain.orderBy.mockReturnValue(chain);
      chain.limit.mockReturnValue(chain);
      return chain;
    }),
    insert: vi.fn(() => {
      const chain = {
        values: vi.fn(),
        then: (resolve: (value: unknown) => unknown) => resolve([{ insertId: 1 }]),
        catch: () => chain,
      };
      chain.values.mockReturnValue(chain);
      return chain;
    }),
    update: vi.fn(() => {
      const chain = {
        set: vi.fn(), where: vi.fn(),
        then: (resolve: (value: unknown) => unknown) => resolve(undefined),
        catch: () => chain,
      };
      chain.set.mockReturnValue(chain);
      chain.where.mockReturnValue(chain);
      return chain;
    }),
  },
}));

vi.mock('@/lib/api-auth', () => ({
  getApiUser: vi.fn(() =>
    Promise.resolve({ id: 2, name: 'John', email: 'john@example.com', role: 'customer', phone: null })
  ),
}));

vi.mock('@/lib/checkout/legacy-order-settlement', () => ({ closeUnpaidLegacyOrder: vi.fn() }));
vi.mock('@/lib/checkout/legacy-order-repay', () => ({ repayLegacyOrder: vi.fn() }));

import { LegacyCheckoutRejected } from '@/lib/checkout/legacy-order-commit';
import { repayLegacyOrder } from '@/lib/checkout/legacy-order-repay';
import { closeUnpaidLegacyOrder } from '@/lib/checkout/legacy-order-settlement';
import { POST as cancel } from '@/app/api/orders/[id]/cancel/route';
import { POST as repay } from '@/app/api/orders/[id]/repay/route';
import { GET as tracking } from '@/app/api/orders/[id]/tracking/route';

function makeRequest(url: string, init?: RequestInit) {
  return new Request(url, init);
}

function makeParams(id: string) {
  return { params: Promise.resolve({ id }) };
}

describe('Order Action APIs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSelectReturn.mockReturnValue([]);
  });

  describe('POST /api/orders/[id]/cancel', () => {
    it('cancels waiting_payment order', async () => {
      mockSelectReturn.mockReturnValueOnce([sampleOrder]);
      vi.mocked(closeUnpaidLegacyOrder).mockResolvedValueOnce('closed');

      const response = await cancel(
        makeRequest('http://localhost/api/orders/1/cancel', { method: 'POST' }),
        makeParams('1'),
      );
      const json = await response.json();

      expect(response.status).toBe(200);
      expect(json.success).toBe(true);
      expect(closeUnpaidLegacyOrder).toHaveBeenCalledWith({ orderId: 1, toStatus: 'cancelled', changedBy: 'user:2' });
    });

    it.each([
      ['paid', 409, 'ORDER_PAID'],
      ['not_waiting', 409, 'ORDER_CHANGED'],
      ['provider_unavailable', 503, 'PAYMENT_PROVIDER_UNAVAILABLE'],
    ] as const)('answers %s with %i', async (outcome, status, code) => {
      mockSelectReturn.mockReturnValueOnce([sampleOrder]);
      vi.mocked(closeUnpaidLegacyOrder).mockResolvedValueOnce(outcome);

      const response = await cancel(
        makeRequest('http://localhost/api/orders/1/cancel', { method: 'POST' }),
        makeParams('1'),
      );

      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ success: false, code });
    });

    it('keeps a sandbox order without voucher out of the legacy route', async () => {
      mockSelectReturn.mockReturnValueOnce([{ ...sampleOrder, orderNumber: 'SBX-plain', voucherId: null }]);

      const response = await cancel(
        makeRequest('http://localhost/api/orders/1/cancel', { method: 'POST' }),
        makeParams('1'),
      );

      expect(response.status).toBe(409);
      expect(closeUnpaidLegacyOrder).not.toHaveBeenCalled();
    });

    it('keeps sandbox voucher cancellation out of the legacy route', async () => {
      mockSelectReturn.mockReturnValueOnce([{ ...sampleOrder, orderNumber: 'SBX-voucher', voucherId: 42 }]);

      const response = await cancel(
        makeRequest('http://localhost/api/orders/1/cancel', { method: 'POST' }),
        makeParams('1'),
      );

      expect(response.status).toBe(404);
      expect(closeUnpaidLegacyOrder).not.toHaveBeenCalled();
    });

    it('rejects cancellation for packing order', async () => {
      mockSelectReturn.mockReturnValueOnce([{ ...sampleOrder, status: 'packing' }]);

      const response = await cancel(
        makeRequest('http://localhost/api/orders/1/cancel', { method: 'POST' }),
        makeParams('1'),
      );

      expect(response.status).toBe(400);
    });

    it('returns 404 for another users order', async () => {
      mockSelectReturn.mockReturnValueOnce([{ ...sampleOrder, userId: 999 }]);

      const response = await cancel(
        makeRequest('http://localhost/api/orders/1/cancel', { method: 'POST' }),
        makeParams('1'),
      );

      expect(response.status).toBe(404);
    });

    it('returns 401 when not authenticated', async () => {
      const { getApiUser } = await import('@/lib/api-auth');
      vi.mocked(getApiUser).mockResolvedValueOnce(null);

      const response = await cancel(
        makeRequest('http://localhost/api/orders/1/cancel', { method: 'POST' }),
        makeParams('1'),
      );

      expect(response.status).toBe(401);
    });
  });

  describe('POST /api/orders/[id]/repay', () => {
    it('returns the payment URL', async () => {
      vi.mocked(repayLegacyOrder).mockResolvedValueOnce({ paymentUrl: 'https://xendit.co/inv_new' });

      const response = await repay(
        makeRequest('http://localhost/api/orders/1/repay', { method: 'POST' }),
        makeParams('1'),
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true, data: { paymentUrl: 'https://xendit.co/inv_new' } });
      expect(repayLegacyOrder).toHaveBeenCalledWith(expect.objectContaining({
        orderId: 1, userId: 2, payerEmail: 'john@example.com',
      }));
    });

    it('passes a refusal through with its status and code', async () => {
      vi.mocked(repayLegacyOrder).mockRejectedValueOnce(
        new LegacyCheckoutRejected(409, 'Silakan buat pesanan baru', 'DISCOUNT_RELEASED'));

      const response = await repay(
        makeRequest('http://localhost/api/orders/1/repay', { method: 'POST' }),
        makeParams('1'),
      );

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ success: false, code: 'DISCOUNT_RELEASED' });
    });
  });

  describe('GET /api/orders/[id]/tracking', () => {
    it('returns shipping and tracking histories', async () => {
      mockSelectReturn
        .mockReturnValueOnce([sampleOrder]) // order
        .mockReturnValueOnce([sampleShipping]) // shipping
        .mockReturnValueOnce([
          { id: 1, shippingId: 1, status: 'picked', note: null, updatedAt: new Date() },
        ]); // histories

      const response = await tracking(
        makeRequest('http://localhost/api/orders/1/tracking'),
        makeParams('1'),
      );
      const json = await response.json();

      expect(response.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.data.shipping).toBeTruthy();
      expect(json.data.histories).toHaveLength(1);
    });

    it('returns null shipping when none exists', async () => {
      mockSelectReturn
        .mockReturnValueOnce([sampleOrder])
        .mockReturnValueOnce([]); // no shipping

      const response = await tracking(
        makeRequest('http://localhost/api/orders/1/tracking'),
        makeParams('1'),
      );
      const json = await response.json();

      expect(json.data.shipping).toBeNull();
      expect(json.data.histories).toHaveLength(0);
    });

    it('returns 403 for another users order', async () => {
      mockSelectReturn.mockReturnValueOnce([{ ...sampleOrder, userId: 999 }]);

      const response = await tracking(
        makeRequest('http://localhost/api/orders/1/tracking'),
        makeParams('1'),
      );

      expect(response.status).toBe(403);
    });
  });
});
