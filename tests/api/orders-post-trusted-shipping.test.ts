import { describe, it, expect, vi, beforeEach } from 'vitest';

// POST /api/orders (legacy) must charge the server-quoted shipping price,
// never the courierPrice from the request body (register SEC-CHK-001).

const mockSelectReturn = vi.fn();
const insertedValues: unknown[] = [];

type Row = Record<string, unknown>;
type Chain = Record<string, unknown>;

function chain(result: () => unknown) {
  const c: Chain = {};
  for (const k of ['from', 'where', 'leftJoin', 'innerJoin', 'orderBy', 'limit', 'set']) {
    c[k] = vi.fn().mockReturnValue(c);
  }
  c.values = vi.fn((v: unknown) => { insertedValues.push(v); return c; });
  c.then = (resolve: (value: unknown) => unknown) => resolve(result());
  c.catch = () => c;
  return c;
}

vi.mock('@/lib/db', () => ({
  db: {
    select: vi.fn(() => chain(() => mockSelectReturn())),
    insert: vi.fn(() => chain(() => [{ insertId: 7 }])),
    update: vi.fn(() => chain(() => undefined)),
    delete: vi.fn(() => chain(() => undefined)),
  },
}));

vi.mock('@/lib/api-auth', () => ({
  getApiUser: vi.fn(() =>
    Promise.resolve({ id: 2, name: 'John', email: 'john@example.com', role: 'customer', phone: null }),
  ),
}));

vi.mock('@/lib/stock', () => ({
  validateStock: vi.fn(() => Promise.resolve({ valid: true, errors: [] })),
  deductStock: vi.fn(),
}));

vi.mock('@/lib/xendit', () => ({
  createInvoice: vi.fn(() => Promise.resolve({
    id: 'inv_1', invoiceUrl: 'https://checkout.xendit.co/inv_1', expiryDate: '2026-12-20T00:00:00.000Z',
  })),
}));

vi.mock('@/lib/utils', () => ({ generateOrderNumber: vi.fn(() => 'ORD261219TEST') }));

vi.mock('@/lib/checkout/legacy-trusted-shipping', () => ({
  resolveLegacyCheckoutShipping: vi.fn(),
}));

vi.mock('@/lib/checkout/legacy-order-commit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/checkout/legacy-order-commit')>()),
  commitLegacyOrderAtomically: vi.fn(),
  issueLegacyOrderInvoice: vi.fn(),
}));

import { POST } from '@/app/api/orders/route';
import { db } from '@/lib/db';
import { createInvoice } from '@/lib/xendit';
import { deductStock } from '@/lib/stock';
import { resolveLegacyCheckoutShipping } from '@/lib/checkout/legacy-trusted-shipping';
import { commitLegacyOrderAtomically, issueLegacyOrderInvoice } from '@/lib/checkout/legacy-order-commit';

const body = {
  addressId: 1,
  courierName: 'Spoofed courier',
  courierCompany: 'jne',
  courierType: 'reg',
  courierPrice: 1,
};

function post(payload: unknown) {
  return POST(new Request('http://localhost/api/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }));
}

function mockOwnedAddressAndCart() {
  mockSelectReturn
    .mockReturnValueOnce([{
      id: 1, userId: 2, recipientName: 'John', phone: '081234567890',
      address: 'Jl. Test', detail: null, latitude: '-6.2', longitude: '106.8',
    }])
    .mockReturnValueOnce([{
      cart_items: { id: 1, userId: 2, productId: 1, variantId: null, quantity: 2 },
      products: { id: 1, name: 'Earbuds', price: '100000.00', weight: 500, image: null },
      product_variants: null,
    }]);
}

describe('POST /api/orders — server-trusted shipping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    insertedValues.length = 0;
    mockSelectReturn.mockReset().mockReturnValue([]);
    vi.mocked(commitLegacyOrderAtomically).mockReset().mockResolvedValue({ orderId: 7 });
    vi.mocked(issueLegacyOrderInvoice).mockReset().mockResolvedValue({
      ok: true, paymentUrl: 'https://checkout.xendit.co/inv_1',
    });
  });

  it('rejects a stale or tampered price with 409 and writes nothing', async () => {
    vi.mocked(resolveLegacyCheckoutShipping).mockResolvedValueOnce({
      ok: false, status: 409, code: 'rate_changed', error: 'Tarif pengiriman berubah.',
    });
    mockOwnedAddressAndCart();

    const res = await post(body);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ success: false, code: 'rate_changed' });
    expect(db.insert).not.toHaveBeenCalled();
    expect(deductStock).not.toHaveBeenCalled();
    expect(createInvoice).not.toHaveBeenCalled();
    expect(commitLegacyOrderAtomically).not.toHaveBeenCalled();
  });

  it('rejects a negative or fractional price at validation', async () => {
    for (const courierPrice of [-1000, 1500.5]) {
      const res = await post({ ...body, courierPrice });
      expect(res.status).toBe(400);
    }
    expect(resolveLegacyCheckoutShipping).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('fails closed with 503 when the fresh quote cannot be obtained', async () => {
    vi.mocked(resolveLegacyCheckoutShipping).mockResolvedValueOnce({
      ok: false, status: 503, code: 'provider', error: 'Pengiriman belum tersedia.',
    });
    mockOwnedAddressAndCart();

    const res = await post(body);
    expect(res.status).toBe(503);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('charges and stores the server-quoted price and courier', async () => {
    vi.mocked(resolveLegacyCheckoutShipping).mockResolvedValueOnce({
      ok: true,
      shipping: { courierName: 'JNE Reguler', courierCompany: 'jne', courierType: 'reg', price: 12000 },
    });
    mockOwnedAddressAndCart();
    mockSelectReturn.mockReturnValueOnce([{ id: 7, orderNumber: 'ORD261219TEST' }]);

    const res = await post({ ...body, courierPrice: 12000 });
    expect(res.status).toBe(201);
    expect(resolveLegacyCheckoutShipping).toHaveBeenCalledWith(2, 1, {
      courierCompany: 'jne', courierType: 'reg', courierPrice: 12000,
    });

    const args = vi.mocked(commitLegacyOrderAtomically).mock.calls[0][0];
    expect(args.order).toMatchObject({ shippingCost: 12000, total: 200000 + 12000 });
    expect(args.shipping).toMatchObject({ courierName: 'JNE Reguler', price: 12000 });
    expect(issueLegacyOrderInvoice).toHaveBeenCalledWith(expect.objectContaining({ total: 212000 }));
    expect((await res.json()).data.paymentUrl).toBe('https://checkout.xendit.co/inv_1');
  });

  it('returns 502 with no order data when the Xendit invoice fails (CHK-ATOM-001)', async () => {
    vi.mocked(resolveLegacyCheckoutShipping).mockResolvedValueOnce({
      ok: true,
      shipping: { courierName: 'JNE Reguler', courierCompany: 'jne', courierType: 'reg', price: 12000 },
    });
    vi.mocked(issueLegacyOrderInvoice).mockResolvedValueOnce({
      ok: false, voided: true, code: 'PAYMENT_INVOICE_FAILED', message: 'Pembayaran belum bisa dibuat.',
    });
    mockOwnedAddressAndCart();

    const res = await post({ ...body, courierPrice: 12000 });
    expect(res.status).toBe(502);
    const json = await res.json();
    expect(json).toMatchObject({ success: false, code: 'PAYMENT_INVOICE_FAILED' });
    expect(json.data).toBeUndefined();
  });
});
