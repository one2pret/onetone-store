import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSelectReturn = vi.fn();
const mockUpdateReturn = vi.fn();

const mockInsertReturn = vi.fn();
const mockDeleteReturn = vi.fn();

const mockChainFn = (returnFn = mockSelectReturn) => {
  const chain: any = {};
  chain.from = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockReturnValue(chain);
  chain.leftJoin = vi.fn().mockReturnValue(chain);
  chain.innerJoin = vi.fn().mockReturnValue(chain);
  chain.orderBy = vi.fn().mockReturnValue(chain);
  chain.limit = vi.fn().mockReturnValue(chain);
  chain.for = vi.fn().mockReturnValue(chain);
  chain.set = vi.fn().mockReturnValue(chain);
  chain.values = vi.fn().mockReturnValue(chain);
  chain.then = (resolve: any) => resolve(returnFn());
  chain.catch = () => chain;
  return chain;
};

const mockDbSelect = vi.fn(() => mockChainFn());
const mockDbInsert = vi.fn(() => mockChainFn(mockInsertReturn));
const mockDbUpdate = vi.fn(() => mockChainFn(mockUpdateReturn));
const mockDbDelete = vi.fn(() => mockChainFn(mockDeleteReturn));

vi.mock('@/lib/db', () => ({
  db: (() => {
    const mockedDb: any = {
      select: vi.fn((...args: unknown[]) => mockDbSelect(...args)),
      insert: vi.fn((...args: unknown[]) => mockDbInsert(...args)),
      update: vi.fn((...args: unknown[]) => mockDbUpdate(...args)),
      delete: vi.fn((...args: unknown[]) => mockDbDelete(...args)),
    };
    mockedDb.transaction = vi.fn(async (callback: (tx: unknown) => unknown) => callback(mockedDb));
    return mockedDb;
  })(),
}));

vi.mock('@/lib/auth', () => ({
  auth: vi.fn(() =>
    Promise.resolve({
      user: { id: '2', name: 'John', email: 'john@example.com', role: 'customer' },
    })
  ),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
}));

vi.mock('@/lib/stock', () => ({
  restoreStock: vi.fn(),
  validateStock: vi.fn(() => Promise.resolve({ valid: true, errors: [] })),
}));

vi.mock('@/lib/xendit', () => ({
  createInvoice: vi.fn(() =>
    Promise.resolve({
      id: 'inv_xendit_123',
      invoiceUrl: 'https://checkout.xendit.co/inv_123',
      expiryDate: '2025-01-02T00:00:00.000Z',
    })
  ),
  expireInvoice: vi.fn(),
}));

vi.mock('@/lib/utils', () => ({
  generateOrderNumber: vi.fn(() => 'ORD250101TEST'),
}));

vi.mock('@/lib/affiliate/attribution', () => ({
  resolveAffiliateAttribution: vi.fn().mockResolvedValue(null),
}));

const trustedShipping = {
  ok: true as const,
  shipping: { courierName: 'JNE Reguler', courierCompany: 'jne', courierType: 'reg', price: 15000 },
};
vi.mock('@/lib/checkout/legacy-trusted-shipping', () => ({
  resolveLegacyCheckoutShipping: vi.fn(),
}));

vi.mock('@/lib/checkout/legacy-order-commit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/checkout/legacy-order-commit')>()),
  commitLegacyOrderAtomically: vi.fn(),
  issueLegacyOrderInvoice: vi.fn(),
}));

// Settlement rules run against MySQL in tests/integration/legacy-order-settlement.test.ts.
vi.mock('@/lib/checkout/legacy-order-settlement', () => ({
  closeUnpaidLegacyOrder: vi.fn(),
  confirmLegacyPaymentManually: vi.fn(),
  cancelPaidLegacyOrder: vi.fn(),
  syncLegacyOrderPayment: vi.fn(),
}));
vi.mock('@/lib/checkout/legacy-order-repay', () => ({ repayLegacyOrder: vi.fn() }));
vi.mock('@/lib/affiliate/commission-lifecycle', () => ({ holdCommissionsForOrder: vi.fn() }));

