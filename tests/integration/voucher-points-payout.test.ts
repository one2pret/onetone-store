// @vitest-environment node
// VCH-QUOTA-001, AFF-PAY-001: limits hold when requests arrive together.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/lib/db/schema';
import { markPayoutCompleted, approvePayoutRequest, rejectPayoutRequest, requestPayout } from '@/app/actions/affiliate';
import { auth } from '@/lib/auth';
import { commitLegacyOrderAtomically } from '@/lib/checkout/legacy-order-commit';
import { repayLegacyOrder } from '@/lib/checkout/legacy-order-repay';
import { settleLegacyInvoice } from '@/lib/checkout/legacy-order-settlement';
import { createDisposableDatabase, TEST_DATABASE_URL, type TestDb } from '../helpers/disposable-mysql';

let db: TestDb;
let close: (() => Promise<void>) | undefined;
vi.mock('@/lib/db', () => ({ get db() { return db; } }));
vi.mock('@/lib/auth', () => ({ auth: vi.fn() }));
vi.mock('@/lib/xendit', () => ({ createInvoice: vi.fn(), expireInvoice: vi.fn(), getInvoice: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!TEST_DATABASE_URL)('voucher limits and affiliate payout on MySQL', () => {
  let next = 100;
  beforeAll(async () => {
    ({ db, close } = await createDisposableDatabase('voucherpay'));
    await db.insert(schema.inventoryLocations).values({ id: 1, code: 'T', name: 'T', type: 'online', isOnlineDefault: true });
    await db.insert(schema.products).values({ id: 1, name: 'P', slug: 'p', price: '10000', stock: 1000 });
    await db.insert(schema.inventoryBalances).values({ locationId: 1, productId: 1, quantity: 1000 });
  }, 60000);
  afterAll(async () => { await close?.(); });
  beforeEach(() => { vi.mocked(auth).mockReset(); });

  async function customer() {
    const id = next++;
    await db.insert(schema.users).values({ id, name: 'T', email: `v-${id}@example.test`, password: 'x' });
    return id;
  }
  async function voucher(values: Partial<typeof schema.vouchers.$inferInsert> = {}) {
    const id = next++;
    await db.insert(schema.vouchers).values({ id, code: `V${id}`, type: 'fixed', value: 1000, minSpend: 0, ...values });
    return id;
  }
  async function buy(userId: number, voucherId: number) {
    await db.insert(schema.cartItems).values({ userId, productId: 1, quantity: 1 });
    const orderNumber = `ORD-${next++}`;
    const { orderId } = await commitLegacyOrderAtomically({
      userId, orderNumber,
      order: { voucherId, subtotal: 10000, discountAmount: 1000, shippingCost: 0, total: 9000, shippingName: 'T', shippingPhone: '0', shippingAddress: 'T' },
      lines: [{ productId: 1, variantId: null, quantity: 1, productName: 'P', productImage: null, variantLabel: null, unitPrice: 10000, regularPrice: 10000, productDiscountAmount: 0 }],
      shipping: { recipientName: 'T', phone: '0', address: 'T', addressDetail: null, latitude: null, longitude: null, courierName: 'T', courierCompany: 't', courierType: 'r', price: 0 },
    });
    await db.insert(schema.invoices).values({ orderId, xenditId: `inv-${orderId}`, invoiceUrl: 'https://example.test', amount: '9000', status: 'pending' });
    return orderId;
  }
  const settle = (orderId: number, status: 'PAID' | 'EXPIRED') =>
    settleLegacyInvoice({ xenditId: `inv-${orderId}`, status, amount: 9000 }, 'test');
  const fulfilled = (results: PromiseSettledResult<number>[]) => results.flatMap(r => r.status === 'fulfilled' ? [r.value] : []);

  it('gives the last quota to one of several parallel customers', async () => {
    const voucherId = await voucher({ quota: 2 });
    const users = await Promise.all([1, 2, 3, 4, 5].map(customer));
    const results = await Promise.allSettled(users.map(userId => buy(userId, voucherId)));
    expect(fulfilled(results)).toHaveLength(2);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason).toMatchObject({ status: 409, code: 'VOUCHER_LIMIT_REACHED' });
    }
  });

  it('counts a paid order once and frees the quota of an expired one', async () => {
    const voucherId = await voucher({ quota: 2 });
    const [a, b, c, d] = await Promise.all([1, 2, 3, 4].map(customer));
    const paid = await buy(a, voucherId);
    const expired = await buy(b, voucherId);
    // Payment and a new checkout on the same voucher at the same time.
    const [, race] = await Promise.allSettled([settle(paid, 'PAID'), buy(c, voucherId)]);
    expect(race.status).toBe('rejected');
    await settle(expired, 'EXPIRED');
    await buy(d, voucherId);
    const [row] = await db.select().from(schema.vouchers).where(eq(schema.vouchers.id, voucherId));
    expect(row.usedCount).toBe(1);
    await expect(repayLegacyOrder({ orderId: expired, userId: b, payerEmail: 'x@example.test', note: 't' }))
      .rejects.toMatchObject({ code: 'VOUCHER_LIMIT_REACHED' });
  });

  it('enforces the limit per customer, ignoring closed orders', async () => {
    const voucherId = await voucher({ maxUsesPerUser: 2 });
    const [a, b] = await Promise.all([1, 2].map(customer));
    const first = await buy(a, voucherId);
    await buy(a, voucherId);
    await expect(buy(a, voucherId)).rejects.toMatchObject({ code: 'VOUCHER_LIMIT_REACHED' });
    await buy(b, voucherId);
    await db.delete(schema.cartItems).where(eq(schema.cartItems.userId, a));
    await settle(first, 'EXPIRED');
    await buy(a, voucherId);
  });

  it('pays the affiliate balance once under parallel requests', async () => {
    const userId = await customer();
    await db.insert(schema.affiliates).values({ id: userId, userId, code: `A${userId}`, status: 'active', bankCode: 'BCA', bankAccountNumber: '1', bankAccountName: 'T' });
    const [order] = await db.insert(schema.orders).values({ userId, orderNumber: `ORD-${next++}`, subtotal: '1', total: '1' });
    await db.insert(schema.affiliateCommissions).values(['30000.10', '40000.20'].map(amount => ({
      affiliateId: userId, orderId: Number(order.insertId), baseAmount: '1', ratePercent: '5', amount, status: 'approved' as const,
    })));
    vi.mocked(auth).mockResolvedValue({ user: { id: String(userId), role: 'admin' } } as never);

    const results = await Promise.all([1, 2, 3].map(() => requestPayout(null, new FormData())));
    expect(results.filter(result => result.success)).toHaveLength(1);
    const payouts = await db.select().from(schema.affiliatePayouts);
    expect(payouts).toHaveLength(1);
    expect(payouts[0].amount).toBe('70000.30');

    const reject = () => {
      const form = new FormData();
      form.set('id', String(payouts[0].id));
      form.set('reason', 'test');
      return rejectPayoutRequest(null, form);
    };
    expect((await markPayoutCompleted(payouts[0].id)).success).toBe(false);
    expect((await approvePayoutRequest(payouts[0].id)).success).toBe(true);
    expect((await markPayoutCompleted(payouts[0].id)).success).toBe(true);
    expect((await reject()).success).toBe(false);
    const commissions = await db.select().from(schema.affiliateCommissions);
    expect(commissions.every(row => row.status === 'paid')).toBe(true);
  });
});