import {
  getUserOrders,
  getOrder,
  getAllOrders,
  getDashboardStats,
  changeOrderStatus,
  rollbackOrderStatus,
  createOrder,
  cancelOrderByCustomer,
  cancelOrderByAdmin,
  repayOrder,
  getOrderTracking,
} from '@/app/actions/orders';
import { db } from '@/lib/db';
import { auth } from '@/lib/auth';
import { resolveLegacyCheckoutShipping } from '@/lib/checkout/legacy-trusted-shipping';
import {
  commitLegacyOrderAtomically, issueLegacyOrderInvoice, LegacyCheckoutRejected,
} from '@/lib/checkout/legacy-order-commit';
import {
  cancelPaidLegacyOrder, closeUnpaidLegacyOrder, confirmLegacyPaymentManually,
} from '@/lib/checkout/legacy-order-settlement';
import { repayLegacyOrder } from '@/lib/checkout/legacy-order-repay';
import { holdCommissionsForOrder } from '@/lib/affiliate/commission-lifecycle';

const asAdmin = () => vi.mocked(auth).mockResolvedValue({ user: { id: '1', role: 'admin' } } as never);
const asCustomer = () => vi.mocked(auth).mockResolvedValue({ user: { id: '2', name: 'John', email: 'john@example.com', role: 'customer' } } as never);

describe('Order Server Actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    asCustomer();
    // Reset implementations as well as call history so queued
    // mockReturnValueOnce values cannot leak into the next test.
    mockSelectReturn.mockReset().mockReturnValue([]);
    mockInsertReturn.mockReset().mockReturnValue([{ insertId: 1 }]);
    mockUpdateReturn.mockReset().mockReturnValue(undefined);
    mockDeleteReturn.mockReset().mockReturnValue(undefined);
    (resolveLegacyCheckoutShipping as any).mockReset().mockResolvedValue(trustedShipping);
    (commitLegacyOrderAtomically as any).mockReset().mockResolvedValue({ orderId: 1 });
    vi.mocked(closeUnpaidLegacyOrder).mockReset().mockResolvedValue('closed');
    vi.mocked(confirmLegacyPaymentManually).mockReset().mockResolvedValue('paid');
    vi.mocked(cancelPaidLegacyOrder).mockReset().mockResolvedValue(true);
    vi.mocked(repayLegacyOrder).mockReset().mockResolvedValue({ paymentUrl: 'https://checkout.xendit.co/inv_123' });
    (issueLegacyOrderInvoice as any).mockReset().mockResolvedValue({
      ok: true, paymentUrl: 'https://checkout.xendit.co/inv_123',
    });
  });

  describe('getUserOrders', () => {
    it('returns empty array when no orders', async () => {
      const result = await getUserOrders();
      expect(result).toEqual([]);
    });

    it('returns user orders with items', async () => {
      mockSelectReturn
        .mockReturnValueOnce([
          { id: 1, userId: 2, orderNumber: 'ORD001', status: 'pending', total: '100000', createdAt: new Date() },
        ])
        .mockReturnValueOnce([]); // order items query

      const result = await getUserOrders();
      expect(result).toHaveLength(1);
    });
  });

  describe('getOrder', () => {
    it('returns order with items and user', async () => {
      mockSelectReturn
        .mockReturnValueOnce([
          {
            orders: { id: 1, userId: 2, orderNumber: 'ORD001', status: 'pending', total: '100000' },
            users: { id: 2, name: 'John' },
          },
        ])
        .mockReturnValueOnce([
          { id: 1, orderId: 1, productName: 'Test', quantity: 2, price: '50000', subtotal: '100000' },
        ]);

      const result = await getOrder(1);
      expect(result).toBeDefined();
      expect(result?.items).toHaveLength(1);
      expect(result?.user).toBeDefined();
    });

    it('does not disclose another customer order via getOrder', async () => {
      mockSelectReturn.mockReturnValueOnce([
        {
          orders: { id: 5, userId: 99, orderNumber: 'ORD-OTHER', status: 'packing', total: '99000' },
          users: { id: 99, name: 'Other' },
        },
      ]);
      const result = await getOrder(5);
      expect(result).toBeNull();
      expect(mockDbSelect).toHaveBeenCalledTimes(1);
    });

    it('returns null for nonexistent order', async () => {
      mockSelectReturn.mockReturnValue([]);
      const result = await getOrder(999);
      expect(result).toBeNull();
    });
  });

  // Every export of a 'use server' file is callable over HTTP without passing
  // through the admin layout, so each one has to check the role itself.
  describe('admin-only actions without an admin session', () => {
    it.each([
      ['anonymous', () => vi.mocked(auth).mockResolvedValue(null as never)],
      ['customer', asCustomer],
      ['cashier', () => vi.mocked(auth).mockResolvedValue({ user: { id: '3', role: 'cashier' } } as never)],
    ])('rejects %s before touching the database', async (_label, login) => {
      login();
      expect(await changeOrderStatus(1, 'packing')).toEqual({ success: false, error: 'Unauthorized' });
      expect(await rollbackOrderStatus(1, 'packing', 'alasan')).toEqual({ success: false, error: 'Unauthorized' });
      expect(await getAllOrders()).toEqual([]);
      await expect(getDashboardStats()).rejects.toThrow('Unauthorized');
      expect(db.select).not.toHaveBeenCalled();
      expect(db.update).not.toHaveBeenCalled();
    });
  });

  describe('getAllOrders', () => {
    beforeEach(asAdmin);
    it('returns all orders for admin', async () => {
      mockSelectReturn
        .mockReturnValueOnce([
          {
            orders: { id: 1, orderNumber: 'ORD001', status: 'pending', total: '100000' },
            users: { id: 2, name: 'John' },
          },
        ])
        .mockReturnValueOnce([]); // order items

      const result = await getAllOrders();
      expect(result).toHaveLength(1);
    });
  });

  describe('changeOrderStatus', () => {
    beforeEach(asAdmin);

    it('records the session admin as the audit actor', async () => {
      mockSelectReturn
        .mockReturnValueOnce([{ id: 1, status: 'packing', userId: 2 }])
        .mockReturnValueOnce([{ status: 'packing' }]); // locked re-read
      await changeOrderStatus(1, 'shipping', 'catatan');
      const log = mockDbInsert.mock.results[0].value.values.mock.calls[0][0];
      expect(log).toMatchObject({ changedBy: 'admin:1', note: 'catatan', toStatus: 'shipping' });
    });

    it('confirms a manual payment through the settlement service', async () => {
      mockSelectReturn.mockReturnValueOnce([{ id: 1, status: 'waiting_payment', userId: 2 }]);
      const result = await changeOrderStatus(1, 'packing', 'transfer manual');
      expect(result.success).toBe(true);
      expect(confirmLegacyPaymentManually).toHaveBeenCalledWith({
        orderId: 1, changedBy: 'admin:1', note: 'transfer manual',
      });
      expect(db.update).not.toHaveBeenCalled();
    });

    it('does not confirm a payment while Xendit cannot be checked', async () => {
      mockSelectReturn.mockReturnValueOnce([{ id: 1, status: 'waiting_payment', userId: 2 }]);
      vi.mocked(confirmLegacyPaymentManually).mockResolvedValueOnce('provider_unavailable');
      expect((await changeOrderStatus(1, 'packing')).success).toBe(false);
    });

    it('blocks invalid transition waiting_payment -> delivered', async () => {
      mockSelectReturn.mockReturnValueOnce([
        { id: 1, status: 'waiting_payment', userId: 2 },
      ]);
      const result = await changeOrderStatus(1, 'delivered');
      expect(result.success).toBe(false);
      expect(result.error).toContain('tidak valid');
    });

    it('blocks transition from terminal status cancelled', async () => {
      mockSelectReturn.mockReturnValueOnce([
        { id: 1, status: 'cancelled', userId: 2 },
      ]);
      const result = await changeOrderStatus(1, 'waiting_payment');
      expect(result.success).toBe(false);
    });

    it('blocks transition from terminal status delivered', async () => {
      mockSelectReturn.mockReturnValueOnce([
        { id: 1, status: 'delivered', userId: 2 },
      ]);
      const result = await changeOrderStatus(1, 'cancelled');
      expect(result.success).toBe(false);
    });

    it('returns error for nonexistent order', async () => {
      mockSelectReturn.mockReturnValueOnce([]);
      const result = await changeOrderStatus(999, 'packing');
      expect(result.success).toBe(false);
      expect(result.error).toContain('tidak ditemukan');
    });

    it('leaves reopening an expired order to the customer repay flow', async () => {
      mockSelectReturn.mockReturnValueOnce([{ id: 1, status: 'expired', userId: 2 }]);
      const result = await changeOrderStatus(1, 'waiting_payment');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Bayar Ulang');
      expect(db.update).not.toHaveBeenCalled();
    });

    it.each([['packing', 'shipping'], ['shipping', 'delivered']])('allows %s -> %s', async (from, to) => {
      mockSelectReturn
        .mockReturnValueOnce([{ id: 1, status: from, userId: 2 }])
        .mockReturnValueOnce([{ status: from }]); // locked re-read
      const result = await changeOrderStatus(1, to);
      expect(result.success).toBe(true);
      expect(holdCommissionsForOrder).toHaveBeenCalledTimes(to === 'delivered' ? 1 : 0);
    });

    it('refuses when the order moved before the lock was taken', async () => {
      mockSelectReturn
        .mockReturnValueOnce([{ id: 1, status: 'packing', userId: 2 }])
        .mockReturnValueOnce([{ status: 'cancelled' }]);
      const result = await changeOrderStatus(1, 'shipping');
      expect(result.success).toBe(false);
      expect(db.update).not.toHaveBeenCalled();
    });
  });

  describe('createOrder (revamped)', () => {
    function makeCheckoutFormData(overrides: Record<string, string> = {}) {
      const fd = new FormData();
      const defaults: Record<string, string> = {
        addressId: '1',
        courierName: 'JNE REG',
        courierCompany: 'jne',
        courierType: 'reg',
        courierPrice: '15000',
        notes: '',
      };
      for (const [key, value] of Object.entries({ ...defaults, ...overrides })) {
        fd.set(key, value);
      }
      return fd;
    }

    it('requires auth', async () => {
      const { auth } = await import('@/lib/auth');
      (auth as any).mockResolvedValueOnce(null);

      const result = await createOrder(null, makeCheckoutFormData());
      expect(result.success).toBe(false);
      expect(result.error).toContain('login');
    });

    it('validates address ownership', async () => {
      // Address owned by different user
      mockSelectReturn.mockReturnValueOnce([{ id: 1, userId: 999 }]);

      const result = await createOrder(null, makeCheckoutFormData());
      expect(result.success).toBe(false);
      expect(result.error).toContain('Alamat');
    });

    it('returns error on empty cart', async () => {
      // Address owned by user
      mockSelectReturn.mockReturnValueOnce([{ id: 1, userId: 2 }]);
      // Cart items (empty)
      mockSelectReturn.mockReturnValueOnce([]);

      const result = await createOrder(null, makeCheckoutFormData());
      expect(result.success).toBe(false);
      expect(result.error).toContain('Keranjang');
    });

    it('validates stock before creating order', async () => {
      const { validateStock } = await import('@/lib/stock');
      (validateStock as any).mockResolvedValueOnce({
        valid: false,
        errors: ['Stok Earbuds tidak cukup'],
      });

      // Address
      mockSelectReturn.mockReturnValueOnce([{ id: 1, userId: 2 }]);
      // Cart items
      mockSelectReturn.mockReturnValueOnce([
        {
          cart_items: { id: 1, userId: 2, productId: 1, quantity: 5 },
          products: { id: 1, name: 'Earbuds', price: '299000.00', weight: 500, image: null },
        },
      ]);

      const result = await createOrder(null, makeCheckoutFormData());
      expect(result.success).toBe(false);
      expect(result.error).toContain('Earbuds');
    });

    function mockFullCheckoutReads(detail: string | null = 'Blok A') {
      mockSelectReturn.mockReturnValueOnce([{
        id: 1, userId: 2, recipientName: 'John', phone: '081234567890',
        address: 'Jl. Test', detail, latitude: '-6.2', longitude: '106.8',
      }]);
      mockSelectReturn.mockReturnValueOnce([
        {
          cart_items: { id: 1, userId: 2, productId: 1, quantity: 2 },
          products: { id: 1, name: 'Earbuds', price: '299000.00', weight: 500, image: null },
        },
      ]);
      // Membership lookup (none)
      mockSelectReturn.mockReturnValueOnce([]);
      // User email lookup (after commit, for the invoice)
      mockSelectReturn.mockReturnValueOnce([{ email: 'john@example.com' }]);
    }

    it('creates order with invoice and returns paymentUrl', async () => {
      mockFullCheckoutReads();

      const result = await createOrder(null, makeCheckoutFormData());
      expect(result.success).toBe(true);
      expect(result.paymentUrl).toBe('https://checkout.xendit.co/inv_123');
      expect(result.orderId).toBe(1);
      expect(issueLegacyOrderInvoice).toHaveBeenCalledWith({
        orderId: 1, userId: 2, orderNumber: 'ORD250101TEST', total: 299000 * 2 + 15000, payerEmail: 'john@example.com',
      });
    });

    it('commits every order write through the single atomic legacy commit (CHK-ATOM-001)', async () => {
      mockFullCheckoutReads();

      await createOrder(null, makeCheckoutFormData());
      expect(commitLegacyOrderAtomically).toHaveBeenCalledTimes(1);
      const args = (commitLegacyOrderAtomically as any).mock.calls[0][0];
      expect(args).toMatchObject({
        userId: 2,
        orderNumber: 'ORD250101TEST',
        order: { storeId: 1, subtotal: 598000, shippingCost: 15000, total: 613000 },
        lines: [{ productId: 1, variantId: null, quantity: 2, unitPrice: 299000, productName: 'Earbuds' }],
        userVoucherId: null,
        pointsDebit: null,
      });
      // No stray writes outside the transaction anymore.
      expect(db.insert).not.toHaveBeenCalled();
      expect(db.delete).not.toHaveBeenCalled();
      // Invoice is created only after the commit.
      expect((commitLegacyOrderAtomically as any).mock.invocationCallOrder[0])
        .toBeLessThan((issueLegacyOrderInvoice as any).mock.invocationCallOrder[0]);
    });

    it('reports failure, never success, when the Xendit invoice cannot be created', async () => {
      (issueLegacyOrderInvoice as any).mockResolvedValueOnce({
        ok: false, voided: true, code: 'PAYMENT_INVOICE_FAILED',
        message: 'Pembayaran belum bisa dibuat. Pesanan dibatalkan dan isi keranjang dikembalikan. Silakan coba lagi.',
      });
      mockFullCheckoutReads(null);

      const result = await createOrder(null, makeCheckoutFormData());
      expect(result.success).toBe(false);
      expect(result).toMatchObject({ code: 'PAYMENT_INVOICE_FAILED' });
      expect(result.error).toContain('Pembayaran belum bisa dibuat');
      expect((result as any).paymentUrl).toBeUndefined();
      expect((result as any).orderId).toBeUndefined();
    });

    it('creates shipping record from address', async () => {
      mockFullCheckoutReads();

      await createOrder(null, makeCheckoutFormData());
      const args = (commitLegacyOrderAtomically as any).mock.calls[0][0];
      expect(args.shipping).toMatchObject({
        recipientName: 'John', phone: '081234567890', address: 'Jl. Test', addressDetail: 'Blok A',
        latitude: '-6.2', longitude: '106.8', courierName: 'JNE Reguler', courierCompany: 'jne', price: 15000,
      });
    });

    it('returns the rejection when the atomic commit rolls back', async () => {
      (commitLegacyOrderAtomically as any).mockRejectedValueOnce(
        new LegacyCheckoutRejected(409, 'Stok Earbuds tidak mencukupi', 'STOCK_INSUFFICIENT'),
      );
      mockFullCheckoutReads();

      const result = await createOrder(null, makeCheckoutFormData());
      expect(result).toMatchObject({ success: false, code: 'STOCK_INSUFFICIENT', error: 'Stok Earbuds tidak mencukupi' });
      expect(issueLegacyOrderInvoice).not.toHaveBeenCalled();
    });

    function mockCheckoutReads() {
      mockSelectReturn.mockReturnValueOnce([{
        id: 1, userId: 2, recipientName: 'John', phone: '081234567890',
        address: 'Jl. Test', detail: null, latitude: '-6.2', longitude: '106.8',
      }]);
      mockSelectReturn.mockReturnValueOnce([
        {
          cart_items: { id: 1, userId: 2, productId: 1, quantity: 1 },
          products: { id: 1, name: 'Earbuds', price: '299000.00', weight: 500, image: null },
        },
      ]);
    }

    it('passes the form selection to the server quote, scoped to the session user and address', async () => {
      mockCheckoutReads();
      mockSelectReturn.mockReturnValueOnce([{ email: 'john@example.com' }]);

      await createOrder(null, makeCheckoutFormData({ courierPrice: '15000' }));
      expect(resolveLegacyCheckoutShipping).toHaveBeenCalledWith(2, 1, {
        courierCompany: 'jne', courierType: 'reg', courierPrice: '15000',
      });
    });

    it('rejects a tampered or stale courier price before writing any order', async () => {
      (resolveLegacyCheckoutShipping as any).mockResolvedValueOnce({
        ok: false, status: 409, code: 'rate_changed',
        error: 'Tarif pengiriman berubah. Pilih ulang kurir sebelum membayar.',
      });
      mockCheckoutReads();

      const result = await createOrder(null, makeCheckoutFormData({ courierPrice: '1' }));
      expect(result).toMatchObject({ success: false, code: 'rate_changed' });
      expect(result.error).toContain('Tarif');
      expect(db.insert).not.toHaveBeenCalled();
      expect(db.transaction).not.toHaveBeenCalled();
      expect(commitLegacyOrderAtomically).not.toHaveBeenCalled();
    });

    it('rejects a negative courier price before writing any order', async () => {
      (resolveLegacyCheckoutShipping as any).mockResolvedValueOnce({
        ok: false, status: 400, code: 'invalid_courier_selection', error: 'Pilihan kurir tidak valid.',
      });
      mockCheckoutReads();

      const result = await createOrder(null, makeCheckoutFormData({ courierPrice: '-500000' }));
      expect(result.success).toBe(false);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('charges and stores the server-quoted shipping price and courier, not the form values', async () => {
      (resolveLegacyCheckoutShipping as any).mockResolvedValueOnce({
        ok: true,
        shipping: { courierName: 'JNE Reguler', courierCompany: 'jne', courierType: 'reg', price: 18000 },
      });
      mockCheckoutReads();
      mockSelectReturn.mockReturnValueOnce([{ email: 'john@example.com' }]);

      const result = await createOrder(null, makeCheckoutFormData({
        courierName: 'Spoofed', courierPrice: '18000',
      }));

      expect(result.success).toBe(true);
      const args = (commitLegacyOrderAtomically as any).mock.calls[0][0];
      expect(args.order.shippingCost).toBe(18000);
      expect(args.order.total).toBe(299000 + 18000);
      expect(args.shipping).toMatchObject({ courierName: 'JNE Reguler', courierCompany: 'jne', price: 18000 });
      expect(issueLegacyOrderInvoice).toHaveBeenCalledWith(expect.objectContaining({ total: 299000 + 18000 }));
    });
  });

  describe('createOrder points', () => {
    const cart = { quantity: 1, productId: 1, variantId: null };
    function checkout(pointsToRedeem: string, points = 5000) {
      mockSelectReturn
        .mockReturnValueOnce([{ id: 1, userId: 2 }])
        .mockReturnValueOnce([{ cart_items: cart, products: { name: 'A', price: '100000' }, product_variants: null }])
        .mockReturnValueOnce([{ memberships: { id: 9, points }, member_tiers: { freeShippingThreshold: null } }]);
      const form = new FormData();
      form.set('addressId', '1');
      form.set('pointsToRedeem', pointsToRedeem);
      return createOrder(null, form);
    }

    it('debits exactly the points that lower the total', async () => {
      expect((await checkout('150')).success).toBe(true);
      expect(vi.mocked(commitLegacyOrderAtomically).mock.calls[0][0]).toMatchObject({
        order: { total: 100000, pointsRedeemed: 150 }, pointsDebit: { membershipId: 9, points: 150 },
      });
    });

    it.each([
      ['more than the order is worth', '1200'], ['the whole order', '1150'],
      ['a fraction', '1.5'], ['a negative number', '-1'], ['text', 'abc'], ['more than owned', '5001'],
    ])('rejects %s', async (_name, value) => {
      expect((await checkout(value)).success).toBe(false);
      expect(commitLegacyOrderAtomically).not.toHaveBeenCalled();
    });
  });

  describe('repayOrder', () => {
    it('requires auth', async () => {
      const { auth } = await import('@/lib/auth');
      (auth as any).mockResolvedValueOnce(null);

      const result = await repayOrder(1);
      expect(result.success).toBe(false);
    });

    it('returns the payment URL for the signed-in customer', async () => {
      mockSelectReturn.mockReturnValueOnce([{ email: 'john@example.com' }]);
      const result = await repayOrder(1);
      expect(result).toEqual({ success: true, paymentUrl: 'https://checkout.xendit.co/inv_123' });
      expect(repayLegacyOrder).toHaveBeenCalledWith(expect.objectContaining({
        orderId: 1, userId: 2, payerEmail: 'john@example.com',
      }));
    });

    it('shows the refusal reason', async () => {
      vi.mocked(repayLegacyOrder).mockRejectedValueOnce(new LegacyCheckoutRejected(400, 'Stok Earbuds tidak cukup'));
      expect(await repayOrder(1)).toEqual({ success: false, error: 'Stok Earbuds tidak cukup' });
    });

    it('hides unexpected errors', async () => {
      vi.mocked(repayLegacyOrder).mockRejectedValueOnce(new Error('connection refused'));
      const result = await repayOrder(1);
      expect(result.success).toBe(false);
      expect(result.error).not.toContain('connection');
    });
  });

  describe('cancelOrderByAdmin', () => {
    it('requires admin role', async () => {
      // Auth returns customer (not admin)
      const result = await cancelOrderByAdmin(1);
      expect(result.success).toBe(false);
      expect(result.error).toContain('admin');
    });

    it('returns error for nonexistent order', async () => {
      const { auth } = await import('@/lib/auth');
      (auth as any).mockResolvedValueOnce({
        user: { id: '1', name: 'Admin', email: 'admin@store.com', role: 'admin' },
      });
      mockSelectReturn.mockReturnValueOnce([]);

      const result = await cancelOrderByAdmin(999);
      expect(result.success).toBe(false);
      expect(result.error).toContain('ditemukan');
    });

    it('closes an unpaid order through the settlement service', async () => {
      asAdmin();
      mockSelectReturn.mockReturnValueOnce([{ id: 1, userId: 2, status: 'waiting_payment' }]);
      expect((await cancelOrderByAdmin(1)).success).toBe(true);
      expect(closeUnpaidLegacyOrder).toHaveBeenCalledWith({
        orderId: 1, toStatus: 'cancelled', changedBy: 'admin:1',
      });
    });

    it.each(['paid', 'provider_unavailable', 'not_waiting'] as const)('reports %s instead of a cancellation', async outcome => {
      asAdmin();
      mockSelectReturn.mockReturnValueOnce([{ id: 1, userId: 2, status: 'waiting_payment' }]);
      vi.mocked(closeUnpaidLegacyOrder).mockResolvedValueOnce(outcome);
      const result = await cancelOrderByAdmin(1);
      expect(result.success).toBe(false);
      expect(result.error).toBeTruthy();
    });

    it('cancels a paid packing order', async () => {
      asAdmin();
      mockSelectReturn.mockReturnValueOnce([{ id: 1, userId: 2, status: 'packing' }]);
      expect((await cancelOrderByAdmin(1)).success).toBe(true);
      expect(cancelPaidLegacyOrder).toHaveBeenCalledWith(1, 'admin:1');
      expect(closeUnpaidLegacyOrder).not.toHaveBeenCalled();
    });

    it('blocks cancelling shipped/delivered/cancelled orders', async () => {
      const { auth } = await import('@/lib/auth');
      (auth as any).mockResolvedValueOnce({
        user: { id: '1', name: 'Admin', email: 'admin@store.com', role: 'admin' },
      });

      mockSelectReturn.mockReturnValueOnce([{ id: 1, userId: 2, status: 'delivered' }]);

      const result = await cancelOrderByAdmin(1);
      expect(result.success).toBe(false);
      expect(result.error).toContain('dibatalkan');
    });
  });

  describe('getOrderTracking', () => {
    it('requires auth', async () => {
      const { auth } = await import('@/lib/auth');
      (auth as any).mockResolvedValueOnce(null);

      const result = await getOrderTracking(1);
      expect(result.success).toBe(false);
      expect(result.error).toContain('login');
    });

    it('returns error for nonexistent order', async () => {
      mockSelectReturn.mockReturnValueOnce([]); // order not found

      const result = await getOrderTracking(999);
      expect(result.success).toBe(false);
      expect(result.error).toContain('ditemukan');
    });

    it('validates ownership for customer role', async () => {
      // Customer session with userId=2, but order belongs to userId=5
      mockSelectReturn.mockReturnValueOnce([{ id: 1, userId: 5, status: 'shipping' }]);

      const result = await getOrderTracking(1);
      expect(result.success).toBe(false);
      expect(result.error).toContain('ditemukan');
    });

    it('allows admin to view any order tracking', async () => {
      const { auth } = await import('@/lib/auth');
      (auth as any).mockResolvedValueOnce({
        user: { id: '1', name: 'Admin', email: 'admin@store.com', role: 'admin' },
      });

      // Order belongs to userId=5 (not admin)
      mockSelectReturn.mockReturnValueOnce([{ id: 1, userId: 5, status: 'shipping' }]);
      // Shipping record
      mockSelectReturn.mockReturnValueOnce([{
        id: 1, orderId: 1, trackingId: 'TRK123', waybillId: 'WB123',
        courierName: 'JNE REG', status: 'in_transit',
      }]);
      // Shipping histories
      mockSelectReturn.mockReturnValueOnce([
        { id: 1, shippingId: 1, status: 'picked', note: 'Picked up', updatedAt: new Date() },
      ]);

      const result = await getOrderTracking(1);
      expect(result.success).toBe(true);
      expect(result.data?.shipping.trackingId).toBe('TRK123');
      expect(result.data?.histories).toHaveLength(1);
    });

    it('returns shipping data with histories for customer', async () => {
      // Order belongs to userId=2 (matching session)
      mockSelectReturn.mockReturnValueOnce([{ id: 1, userId: 2, status: 'shipping' }]);
      // Shipping
      mockSelectReturn.mockReturnValueOnce([{
        id: 1, orderId: 1, trackingId: 'TRK456', waybillId: 'WB456',
        courierName: 'SiCepat REG', courierCompany: 'sicepat', status: 'delivered',
      }]);
      // Histories
      mockSelectReturn.mockReturnValueOnce([
        { id: 2, shippingId: 1, status: 'delivered', note: 'Delivered', updatedAt: new Date() },
        { id: 1, shippingId: 1, status: 'picked', note: 'Picked up', updatedAt: new Date() },
      ]);

      const result = await getOrderTracking(1);
      expect(result.success).toBe(true);
      expect(result.data?.shipping.courierName).toBe('SiCepat REG');
      expect(result.data?.histories).toHaveLength(2);
    });

    it('returns null shipping if no shipping record', async () => {
      mockSelectReturn.mockReturnValueOnce([{ id: 1, userId: 2, status: 'waiting_payment' }]);
      mockSelectReturn.mockReturnValueOnce([]); // no shipping record

      const result = await getOrderTracking(1);
      expect(result.success).toBe(true);
      expect(result.data?.shipping).toBeNull();
      expect(result.data?.histories).toEqual([]);
    });
  });

  describe('getDashboardStats', () => {
    beforeEach(asAdmin);

    it('returns stats object with all fields', async () => {
      mockSelectReturn
        .mockReturnValueOnce([]) // orders
        .mockReturnValueOnce([]); // products

      const result = await getDashboardStats();
      expect(result).toHaveProperty('totalOrders');
      expect(result).toHaveProperty('totalRevenue');
      expect(result).toHaveProperty('todayRevenue');
      expect(result).toHaveProperty('weekRevenue');
      expect(result).toHaveProperty('monthRevenue');
      expect(result).toHaveProperty('waitingPaymentOrders');
      expect(result).toHaveProperty('packingOrders');
      expect(result).toHaveProperty('shippingOrders');
      expect(result).toHaveProperty('ordersByStatus');
      expect(result).toHaveProperty('totalProducts');
    });

    it('calculates correct totals and status breakdown', async () => {
      mockSelectReturn
        .mockReturnValueOnce([
          { id: 1, status: 'waiting_payment', total: '100000', createdAt: new Date(), paidAt: null },
          { id: 2, status: 'delivered', total: '200000', createdAt: new Date(), paidAt: new Date() },
          { id: 3, status: 'packing', total: '150000', createdAt: new Date(), paidAt: new Date() },
        ])
        .mockReturnValueOnce([
          { id: 1, isActive: true },
          { id: 2, isActive: false },
        ]);

      const result = await getDashboardStats();
      expect(result.totalOrders).toBe(3);
      expect(result.totalRevenue).toBe(350000);
      expect(result.waitingPaymentOrders).toBe(1);
      expect(result.packingOrders).toBe(1);
      expect(result.ordersByStatus).toEqual({
        waiting_payment: 1,
        delivered: 1,
        packing: 1,
      });
      expect(result.totalProducts).toBe(2);
      expect(result.activeProducts).toBe(1);
    });
  });
});
